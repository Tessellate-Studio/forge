// Work claim — the 🚧 variant of the claim protocol, plus the GitHub plumbing
// the board and CLI need.
//
// WHY THIS EXISTS. Every session commits under the same GitHub account, so the
// byline never says who is on a thing. Sessions run in isolated worktrees they
// cannot see into from each other, and the planning docs a session is working
// from (an RFD, an ADR, a pitch) live in a branch nobody else has checked out.
// The result, reported 2026-09-07: agents repeatedly picking up work another
// agent already had in flight, with no way to find the session that held it.
//
// The claim is a comment on the issue/PR itself — where anyone already looks —
// and the item carries the `claimed` label so the whole board can be listed
// without crawling every comment in the org.
//
// It carries the three things another agent actually needs and cannot derive:
//   1. the SESSION — `claude --resume <id>`, so the work can be continued
//      rather than restarted;
//   2. the WORKTREE + branch — where the in-flight code physically is;
//   3. the DOCS — the RFD/ADR/pitch this work is being built against.
//
// It is advisory. Nothing stops a second session opening the same issue; the
// point is to remove the ambiguity, which is the part that actually failed.
//
// The MECHANISM — heading, fields, HELD/RELEASED, heartbeat, staleness,
// resolution — lives in ./protocol.js. This file declares only what makes the
// work claim different. There is no separate 🔒 device claim any more: a work
// claim with a `Device` field IS the device lock (ADR-004).
//
// Keep in sync with standards/workflows.md → "Work claims".

const { execFile } = require('child_process');
const { promisify } = require('util');
const os = require('os');

const {
  NOT_WAITING,
  field,
  setField,
  minutesSince,
  createClaimProtocol,
} = require('./protocol');

const { httpExec, UNANSWERED } = require('../../github-rest/lib/http');

const execFileAsync = promisify(execFile);

/**
 * How long a claim may go completely silent before it reads as abandoned.
 *
 * SEVEN DAYS, and the first version got this badly wrong at 90 minutes by
 * copying the device claim without re-deriving it. The two locks have
 * OPPOSITE economics:
 *
 *   - The device lock guards a SCARCE resource. Exactly one session can hold
 *     the handset, and someone is actively blocked waiting for it, so a short
 *     window is worth the risk of cutting a live holder off.
 *   - A work claim guards NOTHING. Nobody is blocked waiting for it to
 *     expire — a session that wants the item reads the claim and decides.
 *     Expiring early buys no throughput at all, and costs the exact
 *     collision the claim exists to prevent.
 *
 * And real work is not continuous. Reported 2026-09-07: "I sometimes work on
 * an issue for 2 days or more. It's not necessary that the issue is
 * continuously worked on." A 90-minute window called that abandoned before
 * lunch. Idle is not abandoned; only silence measured in DAYS is evidence
 * that nobody is coming back.
 */
const STALE_MINUTES = 7 * 24 * 60;

/** Idle past this and the board says so, without treating it as abandoned —
 *  the honest middle between "working" and "gone". */
const QUIET_MINUTES = 8 * 60;

/** The label that makes the board listable in one API call per repo, and
 *  makes ownership visible in GitHub's own issue list without opening
 *  anything. Applied when a claim is posted, removed when it is released —
 *  and swept off by `wip sweep` once the last claim goes stale, because a
 *  session that crashed cannot remove its own label, and a `claimed` label
 *  left standing on abandoned work misleads exactly the person this feature
 *  is for. */
const CLAIM_LABEL = 'claimed';

// Verdigris (owner palette, 2026-09-25). Not D93F0B, which it wore until
// then: that is P1's colour, and a claimed P2 read as a P1 at a glance.
const CLAIM_LABEL_COLOR = '2F7F73';
const CLAIM_LABEL_DESC =
  'A Claude session is actively working this — see the 🚧 Work claim comment';

const OWNER = 'Tessellate-Studio';

/** Repos a board sweep covers. Wider than the device-test scope (which is
 *  mobile-app-only) because work claims are not about a phone. Override with
 *  FORGE_CLAIM_REPOS as a comma-separated list of keys or owner/name pairs. */
const REPOS = ['alate', 'mood-layer', 'badige', 'loom', 'forge', 'litmus'];

