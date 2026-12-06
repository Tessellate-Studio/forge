#!/usr/bin/env node
// The only way an automation merges a PR in a Tessellate repo.
//
// WHY THIS EXISTS. Two failures, both with a written history:
//
// 1. `gh pr merge --squash --auto` does not wait for CI here. GitHub's
//    auto-merge blocks only on REQUIRED status checks, and these repos are
//    private on the free tier, so `gh api repos/<r>/branches/<b>/protection`
//    403s with "Upgrade to GitHub Pro" and nothing can ever be required.
//    `--auto` then merges instantly, before CI starts, with the identical
//    success message it gives when it genuinely waited. On 2026-08-24 five
//    alate PRs each merged 1-2s after `--auto` with CI still queued. The
//    checks are not missing — alate runs nine of them and they pass — they
//    were simply never waited for. This command never merges before they
//    pass — but it does NOT wait for them either. It reads CI once
//    (observeCi), and a check still running is `unknown`, which refuses
//    (exit 10). Callers wait first with tools/checks-gate, as its own step.
//
// 2. Appending the litmus auto-ship-log row was a CRITICAL-RULES-level prose
//    obligation, and prose obligations get skipped: 2 of the 4 crash-monitor
//    PRs merged into alate on 2026-09-01/03 have no row. So the append happens
//    here, as a consequence of merging rather than a thing to remember.
//
// 3. The merge is pinned to the commit whose CI was read, and its outcome is
//    the PR's STATE, not the call's exit code (forge#227). It goes through
//    the same step as forge-merge (tools/merge/lib/merge.js pinnedMerge).
//
// There is NO `--auto` code path and no `--force`. A gate the caller can
// decline to invoke is not a gate, which is why this performs the merge
// itself rather than returning a verdict for someone to honour.
//
// No commander, no chalk, no dependency beyond Node. This runs by absolute
// path out of a plugin cache; every `require` of a package is a way for it to
// fail somewhere the caller cannot see.

'use strict';

const { spawn } = require('child_process');
const { readCi, readFiles, readContent } = require('./lib/github');
const rest = require('../github-rest/lib/rest');
const { readStart, pinnedMerge } = require('../merge/lib/merge');
const { mergeOutcome } = require('./lib/outcome');
const {
  routeFix,
  summariseChecks,
  classifyFiles,
  detectDependencyChanges,
  jsonChangeKind,
  isContentJudged,
  isRevertOfAutoFix,
  SOURCE_PROFILES,
} = require('./lib/route');
const {
  fetchVerification,
} = require('../../skills/device-test/scripts/verification');

const EXIT = {
  MERGED: 0,
  INTERNAL: 1,
  USAGE: 2,
  REFUSED: 10,
  MERGED_LOG_FAILED: 11,
};

const COOLDOWN_DAYS = 14;
const LEDGER_REPO = 'Tessellate-Studio/litmus';
const LEDGER_PATH = 'auto-ship-log.md';

const REQUIRED_FLAGS = ['repo', 'pr', 'source', 'what'];

const USAGE = `safe-merge — merge an automated fix only when the checks that exist have passed

  --repo     <owner/name>        required
  --pr       <number>            required
  --source   <skill name>        required  (crash-monitor, status-check, security-sweep, roadmap-pulse)
  --what     <one line>          required  (for the auto-ship log)
  --declare  guard|rewrite       required  except for security-sweep / roadmap-pulse (see SOURCE_PROFILES)
  --why      <free text>         optional  (recorded, never routed on)
  --dry-run                      optional  (print the verdict, merge nothing)

Exit: 0 merged · 10 refused · 11 merged but the log append failed · 2 usage ·
1 internal, or the merge outcome could not be read (look at the PR before retrying)`;

// ---------------------------------------------------------------------------
// Process plumbing
// ---------------------------------------------------------------------------

/**
 * Run a command, capturing stdout. `shell: false` on purpose — but note that
 * on Windows this means the target must be a real executable, not a `.cmd`
 * shim (`npm` is `npm.cmd` and would ENOENT here; `gh` and `git` are .exe).
 * An ENOENT is reported as a distinct failure so an environment problem never
 * reads as a property of the fix being judged.
 */
