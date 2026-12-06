// Shared fetch/parse core for the device-test queue — used by both the
// on-demand status-board CLI (dtq / device-test-status) and the SessionStart
// hook (hooks/device-test-status.mjs). No chalk/commander here so the hook
// can pull it in without a TTY-formatting dependency.
//
// A test is one GitHub issue labelled `device-test`; state is the issue own
// open/closed plus its labels, never prose. Keep in sync with
// standards/workflows.md → "Device-test queue".

const path = require('path');

// CLAIM_MARKER and isNotice went with the comment parser: nothing here reads
// a queue comment any more, so nothing needs to tell a notice from an item.
const { resolveDevices } = require('./claim-lib');

// gh() and checkGhReady() come from the work-claim lib rather than being
// declared again here. The copy that used to live in this file was
// character-identical EXCEPT that it never passed `timeout` — and this
// tree is exactly where that matters: hooks/device-test-status.mjs races
// collect() against a deadline, and Promise.race does not cancel the
// loser, so a slow fetch left gh children running after the hook exited.
// The reasoning was written down once, in the module that did not need it.
const {
  gh,
  checkGhReady,
  slugRepo,
  parseClaim,
  CLAIM_LABEL,
} = require(path.join(
  __dirname,
  '..',
  '..',
  '..',
  'tools',
  'work-claim',
  'lib',
  'claim.js'
));

// RFD 005: match labels by KEY, so `👀 needs-human` and `needs-human` are one.
const { labelKey, resolveLabels } = require(path.join(
  __dirname,
  '..',
  '..',
  '..',
  'tools',
  'labels',
  'lib',
  'labels.js'
));

// maskCode rides along on this same require: it is a markdown utility, not a
// claim concept, and the claim files are already its only other caller.
const { minutesSince, maskCode } = require(path.join(
  __dirname,
  '..',
  '..',
  '..',
  'tools',
  'work-claim',
  'lib',
  'protocol.js'
));

/**
 * Parse a `gh api` response, refusing to read SILENCE as an empty list.
 *
 * `JSON.parse(out || '[]')` — which every fetch here used to do — turns a
 * call that returned nothing into a queue with nothing in it. On 2026-09-09,
 * with the GitHub API degraded, that printed `alate  nothing pending` while
 * alate held 17 open tests: no error, no warning, just a confident lie in the
 * one direction that matters. An empty queue and an unanswered question must
 * never render the same way — the same rule the device lock follows when it
 * prints `? UNREADABLE` rather than `free`.
 */
function parseGh(out, what) {
  if (!out || !out.trim()) {
    throw new Error(`empty response from gh (${what}) — treating as unknown`);
  }
  return JSON.parse(out);
}

// Scope table — keep in sync with skills/device-test/SKILL.md. The scope is
// deliberately NARROWER than the work-claim board (mobile apps only, because
// this queue is about a phone); the owner string is not, so it comes from
// slugRepo rather than being spelled out a fourth time.
const REPOS = [
  { key: 'alate', repo: slugRepo('alate') },
  { key: 'mood-layer', repo: slugRepo('mood-layer') },
  { key: 'badige', repo: slugRepo('badige') },

  // loom is a Shopify web surface, not a handset: its items are verified in a
  // browser (SKILL.md → "loom is in scope"). It still owns a device-test-queue
  // issue, so the board must count it or the queue accumulates unseen.
  { key: 'loom', repo: slugRepo('loom') },
];

const STATUS = {
  OPEN: 'open',
  DONE: 'done',
  FAILED: 'failed',
  NEEDS_BUILD: 'needs_build',

  // Open, but deliberately not drained — the user parked it. Distinct from
  // OPEN so the daily drain can skip it without a human re-deciding daily,
  // and distinct from DONE because nothing was verified.
  PARKED: 'parked',

  // Closed as not-planned: superseded, invalid, withdrawn. Distinct from DONE
  // because reporting it as done would claim a verification nobody performed.
  WITHDRAWN: 'withdrawn',

  UNPARSEABLE: 'unparseable',
};

/**
 * The labels that carry a test's situation (RFD-003 §1, forge#107).
 *
 * `device-test` says "this issue is a test"; the rest say what kind of
 * trouble it is in. GitHub's own open/closed state and close reason carry the
 * verdict, so nothing here is parsed out of prose — which is the entire point
 * of the medium change. Five parser repairs (#79, #80, #81, #102, #117) were
 * all the same defect: prose has no state, so state had to be simulated, and
 * a simulation drifts.
 */