/**
 * The 🚧 variant. Its three extra fields ARE the point of the claim — they are
 * what another agent cannot derive: which session to resume, where the
 * in-flight code physically is, and what it is being built against.
 *
 * createClaimProtocol registers 🚧 as a notice glyph, so a work claim posted
 * on a device-test queue issue is skipped by that parser instead of filed as a
 * malformed item — with no hand-edit of another module, which is how the first
 * version of this had to do it.
 */
const PROTOCOL = createClaimProtocol({
  heading: 'Work claim',
  glyph: '🚧',
  staleMinutes: STALE_MINUTES,
  startedField: 'Started at',
  subjectAfter: c => (c.branch ? ` on \`${c.branch}\`` : ''),
  fields: [
    {
      name: 'Session',
      from: 'sessionRaw',
      render: o => {
        const host = o.host || 'unknown host';

        // A retrofitted claim — reconstructed from a worktree found on
        // disk — knows WHERE the work is but not WHICH session holds it.
        // Printing a resume command that cannot work would be worse than
        // saying so: the next agent would run it and get nothing.
        if (!o.sessionId) {
          return `session not identified — reconstructed from the live worktree on ${host}`;
        }
        return `\`claude --resume ${o.sessionId}\` on ${host}`;
      },
    },
    {
      name: 'Worktree',
      from: 'worktreeRaw',
      render: o => {
        const branch = o.branch || 'detached';

        // Not every claim has a local checkout to point at. A branch that
        // lives only on origin (an agent-opened PR nobody has pulled) still
        // deserves a claim — and naming some unrelated directory that
        // happens to be on disk would be worse than saying there is none.
        if (!o.worktree) {
          return `— no local worktree (branch \`${branch}\`)`;
        }
        return `\`${o.worktree}\` (branch \`${branch}\`)`;
      },
    },
    {
      // The issue a PR implements, or the PRs that carry an issue. Without
      // it a claim is a dead end: alate #696 merged while #707 continued the
      // same work, and nothing on either named the other.
      name: 'Related',
      from: 'relatedRaw',
      render: o => {
        const rel = (o.related || []).filter(Boolean);
        return rel.length ? rel.join(', ') : '—';
      },
    },
    {
      // Set only when the claimed item is a device-test issue being run on
      // a phone — this field IS the device lock (ADR-004). A phone is busy
      // while any open device-test issue holds a live claim naming it; see
      // skills/device-test/scripts/claim-lib.js. Omitted on every other claim.
      name: 'Device',
      from: 'device',
      render: o => o.device || null,
    },
    {
      // Who a `wip claim --force` took the phone from. The ONLY thing that
      // retires a live claim on ANOTHER test: silence no longer frees a phone
      // (forge#233), so a takeover must be an act on the record, not a gap in
      // someone's touches. Omitted on every claim that took nothing.
      name: 'Took over',
      from: 'tookOver',
      render: o => o.tookOver || null,
    },
    {
      name: 'Docs',
      from: 'docsRaw',
      render: o => {
        const docs = (o.docs || []).filter(Boolean);
        return docs.length ? docs.join(', ') : '—';
      },
    },
  ],
  footer: ({ staleMinutes }) => [
    '_Written by forge (`wip claim`). Another session picking this up: resume the',
    'session above rather than starting over, and read the linked docs first. The',
    'claim ends when its holder closes it — `wip release` flips **Claim:** to',
    `RELEASED and drops the label. Only ${staleMinutes} min of total silence reads`,
    'as abandoned; a claim **Waiting on:** a human never expires._',
  ],
});

const CLAIM_MARKER = PROTOCOL.MARKER;

function slugRepo(name) {
  return name.includes('/') ? name : `${OWNER}/${name}`;
}

function repoList(env = process.env) {
  const raw = (env.FORGE_CLAIM_REPOS || '').trim();
  const keys = raw
    ? raw
        .split(',')
        .map(s => s.trim())
        .filter(Boolean)
    : REPOS;
  return keys.map(key => ({ key: key.split('/').pop(), repo: slugRepo(key) }));
}

/**
 * Who this session is, from the environment rather than from anything the
 * model has to remember. CLAUDE_CODE_SESSION_ID is set in every Claude Code
 * session and is exactly the id `claude --resume` takes, which is what makes
 * a claim actionable instead of merely informative.
 */