function run(command, args, input) {
  return new Promise(resolve => {
    const child = spawn(command, args, { shell: false });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => {
      stdout += chunk;
    });
    child.stderr.on('data', chunk => {
      stderr += chunk;
    });
    child.on('error', error => {
      resolve({
        ok: false,
        code: null,
        stdout: '',
        stderr: String(error.message),
      });
    });
    child.on('close', code => {
      resolve({
        ok: code === 0,
        code,
        stdout: stdout.trim(),
        stderr: stderr.trim(),
      });
    });
    if (input !== undefined) {
      child.stdin.end(input);
    } else {
      child.stdin.end();
    }
  });
}

const gh = (args, input) => run('gh', args, input);

// ---------------------------------------------------------------------------
// Observers. Each returns {status, detail} and decides nothing.
// ---------------------------------------------------------------------------

/** CI. Fetch only — the bucket-to-status rules live in summariseChecks, where they are tested. */
async function observeCi(repo, sha) {
  const read = await readCi(gh, repo, sha);
  if (!read.ok) {
    return {
      status: 'unknown',
      detail: `gh-unavailable: ${read.detail}`.slice(0, 200),
    };
  }
  return summariseChecks(read.checks);
}

/**
 * Cooldown, read from the server's commit history rather than a ledger.
 * A ledger has to be written and the writer kept forgetting; a revert cannot
 * fail to record itself. Reading from GitHub rather than a local checkout also
 * means no `git fetch` and no dependence on a clone existing.
 */