const LABELS = {
  ITEM: 'device-test',
  NEEDS_HUMAN: 'needs-human',
  NEEDS_BUILD: 'needs-build',
  PARKED: 'parked',
  FAILED: 'failed',
};

/** P0 is the most urgent. Matches the work-item labels (`wi new --priority`). */
const PRIORITY = /^P[0-3]$/;

const GLYPHS = {
  OPEN: '🤖',
  OPEN_HUMAN: '🙋',
  NEEDS_BUILD: '🔧',
  DONE: '⚪',
  FAILED: '🔴',
};

const ITEM_GLYPHS = Object.values(GLYPHS);

/** Every `### <item glyph>` heading in a body — one per test, or a problem. */
const ITEM_HEADING = new RegExp(`^###\\s*(?:${ITEM_GLYPHS.join('|')})`, 'gm');

/**
 * Unticked `CODE:` steps in a body — what a worktree check can still verify
 * without a phone (the "code tier", workflows.md → "Device-test queue").
 *
 * An UNTICKED box only: a drain ticks a step when it runs it, so a ticked
 * CODE: step is already done and must not keep the test on the board's
 * "code-checkable" count. Counted over a code-masked copy so a comment or a
 * fenced example QUOTING `- [ ] 1. CODE:` is not mistaken for a real step.
 */
const CODE_STEP = /^[ \t]*[-*][ \t]+\[ \][ \t]+(?:\d+\.[ \t]*)?CODE:/gm;

function codeStepCount(body) {
  const masked = maskCode(body);
  CODE_STEP.lastIndex = 0;
  return (masked.match(CODE_STEP) || []).length;
}

/**
 * How many tests this ONE issue body is carrying.
 *
 * One issue per test. Stack two into one body and the second has no row on
 * any board, so nothing runs it, closes it, or notices it is missing — the
 * shape found on alate#562 comment 5589887980 (a correction plus two whole
 * tests), which survived the move to issues because a body can stack
 * headings exactly as a comment could (forge #117).
 *
 * Counted over a code-masked copy so a comment QUOTING a heading is not
 * mistaken for a second test.
 */
function itemHeadingCount(body) {
  const masked = maskCode(body);
  ITEM_HEADING.lastIndex = 0;
  return (masked.match(ITEM_HEADING) || []).length;
}

/**
 * One repo's queue: every issue labelled `device-test`.
 *
 * The comment parser that used to run alongside this is gone (RFD-003 step
 * 6). All four legacy queues were migrated and closed on 2026-09-10 — alate
 * 17 items, mood-layer 6, loom and badige nothing open — so reading comments
 * now would find only the ➡️ signposts pointing here.
 *
 * A repo whose issues cannot be read comes back with `error`, never with an
 * empty list: see parseGh. "Nothing pending" and "I could not tell" are
 * opposite instructions to whoever reads this board.
 */
/**
 * Every `device-test` issue in one repo, open and closed.
 *
 * The REST issues endpoint with `labels=`, NOT the search API RFD-003 §1
 * sketched. Search is indexed asynchronously, so an issue created seconds ago
 * is routinely missing from its results — and "enqueue a test, then read the
 * board" is the single most common thing anyone does here. A queue that can
 * fail to list what you just put in it is worse than a slow one.
 *
 * `state=all` because a closed test is still the record of a pass.
 */
async function listLabelledIssues(repo, state = 'all', run = gh) {
  const out = await run([
    'api',
    `repos/${repo}/issues?labels=${LABELS.ITEM}&state=${state}&per_page=100`,
    '--paginate',
  ]);

  // /issues returns pull requests too; they carry a `pull_request` key. A PR
  // that happened to wear the label would otherwise render as a test.
  return parseGh(out, `${repo} device-test issues`).filter(
    i => !i.pull_request
  );
}

async function fetchLabelledIssues(repoDef) {
  return (await listLabelledIssues(repoDef.repo)).map(i =>
    itemFromIssue(i, repoDef.key)
  );
}

async function fetchRepoQueue(repoDef) {
  try {
    const items = await fetchLabelledIssues(repoDef);
    return { ...repoDef, items, issueCount: items.length };
  } catch (error) {
    return { ...repoDef, error: error.message || String(error) };
  }
}

/**
 * Who holds each phone, read off the claimed device-test issues themselves
 * (ADR-004 — there is no lock issue any more).
 *
 * One label query per queue repo for OPEN tests carrying `claimed`, then the
 * comments of just those. A closed test cannot hold the phone: closing it is
 * the drain's last act on it. Any repo that fails turns every device
 * UNREADABLE (resolveDevices), because the missing claim may be there.
 */