function identity(opts = {}) {
  const env = opts.env || process.env;
  const cwd = opts.cwd || process.cwd();
  const host = opts.host || os.hostname();
  const branch = opts.branch || null;
  const holder = opts.holder || null;

  // null, not the string "unknown". parseClaim already yields null for an
  // unidentified claim, so two values meant the same thing and were tested
  // inconsistently in two modules — every check is now just truthiness.
  const sessionId = env.CLAUDE_CODE_SESSION_ID || null;

  // A short, human-readable holder name. The branch is the most legible
  // handle another agent has ("who is on feat/x?"); the session-id tail
  // disambiguates two sessions on one branch.
  const tail = sessionId ? sessionId.slice(0, 8) : host;

  // A named holder (`--holder drain-1a2b`) overrides both, and becomes the
  // identity `isMine` matches on. A nested agent shares its parent's
  // CLAUDE_CODE_SESSION_ID (verified 2026-09-25), so two drains launched
  // from one session are indistinguishable by session id — exactly the
  // 2026-09-07 collision the device lock exists to prevent (ADR-004).
  const heldBy = holder || (branch ? `${branch} (${tail})` : `session ${tail}`);
  return { heldBy, holder, sessionId, host, worktree: cwd, branch };
}

/**
 * Is this claim the caller's? By named holder when one was given, else by
 * session id — never by the display name alone, which two sessions on one
 * branch share. An unidentified caller owns nothing.
 */
function isMine(claim, me) {
  if (me.holder) {
    return claim.heldBy === me.holder;
  }
  return Boolean(me.sessionId) && claim.sessionId === me.sessionId;
}

const claimBody = PROTOCOL.render;

/**
 * Parse, then split the two composite fields into the parts callers use. The
 * protocol hands back raw field text; which half of "`claude --resume X` on
 * HOST" is the session id is a fact about THIS variant, not about claims.
 */