async function observeCooldown(repo, paths) {
  if (!paths.length) {
    return { status: 'unknown', detail: 'no paths to check' };
  }
  const since = new Date(Date.now() - COOLDOWN_DAYS * 86400000).toISOString();
  const subjects = [];
  for (const path of paths) {
    const query = `repos/${repo}/commits?since=${since}&path=${encodeURIComponent(
      path
    )}`;
    const result = await gh(['api', query, '--jq', '.[].commit.message']);
    if (!result.ok) {
      return {
        status: 'unknown',
        detail: `commit history unreadable: ${result.stderr}`.slice(0, 200),
      };
    }
    subjects.push(...result.stdout.split('\n').filter(Boolean));
  }
  if (isRevertOfAutoFix(subjects)) {
    const hit = subjects.find(subject =>
      /^revert[\s"':]/i.test(subject.trim())
    );
    return {
      status: 'active',
      detail: `revert in last ${COOLDOWN_DAYS}d: ${hit.slice(0, 80)}`,
    };
  }
  return {
    status: 'clear',
    detail: `no revert touching these paths in ${COOLDOWN_DAYS}d (${subjects.length} commits scanned)`,
  };
}

/**
 * What moved inside each changed JSON manifest (forge#146), read at the PR's
 * base and head commits. An unreadable side yields 'unknown', which route.js
 * judges as strictly as before.
 */
async function observeManifestKinds(repo, paths, start) {
  const kinds = {};
  await Promise.all(
    paths.filter(isContentJudged).map(async path => {
      const [before, after] = await Promise.all([
        readContent(gh, repo, path, start && start.baseRefOid),
        readContent(gh, repo, path, start && start.headRefOid),
      ]);
      kinds[path] = jsonChangeKind(before, after);
    })
  );
  return kinds;
}

/** Diff facts. Line counts are production-only, so a big test file never fails the shape check. */
async function observeDiff(repo, pr, start) {
  const files = await readFiles(gh, repo, pr);
  if (!files) {
    return null;
  }
  const norm = file =>
    String(file.path).replace(/\\/g, '/').replace(/^\.\//, '');
  const paths = files.map(norm);
  const kinds = await observeManifestKinds(repo, paths, start);
  const classified = classifyFiles(paths, kinds);
  const production = new Set(classified.production);
  let linesAdded = 0;
  let linesRemoved = 0;
  for (const file of files) {
    if (production.has(norm(file))) {
      linesAdded += file.additions || 0;
      linesRemoved += file.deletions || 0;
    }
  }
  return {
    productionFiles: classified.production,
    testFiles: classified.test,
    docFiles: classified.doc,
    releaseFiles: classified.release,
    manifestKinds: kinds,
    ...detectDependencyChanges(classified.production, kinds),
    linesAdded,
    linesRemoved,
  };
}

// ---------------------------------------------------------------------------
// The auto-ship log
// ---------------------------------------------------------------------------

function insertLedgerRow(markdown, row) {
  const lines = markdown.split('\n');
  let last = -1;
  for (let index = 0; index < lines.length; index += 1) {
    if (/^\|\s*20\d\d-\d\d-\d\d\s*\|/.test(lines[index])) {
      last = index;
    }
  }
  if (last === -1) {
    return null;
  }
  lines.splice(last + 1, 0, row);
  return lines.join('\n');
}

async function appendLedgerRow(row) {
  const read = await gh([
    'api',
    `repos/${LEDGER_REPO}/contents/${LEDGER_PATH}`,
  ]);
  if (!read.ok) {
    return {
      ok: false,
      detail: read.stderr || 'could not read the auto-ship log',
    };
  }
  let current;
  try {
    current = JSON.parse(read.stdout);
  } catch (error) {
    return { ok: false, detail: 'could not parse the auto-ship log response' };
  }
  const markdown = Buffer.from(current.content, 'base64').toString('utf8');
  const updated = insertLedgerRow(markdown, row);
  if (updated === null) {
    return {
      ok: false,
      detail: 'no dated table row found — the log format changed',
    };
  }
  const body = JSON.stringify({
    message: 'chore(auto-ship-log): record an automated merge',
    content: Buffer.from(updated, 'utf8').toString('base64'),
    sha: current.sha,
    branch: 'main',
  });
  const write = await gh(
    [
      'api',
      `repos/${LEDGER_REPO}/contents/${LEDGER_PATH}`,
      '-X',
      'PUT',
      '--input',
      '-',
    ],
    body
  );
  return write.ok
    ? { ok: true }
    : { ok: false, detail: write.stderr || 'PUT failed' };
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

const FOOTER = [
  'This says the fix passed the checks that exist. It does not say the fix is',
  'correct — no test here covered the crash being fixed, which is why it',
  'reached production.',
].join('\n');

function renderVerdict(verdict, options) {
  const width = Math.max(...verdict.checks.map(check => check.name.length));
  const rows = verdict.checks.map(
    check =>
      `  ${check.name.padEnd(width)}  ${check.status.padEnd(7)}  ${
        check.evidence
      }`
  );
  const head = `safe-merge ${options.repo}#${options.pr} — ${
    verdict.route === '4a' ? 'MERGE' : 'REFUSE'
  }`;
  const why = options.why
    ? [`  declared: ${options.declare} — ${options.why}`]
    : [];
  return [head, '', ...rows, ...why].join('\n');
}

// ---------------------------------------------------------------------------
// Entry
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const options = { dryRun: false };
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === '--dry-run') {
      options.dryRun = true;
    } else if (token === '--help' || token === '-h') {
      options.help = true;
    } else if (token.startsWith('--')) {
      const key = token
        .slice(2)
        .replace(/-([a-z])/g, (_match, chr) => chr.toUpperCase());
      index += 1;
      options[key] = argv[index];
    }
  }
  return options;
}

function usageError(message) {
  process.stderr.write(`${message}\n\n${USAGE}\n`);
  return EXIT.USAGE;
}

/**
 * Merge, then record. The append is a consequence of merging rather than a
 * thing the caller has to remember, and its failure gets its own exit code —
 * a merged PR with no breadcrumb is a different situation from a refusal, and
 * the two must not be reported the same way.
 */
/** A merge step's result that is not this run's merge: report it, and the exit it maps to. */
function notMerged(result) {
  process.stdout.write(`\n${result.line}\n`);
  if (result.detail) {
    process.stderr.write(`${result.detail}\n`);
  }
  return mergeOutcome(result) === 'unknown' ? EXIT.INTERNAL : EXIT.REFUSED;
}