async function fetchDeviceClaims(run = gh) {
  const { claims, errors } = await readDeviceClaims(run);
  return resolveDevices(claims, errors);
}

/**
 * The raw read behind fetchDeviceClaims: every parsed claim on every open,
 * claimed device-test issue, plus one error per repo that failed. Split out
 * so `wip claim --device` asks the SAME question dtq answers, not a copy of
 * it (forge#215). `run` is for tests.
 */
async function readDeviceClaims(run = gh) {
  const errors = [];
  const claims = [];
  await Promise.all(
    REPOS.map(async repoDef => {
      try {
        const out = await run([
          'api',
          `repos/${repoDef.repo}/issues?labels=${LABELS.ITEM},${CLAIM_LABEL}&state=open&per_page=100`,
          '--paginate',
        ]);
        const issues = parseGh(out, `${repoDef.repo} claimed tests`).filter(
          i => !i.pull_request
        );
        await Promise.all(
          issues.map(async i => {
            const raw = await run([
              'api',
              `repos/${repoDef.repo}/issues/${i.number}/comments?per_page=100`,
              '--paginate',
            ]);
            const parsed = parseGh(raw, `${repoDef.key}#${i.number} claims`)
              .map(parseClaim)
              .filter(Boolean)
              .map(c => ({ ...c, testId: `${repoDef.key}#${i.number}` }));

            // Each claim's OWN Last touch, never the issue's updated_at:
            // item activity would refresh every claim on the issue at once,
            // including a crashed drain's, and hand it the phone again
            // (review 2026-09-25). A drain keeps the phone with `wip touch`.
            claims.push(...parsed);
          })
        );
      } catch (error) {
        errors.push(`${repoDef.key}: ${error.message || String(error)}`);
      }
    })
  );
  return { claims, errors };
}

/**
 * One queue item, read off a GitHub issue instead of a comment.
 *
 * Everything the old parser had to infer from prose is now either a label or
 * GitHub's own state, so this function has no regexes for state at all — only
 * for the three free-text body fields that genuinely are prose. Compare
 * `parseComment`, which needs ~120 lines to reach the same answer less
 * reliably.
 *
 * The return shape matches `parseComment`'s deliberately: `dtq`, the
 * SessionStart hook and the drain skill consume items without caring which
 * medium produced them, which is what lets the two run side by side through
 * the migration.
 */