function parseClaim(comment) {
  const parsed = PROTOCOL.parse(comment);
  if (!parsed) {
    return null;
  }

  const sessionRaw = parsed.sessionRaw || '';
  parsed.sessionId =
    (sessionRaw.match(/--resume\s+`?([^\s`]+)`?/) || [])[1] || null;
  parsed.host = (sessionRaw.match(/\son\s+(.+?)\s*$/) || [])[1] || null;

  const worktreeRaw = parsed.worktreeRaw || '';
  parsed.branch =
    (worktreeRaw.match(/branch\s+`?([^`)]+)`?\)?\s*$/) || [])[1] || null;
  const worktreePath = worktreeRaw
    .replace(/\s*\(branch[^)]*\)\s*$/, '')
    .replace(/^[—–-][ ]*/, '')
    .replace(/`/g, '')
    .trim();
  parsed.worktree =
    !worktreePath || /^(?:—|-|no local worktree)$/i.test(worktreePath)
      ? null
      : worktreePath;

  // Same shape for both: a list field renders as a comma string and reads
  // back as one, with the placeholder dash meaning empty.
  ['docs', 'related'].forEach(key => {
    const raw = parsed[`${key}Raw`] || '—';
    parsed[key] = NOT_WAITING.test(raw) ? '' : raw;
  });
  return parsed;
}

const activeClaim = PROTOCOL.active;
const releaseBody = PROTOCOL.release;

/**
 * Heartbeat, plus the one edit the shared protocol has no opinion on: docs
 * arrive AFTER the claim in the common case — a session claims the issue, then
 * /forge:plan writes the RFD it will build against. Merging rather than
 * replacing means a later touch cannot silently drop a link an earlier one
 * added.
 */
function touchBody(body, opts = {}) {
  const out = PROTOCOL.touch(body, opts);
  let out2 = out;

  // `wip claim --device` on an item you already hold lands here; dropping
  // the device silently would leave a claim that does not lock the phone.
  if (opts.device) {
    out2 = setField(out2, 'Device', opts.device, 'Docs');
  }
  const adding = (opts.docs || []).filter(Boolean);
  if (!adding.length) {
    return out2;
  }
  const current = field(out2, 'Docs') || '—';
  const kept = NOT_WAITING.test(current)
    ? []
    : current
        .split(',')
        .map(d => d.trim())
        .filter(Boolean);
  const merged = [...new Set([...kept, ...adding])];
  return setField(out2, 'Docs', merged.join(', '), 'Waiting on');
}

const describeClaim = PROTOCOL.describe;

/**
 * The detail rows under a claim — `[label, value, width]`, empties dropped.
 *
 * Shared because it had already drifted: `related` was added to the board
 * and not to the SessionStart hook, one line below a comment arguing that
 * the two must not describe the same state differently.
 */
function claimDetails(claim) {
  return [
    ['worktree: ', claim.worktree, 72],
    ['resume: claude --resume ', claim.sessionId, 200],
    ['related: ', claim.related, 62],
    ['device: ', claim.device, 40],
    ['docs: ', claim.docs, 66],
  ].filter(row => row[1]);
}

/**
 * Every gh call is bounded, and the bound is decided once per PROCESS, by its
 * entry point, not per call: the same library code runs under a hook and
 * under a CLI. A CLI has a person waiting and gets CLI_GH_TIMEOUT_MS (the
 * default). A hook calls setGhBudget(HOOK_GH_TIMEOUT_MS) at start-up: its
 * harness kills it at its own deadline, and Promise.race does NOT cancel the
 * loser, so an unbounded gh would outlive the hook as an orphan.
 *
 * Why the CLI is the default: every gh call used to run on the 10 s hook
 * budget, so a slow network killed `dtq enqueue` (alate, 2026-11-23, when
 * `gh api rate_limit` alone took 10 s) and `wip`, `dtq` and safe-merge were
 * one slow day from the same failure.
 */
const HOOK_GH_TIMEOUT_MS = 10_000;
const CLI_GH_TIMEOUT_MS = 45_000;
let ghBudgetMs = CLI_GH_TIMEOUT_MS;

/** Called once by each hook entry point (hooks/*.mjs) before any gh call. */
function setGhBudget(ms) {
  ghBudgetMs = ms;
}

/** Node's message for a child killed by its timeout is "Command failed: gh …"
 *  with no reason, which reads like a broken command (the 2026-11-23 session
 *  blamed the `&` in the URL). Say it was a timeout. */
function timedOut(args, ms, cause) {
  return Object.assign(
    new Error(
      `gh timed out after ${Math.round(
        ms / 1000
      )} s (no answer from GitHub in time): gh ${args.join(' ')}`
    ),
    { code: 'GH_TIMEOUT', cause }
  );
}

/**
 * A failure worth asking again: GitHub's 5xx, a dropped connection, a DNS
 * blip. NOT a timeout (the budget is already spent, and a hook retrying would
 * outlive its deadline) and NOT a 4xx (asking again gets the same answer).
 */
const TRANSIENT =
  /HTTP 5\d\d|\b50[0234]\b|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|UND_ERR_SOCKET|UND_ERR_CONNECT_TIMEOUT|other side closed|ENOTFOUND|socket hang up|connection reset|unexpected EOF|\bEOF\b|TLS handshake|i\/o timeout|no such host|could not resolve|secondary rate limit/i;

function isTransient(error) {
  if (!error || error.killed || error.code === 'ENOENT') {
    return false;
  }
  return TRANSIENT.test(`${error.message || ''}\n${error.stderr || ''}`);
}

/**
 * Only a READ is safe to send twice. `gh api` turns into a POST as soon as a
 * field is passed, and a POST that GitHub applied before the 502 came back
 * would post a second claim comment.
 */
function isRead(args) {
  if (args[0] !== 'api') {
    return false;
  }
  const flag = args.findIndex(a => a === '--method' || a === '-X');
  const method = flag >= 0 ? String(args[flag + 1] || '') : 'GET';
  if (method.toUpperCase() !== 'GET') {
    return false;
  }
  return !args.some(a =>
    ['-f', '-F', '--field', '--raw-field', '--input'].includes(a)
  );
}

/** Retries after the first try, for a read on the CLI budget. */
const GH_RETRIES = 2;
const GH_RETRY_DELAY_MS = 750;

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Run `gh` with an argument list — execFile, no shell, so `?` and `&` in a
 * URL reach gh byte for byte on Windows, Git Bash and POSIX alike. `run` and
 * `delayMs` are for tests.
 *
 * A transient failure on a read is retried (forge#215: on 2026-11-23 a board
 * read failed while a direct `gh api` of the same URL worked, and the board
 * then read as "nobody on the phone"). Hooks get no retries: they run on a
 * hard deadline, and a retry is how a gh child outlives the hook.
 */
async function gh(
  args,
  {
    timeoutMs = ghBudgetMs,
    run = execFileAsync,
    retries = ghBudgetMs > HOOK_GH_TIMEOUT_MS ? GH_RETRIES : 0,
    delayMs = GH_RETRY_DELAY_MS,
  } = {}
) {
  const attempts = isRead(args) ? retries + 1 : 1;
  for (let attempt = 1; ; attempt++) {
    try {
      const { stdout } = await run('gh', args, {
        encoding: 'utf8',
        maxBuffer: 20 * 1024 * 1024,
        timeout: timeoutMs,
      });
      return stdout;
    } catch (error) {
      if (error && error.killed) {
        throw timedOut(args, timeoutMs, error);
      }
      if (attempt < attempts && isTransient(error)) {
        await pause(delayMs * attempt);
        continue;
      }
      if (attempt > 1 && error && typeof error.message === 'string') {
        error.message = `${error.message} (after ${attempt} tries)`;
      }
      throw error;
    }
  }
}

/**
 * gh() for a `gh api` GET, answered in this process when it can be
 * (tools/github-rest/lib/http.js, forge#255): no gh spawn per call, with
 * gh()'s own budget and retry rules. What it cannot answer, or a token GitHub
 * refuses, goes to real gh, and after a refusal every later call in this
 * process does too. A read GitHub fails in process is not asked twice: it
 * throws, as gh's failure would.
 */
const httpRun = httpExec();
let httpRefused = false;

async function ghApi(args, opts = {}) {
  if (!httpRefused) {
    try {
      return await gh(args, { ...opts, run: httpRun });
    } catch (error) {
      if (error.status === 401) {
        httpRefused = true;
      } else if (error.code !== UNANSWERED) {
        throw error;
      }
    }
  }
  return gh(args, opts);
}

/**
 * Can `gh` reach the API? Asked by making a call, not by `gh auth status`.
 *
 * `gh auth status` checks the token against gh's own store. Cloud sessions
 * hand gh a placeholder `GH_TOKEN` that the proxy swaps on the wire: API calls
 * work, `auth status` exits 1, and every board, scan and sweep refused to run
 * (forge#202). `rate_limit` needs no scope and counts against no quota.
 */
async function checkGhReady(run = execFileAsync, ghOpts = {}) {
  try {
    // Through gh(), so the readiness probe gets the same retry as every
    // other read — one blip here used to refuse the whole board.
    await gh(['api', 'rate_limit'], { run, ...ghOpts });
    return { ok: true };
  } catch (error) {
    if (error.code === 'GH_TIMEOUT') {
      return { ok: false, message: error.message };
    }
    if (error.code === 'ENOENT') {
      return {
        ok: false,
        message:
          'gh CLI not found. Install it from https://cli.github.com/ and run `gh auth login`.',
      };
    }
    return {
      ok: false,
      message:
        'gh cannot reach the GitHub API (not logged in, or no network). Run `gh auth login`.',
    };
  }
}

/**
 * Does this item carry a `claimed` label that nothing live justifies?
 *
 * OPEN item  — leaked ONLY when every claim is released, or silence has run
 *   past the (now seven-day) window. An open item that is merely quiet is
 *   NOT swept: work spread over days is normal, and stripping the label
 *   mid-job recreates the collision this exists to prevent.
 * CLOSED item — leaked when ANY claim is still HELD. The work is over, so a
 *   held claim there is one nobody closed; but a claim its holder RELEASED is
 *   the system working, and reporting that as a leak teaches the reader to
 *   ignore the sweep.
 */
function isLeaked(item, claims, active) {
  if (item.closed) {
    return (claims || []).some(c => c.held);
  }

  // An UNREADABLE claim is unknown, not abandoned.
  //
  // A held claim whose `Last touch` cannot be parsed has idleMinutes null,
  // and the protocol reads that as stale so it never wedges an item
  // forever. That is the right call for the BOARD — but the sweep acts on
  // it, and "stale" here would mean stripping the label off work somebody
  // is actively pushing to, purely because a timestamp got mangled. The
  // rule one function up already says an item we could not FETCH is not a
  // leaked one; an item we could not READ is the same thing.
  const unreadable = (claims || []).some(c => c.held && c.idleMinutes === null);
  return !active && !unreadable;
}

/**
 * Treat ACTIVITY ON THE ITEM as a heartbeat.
 *
 * `wip touch` is a thing a session has to remember, and the sessions most
 * likely to forget it are the long-running ones this window exists to
 * protect. But GitHub already knows when an item last moved — a push, a
 * commit on the PR, a comment, a review — and any of those is better
 * evidence that someone is on it than a heartbeat nobody ran.
 *
 * So a claim is as fresh as the LATER of its own `Last touch` and the
 * item's `updated_at`. This is what lets a claim survive a two-day piece of
 * work with a night in the middle: the branch moved yesterday, so the claim
 * is alive today, whether or not anyone remembered to touch it.
 */
function withItemActivity(claims, updatedAt) {
  const itemIdle = minutesSince(updatedAt);
  if (itemIdle === null) {
    return claims;
  }
  return claims.map(claim => {
    // Item activity may only ever LOWER a real idle number. An unreadable
    // `Last touch` stays null, because protocol.js decided once that it
    // reads as stale — quietly turning it into "as fresh as the thread"
    // here would reverse that decision one layer up, which is the exact
    // drift the shared protocol exists to end.
    if (claim.idleMinutes === null) {
      return claim;
    }
    const idleMinutes = Math.min(claim.idleMinutes, itemIdle);
    return {
      ...claim,
      idleMinutes,
      liveness: idleMinutes === itemIdle ? 'item activity' : 'heartbeat',
      stale: claim.waitingOnHuman ? false : idleMinutes > STALE_MINUTES,
      quiet: idleMinutes > QUIET_MINUTES,
    };
  });
}

const FETCH_CONCURRENCY = 5;

/** Promise.all with a ceiling on how many run at once. Order is preserved. */
async function mapWithLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const workers = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    }
  );
  await Promise.all(workers);
  return out;
}

/**
 * Every claimed item in one repo. The `claimed` label is what makes this one
 * request instead of a crawl: without it the only way to find claims is to
 * read the comments of every open issue and PR in the org.
 *
 * `leaked` is the sweep's input: the label is on the item, but nothing live
 * holds it. Two ways that happens, and the second was invisible until a real
 * merge exposed it on 2026-09-07:
 *
 *   1. every claim on an OPEN item has gone stale — the holder crashed and
 *      could not release its own claim;
 *   2. the item is CLOSED. Merging a PR does not release its claim, and a
 *      session that ends with the merge never gets to. Nothing legitimately
 *      holds a claim on finished work, so any claim there is leaked by
 *      definition — no staleness window needed.
 *
 * Case 2 is the COMMON one, and the original sweep could not see it at all:
 * the label query was `state=open`, so a merged PR kept its `claimed` label
 * forever while the board reported nothing wrong. `state` is a parameter now
 * — the board asks for open items (in-flight work is what it shows), the
 * sweep asks for all of them.
 */
async function fetchRepoClaims(repoDef, opts = {}) {
  const { repo } = repoDef;
  const state = opts.state || 'open';
  let items;
  try {
    const out = await gh([
      'api',
      `repos/${repo}/issues?labels=${CLAIM_LABEL}&state=${state}&per_page=100`,
      '--paginate',
    ]);

    // /issues returns pull requests too — both can be claimed, so both stay.
    items = JSON.parse(out || '[]').map(i => ({
      number: i.number,
      title: i.title,
      url: i.html_url,
      isPr: Boolean(i.pull_request),
      closed: i.state === 'closed',

      // GitHub already tracks when this item last moved; that is a better
      // liveness signal than a heartbeat somebody has to remember.
      updatedAt: i.updated_at,

      // per_page=100, not GitHub's default 30: the device-test queue issue
      // alate#562 alone carries hundreds of comments, and --paginate would
      // walk it 30 at a time.
      commentsUrl: `repos/${repo}/issues/${i.number}/comments?per_page=100`,
    }));
  } catch (error) {
    return { ...repoDef, error: error.message || String(error), items: [] };
  }

  // Listing only. Reading each item's comments is the caller's job, so
  // that ONE budget covers every repo — see collect().
  return { ...repoDef, items };
}

/**
 * @param {string} [repoFilter] one repo key, or all of them
 * @param {object} [opts] `state`: 'open' (default, what the board shows) or
 *   'all' (what the sweep must see — a leak on a merged PR is still a leak)
 */
async function collect(repoFilter, opts = {}, env = process.env) {
  const all = repoList(env);
  const targets = repoFilter
    ? all.filter(r => r.key === repoFilter || r.repo === slugRepo(repoFilter))
    : all;
  if (targets.length === 0) {
    throw new Error(
      `Unknown repo "${repoFilter}". Known: ${all.map(r => r.key).join(', ')}`
    );
  }

  const results = await mapWithLimit(targets, FETCH_CONCURRENCY, r =>
    fetchRepoClaims(r, opts)
  );

  // ONE budget for the comment fetches, across every repo.
  //
  // Each repo used to build its own mapWithLimit, so the cap was per-repo:
  // six repos × five meant up to THIRTY concurrent gh processes on every
  // session start, and the comment claiming it "keeps the worst case
  // constant" was describing a number that scaled with the repo list.
  // Flattening first is the whole fix — the cap now means what it says.
  const pending = [];
  results.forEach(r => {
    if (r.error) {
      return;
    }
    r.items.forEach(item => pending.push({ repo: r.repo, item }));
  });

  await mapWithLimit(pending, FETCH_CONCURRENCY, async ({ item }) => {
    try {
      const out = await gh(['api', item.commentsUrl, '--paginate']);
      const claims = withItemActivity(
        JSON.parse(out || '[]')
          .map(parseClaim)
          .filter(Boolean),
        item.updatedAt
      );
      item.claim = activeClaim(claims);
      item.claims = claims;
      item.leaked = isLeaked(item, claims, item.claim);
    } catch (error) {
      // Unknown, NOT leaked — sweeping on a failed fetch would strip the
      // label off live work, which is the one thing the sweep must never do.
      item.claim = null;
      item.claims = [];
      item.leaked = false;
      item.error = error.message;
    }
  });

  return results;
}

/**
 * Repos whose fetch failed. A caller that ignores these will report
 * "nothing to sweep" for a repo it could not read — which is how a tool
 * tells you it is clean when what it means is that it never looked.
 */
function failedRepos(results) {
  return (results || [])
    .filter(r => r && r.error)
    .map(r => ({ key: r.key, repo: r.repo, error: r.error }));
}

/**
 * Everything a board could NOT read: whole repos, and claimed items whose
 * comments failed. An item in the second group carries the `claimed` label,
 * so somebody holds it — and before forge#215 it was dropped from the board
 * without a word, which is the device lock failing open one level down.
 */
function unreadable(results) {
  const items = [];
  (results || []).forEach(r => {
    if (!r || r.error) {
      return;
    }
    (r.items || []).forEach(item => {
      if (item.error) {
        items.push({
          key: r.key,
          repo: r.repo,
          number: item.number,
          url: item.url,
          error: item.error,
        });
      }
    });
  });
  return { repos: failedRepos(results), items };
}

/** One paragraph saying the board is incomplete, or null when it is not. */
function incompleteMessage(results) {
  const { repos, items } = unreadable(results);
  if (repos.length === 0 && items.length === 0) {
    return null;
  }
  const parts = [];
  if (repos.length) {
    parts.push(`${repos.length} repo(s) (${repos.map(r => r.key).join(', ')})`);
  }
  if (items.length) {
    parts.push(
      `${items.length} claimed item(s) (${items
        .map(i => `${i.key}#${i.number}`)
        .join(', ')})`
    );
  }
  return (
    `BOARD INCOMPLETE: could not read ${parts.join(' and ')}. ` +
    'A claim missing from this board is UNKNOWN, not free: it may be the one ' +
    'holding the phone. Re-run before taking any device or item.'
  );
}

/** Every item whose label outlived its claim, flattened across repos.
 *  Silently skips errored repos — pair it with failedRepos(). */
function leakedItems(results) {
  const out = [];
  (results || []).forEach(r => {
    if (r.error) {
      return;
    }
    (r.items || []).forEach(item => {
      if (item.leaked) {
        out.push({ ...item, repo: r.repo, key: r.key });
      }
    });
  });
  return out;
}

module.exports = {
  STALE_MINUTES,
  QUIET_MINUTES,
  withItemActivity,
  PROTOCOL,
  CLAIM_MARKER,
  CLAIM_LABEL,
  CLAIM_LABEL_COLOR,
  CLAIM_LABEL_DESC,
  REPOS,
  OWNER,
  slugRepo,
  repoList,
  identity,
  isMine,
  claimBody,
  parseClaim,
  activeClaim,
  touchBody,
  releaseBody,
  describeClaim,
  claimDetails,
  gh,
  ghApi,
  setGhBudget,
  HOOK_GH_TIMEOUT_MS,
  CLI_GH_TIMEOUT_MS,
  mapWithLimit,
  checkGhReady,
  fetchRepoClaims,
  collect,
  isLeaked,
  leakedItems,
  failedRepos,
  unreadable,
  incompleteMessage,
  isTransient,
  isRead,
};