async function mergeAndRecord(options, sha, prView) {
  const merged = await pinnedMerge({
    repo: options.repo,
    pr: options.pr,
    sha,
    prView,
    merge: pinned =>
      rest.prMerge(rest.throwing(gh), options.repo, options.pr, {
        sha: pinned,
      }),
    sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
  });
  if (mergeOutcome(merged) !== 'record') {
    return notMerged(merged);
  }
  process.stdout.write(`\n${merged.line}\n`);

  const today = new Date().toISOString().slice(0, 10);
  const prLink = `[#${options.pr}](https://github.com/${options.repo}/pull/${options.pr})`;
  const repoName = options.repo.split('/').pop();
  const note = options.why ? `${options.what} — ${options.why}` : options.what;
  const row = `| ${today} | ${options.source} | ${repoName} | ${prLink} | ${note} | safe-merge |`;

  const logged = await appendLedgerRow(row);
  if (!logged.ok) {
    process.stderr.write(
      `\nAUTO-SHIP LOG APPEND FAILED: ${logged.detail}\n` +
        'The merge happened and the breadcrumb is MISSING. Add this row by hand:\n' +
        `${row}\n`
    );
    process.stdout.write(`\n${FOOTER}\n`);
    return EXIT.MERGED_LOG_FAILED;
  }
  process.stdout.write(`Auto-ship log updated.\n\n${FOOTER}\n`);
  return EXIT.MERGED;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    process.stdout.write(`${USAGE}\n`);
    return EXIT.MERGED;
  }
  const missing = REQUIRED_FLAGS.filter(flag => !options[flag]);
  if (missing.length) {
    return usageError(
      `missing required flag(s): ${missing.map(flag => `--${flag}`).join(', ')}`
    );
  }

  // Sources that skip the declaration ratchet (forge#86) may omit --declare.
  // Everyone else must still declare, and a given value must still be valid.
  const profile = SOURCE_PROFILES[options.source];
  const declareOptional = Boolean(
    profile && profile.skip.includes('declare-vs-shape')
  );
  const declareValid =
    options.declare === 'guard' || options.declare === 'rewrite';
  if (!declareValid && !(declareOptional && options.declare === undefined)) {
    return usageError('--declare must be exactly "guard" or "rewrite"');
  }

  // The head commit, read once (the same first step as forge-merge): CI is
  // read on it, and only it is merged. The reads that do not need it run
  // alongside.
  const prView = () => rest.prView(rest.throwing(gh), options.repo, options.pr);

  // The diff is read after the start: judging a manifest needs the PR's base
  // and head commits (forge#146).
  const [opened, deviceVerification] = await Promise.all([
    readStart(prView, `${options.repo}#${options.pr}`),
    fetchVerification(options.repo, options.pr),
  ]);
  if (opened.fail) {
    return notMerged(opened.fail);
  }
  const diff = await observeDiff(options.repo, options.pr, opened.start);
  const head = opened.start.headRefOid;
  const [ci, cooldown] = await Promise.all([
    observeCi(options.repo, head),
    observeCooldown(options.repo, diff ? diff.productionFiles : []),
  ]);
  const verdict = routeFix({
    diff,
    ci,
    cooldown,
    deviceVerification,
    source: options.source,
    declaredClass: options.declare,
  });

  process.stdout.write(`${renderVerdict(verdict, options)}\n`);

  if (verdict.route === '4b') {
    process.stdout.write('\nRefused. The PR stays open for a human.\n');
    return EXIT.REFUSED;
  }
  if (options.dryRun) {
    process.stdout.write('\n--dry-run: would merge. Nothing was changed.\n');
    return EXIT.MERGED;
  }

  return mergeAndRecord(options, head, prView);
}

main()
  .then(code => process.exit(code))
  .catch(error => {
    process.stderr.write(`${error.stack || error.message || String(error)}\n`);
    process.exit(EXIT.INTERNAL);
  });