function itemFromIssue(issue, repoKey) {
  const body = issue.body || '';
  const names = (issue.labels || []).map(l =>
    labelKey(l.name || l).toLowerCase()
  );
  const has = name => names.includes(name);
  const open = issue.state !== 'closed';

  let state;
  if (!open) {
    // `not_planned` is withdrawn; anything else — including a null reason on
    // issues closed before GitHub recorded one — is a pass. Defaulting the
    // other way would silently downgrade every historical pass to withdrawn.
    state =
      issue.state_reason === 'not_planned' ? STATUS.WITHDRAWN : STATUS.DONE;
  } else if (has(LABELS.FAILED)) {
    // A failed test stays OPEN and is re-checked by every later drain until a
    // fix makes it pass (RFD-003 §1). Closing on failure is how a bug stops
    // being looked at.
    state = STATUS.FAILED;
  } else if (has(LABELS.NEEDS_BUILD)) {
    state = STATUS.NEEDS_BUILD;
  } else if (has(LABELS.PARKED)) {
    state = STATUS.PARKED;
  } else {
    state = STATUS.OPEN;
  }

  const field = name => {
    const match = body.match(
      new RegExp(`\\*\\*${name}:\\*\\*\\s*(.+?)(?=\\s*·\\s*\\*\\*|\\s*$)`, 'm')
    );
    return match ? match[1].trim() : null;
  };

  // `Verifies:` never `closes:` — a test must not be closed by the very PR it
  // exists to verify (RFD-003 §2).
  const verifies = field('Verifies');
  const prMatch = verifies && verifies.match(/#(\d+)/);

  return {
    state,
    open,

    // The id exists at creation and never changes — the thing a comment id
    // could not be, since a comment had to be posted before it had one.
    testId: `${repoKey}#${issue.number}`,

    // The `[device-test]` prefix is for skimming notification lists; it is
    // noise once you are already looking at the queue.
    title: (issue.title || '').replace(/^\s*\[device-test\]\s*/i, ''),
    pr: prMatch ? prMatch[1] : null,
    delivery: field('Delivery'),
    needsRuntime: field('Needs runtime'),

    // When the test can run ("after ship": only once the change reaches the
    // phone) and the flag the change sits behind. The merge gate reads both
    // (verification.js); the enqueuer states them, so they stay on the test.
    runs: field('Runs'),
    behindFlag: field('Behind flag'),
    needsHuman: has(LABELS.NEEDS_HUMAN),

    // Unticked `CODE:` steps: work a worktree check can do before (or instead
    // of) any phone sitting. Read off the body, like the other free-text
    // fields — there is no label for it, because a label would have to be
    // kept in sync with the ticks and drift (the same lesson as RFD-003).
    codeSteps: codeStepCount(body),

    // Priority and ownership are labels too, so the board ranks and shows
    // who is on a test without opening it.
    priority:
      (issue.labels || [])
        .map(l => labelKey(String(l.name || l)))
        .find(n => PRIORITY.test(n)) || null,
    claimed: has(CLAIM_LABEL),

    // An issue body can stack two `### <glyph>` headings exactly as a comment
    // could, so forge #117's detection moves here rather than dying with the
    // comment medium.
    itemHeadings: itemHeadingCount(body),

    // Nothing left to drift: there is no glyph mirroring a Status line,
    // because there is no Status line. Kept on the shape so the board's
    // existing drift counter reads zero rather than undefined.
    headingDrift: false,
    glyph: null,
    statusText: '',

    // Notes are ordinary issue comments now. They are NOT fetched here: the
    // list endpoint returns bodies only, and a per-issue comment fetch would
    // turn one request per repo into one per test. The drain fetches them for
    // the item it is actually running.
    notes: [],
    commentUrl: issue.html_url,
    createdAt: issue.created_at,
  };
}

async function collect(repoFilter) {
  const targets = repoFilter
    ? REPOS.filter(r => r.key === repoFilter || r.repo === repoFilter)
    : REPOS;
  if (targets.length === 0) {
    throw new Error(
      `Unknown repo "${repoFilter}". Known: ${REPOS.map(r => r.key).join(', ')}`
    );
  }
  return Promise.all(targets.map(fetchRepoQueue));
}

/**
 * Days since an ISO timestamp, or null when it cannot be read.
 *
 * Built on protocol.js `minutesSince` so the unreadable-timestamp policy is
 * decided in one place. The hand-rolled version returned NaN for a garbage
 * date where minutesSince returns null, and status-board renders
 * `age === null ? '' : …` — so a bad created_at printed `(NaNd)`.
 */
function daysSince(iso) {
  const minutes = minutesSince(iso);
  return minutes === null ? null : Math.floor(minutes / (60 * 24));
}

/** A needs-build item older than this must be resolved (forge#196). */
const STALE_BUILD_DAYS = 14;

/** True for a needs-build item past the limit; false for anything unreadable. */
function isStaleBuild(item, now = Date.now()) {
  if (!item || item.state !== STATUS.NEEDS_BUILD) {
    return false;
  }
  const created = Date.parse(item.createdAt);
  if (Number.isNaN(created)) {
    return false;
  }
  return (now - created) / 86400000 > STALE_BUILD_DAYS;
}

/** An open agent-runnable test older than this is an agent failure (forge#211). */
const STALE_AGENT_DAYS = 7;

/**
 * True for an open test an agent could run (not needs-human, needs-build,
 * parked or failed) that has sat past the limit; false for anything
 * unreadable. A `failed` test is tracked by its bug, not by this clock.
 */
function isStaleAgentItem(item, now = Date.now()) {
  if (!item || item.state !== STATUS.OPEN || item.needsHuman) {
    return false;
  }
  const created = Date.parse(item.createdAt);
  if (Number.isNaN(created)) {
    return false;
  }
  return (now - created) / 86400000 > STALE_AGENT_DAYS;
}

/**
 * A reopen's reason is a comment that starts with `Reopened` (workflows.md →
 * "Keeping a test true"). The marker, not the timing, is what counts: a
 * reason added later, in answer to the board's flag, clears it, while the
 * drain results and remarks that follow a reopen never do (on alate#1974
 * those came hours and days later and explained nothing). "Reopen with
 * comment" posts the comment just before the reopen event, so a reason up to
 * REOPEN_REASON_LEAD_MS before the reopen counts too.
 */
const REOPEN_REASON = /^\s*reopened\b/i;
const REOPEN_REASON_LEAD_MS = 2 * 60 * 1000;

/**
 * Was this test's LAST reopen left without a reason? (forge#239)
 *
 * Without one, every later drain reads the open test as somebody's pending
 * decision (alate#1974 sat open eleven days). A reason is a `Reopened…`
 * comment after the last close (by position and by time, so a closing
 * comment that shares the close's second never counts). `timeline` is the
 * REST issue timeline, oldest first. Returns `{ reopenedAt }` for an
 * unexplained reopen, else null.
 */
function silentReopen(timeline) {
  const entries = Array.isArray(timeline) ? timeline : [];
  const at = entry => Date.parse(entry && entry.created_at);
  const lastIndex = (list, event) =>
    list.reduce(
      (last, entry, index) => (entry && entry.event === event ? index : last),
      -1
    );

  const reopenIdx = lastIndex(entries, 'reopened');
  if (reopenIdx === -1 || Number.isNaN(at(entries[reopenIdx]))) {
    return null;
  }
  const reopenedAt = at(entries[reopenIdx]);
  const closeIdx = lastIndex(entries.slice(0, reopenIdx), 'closed');
  const closedAt = closeIdx === -1 ? -Infinity : at(entries[closeIdx]);

  const explained = entries.some(
    (entry, index) =>
      index > closeIdx &&
      entry.event === 'commented' &&
      at(entry) > closedAt &&
      at(entry) >= reopenedAt - REOPEN_REASON_LEAD_MS &&
      REOPEN_REASON.test(entry.body || '')
  );
  return explained ? null : { reopenedAt: new Date(reopenedAt).toISOString() };
}

/** Run `fn` over `list` with at most `limit` calls in flight. */
async function mapLimit(list, limit, fn) {
  let next = 0;
  const worker = async () => {
    while (next < list.length) {
      const index = next;
      next += 1;
      await fn(list[index]);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, list.length) }, worker)
  );
}

/** Timeline reads in flight at once: dtq shares GitHub with the device read. */
const REOPEN_READ_LIMIT = 4;

/**
 * Mark every OPEN test whose last reopen has no reason (`item.silentReopen`).
 *
 * One timeline read per open test, at most REOPEN_READ_LIMIT at a time, and
 * only for the board (`dtq`), never the SessionStart hook: the list endpoint
 * carries no reopen history, so there is no cheaper way to tell which open
 * tests were ever closed. Closed tests are never read. A timeline that cannot
 * be read goes on the repo's `reopenErrors`, which marks the board
 * incomplete, never a clean result. `run` is for tests.
 */
async function flagSilentReopens(results, run = gh) {
  const work = results
    .filter(result => !result.error && Array.isArray(result.items))
    .flatMap(result =>
      result.items.filter(item => item.open).map(item => ({ result, item }))
    );
  await mapLimit(work, REOPEN_READ_LIMIT, async ({ result, item }) => {
    const number = item.testId.split('#')[1];
    try {
      const raw = await run([
        'api',
        `repos/${result.repo}/issues/${number}/timeline?per_page=100`,
        '--paginate',
      ]);
      item.silentReopen = silentReopen(parseGh(raw, `${item.testId} timeline`));
    } catch (error) {
      result.reopenErrors = [
        ...(result.reopenErrors || []),
        `${item.testId}: ${error.message || String(error)}`,
      ];
    }
  });
  return results;
}

module.exports = {
  silentReopen,
  flagSilentReopens,
  labelKey,
  resolveLabels,
  REPOS,
  STALE_BUILD_DAYS,
  isStaleBuild,
  STALE_AGENT_DAYS,
  isStaleAgentItem,
  STATUS,
  LABELS,
  PRIORITY,
  itemFromIssue,

  // ITEM_GLYPHS outlives the comment format: `itemHeadingCount` still counts
  // `### <glyph>` headings, because an ISSUE BODY can stack two tests exactly
  // as a comment could (forge #117). Everything else the glyphs served —
  // expectedGlyph, headingDrift, the restamp pass — went with the Status line.
  ITEM_GLYPHS,
  itemHeadingCount,
  codeStepCount,

  // Re-exported so callers get the whole queue surface from one require.
  ...require('./claim-lib'),
  checkGhReady,
  parseGh,
  fetchRepoQueue,
  fetchLabelledIssues,
  listLabelledIssues,
  fetchDeviceClaims,
  readDeviceClaims,
  collect,
  daysSince,
};
