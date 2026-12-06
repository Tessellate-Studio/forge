// forge-merge: one merge command for every repo (forge#222).
//
// Before this, forge skills merged with checks-gate + a REST merge call, and
// alate kept its own scripts/merge-on-green.sh with a second copy of the
// check rules (both needed the same "newest run by id" fix: forge#221,
// alate#2176). This is the one route:
//
//   1. the PR's state (already merged or closed → say so, stop; a draft →
//      refuse, because a draft is held on purpose);
//   2. checks-gate, run as it is, so its waiting rules live in one place,
//      on the head commit read in step 1 (the one step 5 pins);
//   3. the device-test queue — the rule the merge-gate hook enforces on a
//      merge it can see (forge#104). A merge made inside this CLI is not one
//      it sees, so the CLI asks the same question;
//   4. the repo's own pre-merge checks, declared in `.forge/merge.json` on
//      the BASE branch, so the PR being merged cannot choose its own checks
//      (alate: its regression-log key check);
//   5. the REST merge, pinned to the head the checks passed on;
//   6. the PR's STATE decides the result, never the merge call's exit code
//      (alate 2026-09-07: one merge reported both ways).
//
// Every dependency is passed in; bin `forge-merge` (cli.js) wires the real ones.

'use strict';

const { errorText: reason } = require('../../github-rest/lib/rest');
const { EXIT: GATE } = require('../../checks-gate/lib/gate');

const RESULT = {
  MERGED: 'MERGED',
  WOULD_MERGE: 'WOULD MERGE',
  CLOSED: 'CLOSED',
  CHECKS_RED: 'CHECKS RED',
  NO_CHECKS: 'NO CHECKS',
  TIMED_OUT: 'TIMED OUT',
  REFUSED: 'REFUSED',
  UNKNOWN: 'UNKNOWN',
};

const EXIT = {
  MERGED: 0,
  WOULD_MERGE: 0,
  UNKNOWN: 1,
  USAGE: 2,

  // checks-gate's own codes, so a red gate reads the same from either tool.
  CHECKS_RED: GATE.RED,
  NO_CHECKS: GATE.NO_CHECKS,
  TIMED_OUT: GATE.TIMED_OUT,
  REFUSED: 13,
  CLOSED: 14,
};

/** checks-gate's non-green exits. 0 is green, or no CI at all. */
/** Reads of a PR GitHub answers `mergeable: null` for, before UNKNOWN. */
const MERGEABLE_TRIES = 5;

const GATE_RESULT = {
  [GATE.RED]: 'CHECKS_RED',
  [GATE.NO_CHECKS]: 'NO_CHECKS',
  [GATE.TIMED_OUT]: 'TIMED_OUT',
};

// `mergedHere` is true on exactly one result: a MERGED this run's own merge
// call made. A caller that records its merges (safe-merge's ledger) reads it.
const done = (key, line, detail = '', mergedHere = false) => ({
  mergedHere,
  result: RESULT[key],
  code: EXIT[key],
  line: `RESULT: ${RESULT[key]} — ${line}`,
  detail,
});

/** A PR reader for one run: the PR, or the UNKNOWN result that ends the run. */
const readPr = (prView, label) => when =>
  prView().then(
    pull => ({ pull }),
    error => ({
      fail: done(
        'UNKNOWN',
        `could not read ${label} ${when}: ${reason(error)}`
      ),
    })
  );

/**
 * The first step of every merge route: read the PR and stop on one that
 * cannot be merged now. `{start}` is the PR to merge; `{fail}` ends the run.
 * Merged or closed already: say so. A draft: refuse, because a draft is
 * held on purpose; a finished PR is marked ready first (and GitHub would
 * refuse a draft anyway).
 */
async function readStart(prView, label) {
  const first = await readPr(prView, label)('at the start');
  if (first.fail) {
    return first;
  }
  const start = first.pull;
  if (start.state === 'MERGED') {
    return { fail: done('MERGED', 'already merged before this run') };
  }
  if (start.state === 'CLOSED') {
    return { fail: done('CLOSED', `${label} was closed without merging`) };
  }
  if (start.isDraft) {
    return {
      fail: done(
        'REFUSED',
        `${label} is a draft, so it is held: if the work is finished, mark it ready (gh pr ready) and run again`
      ),
    };
  }
  return { start };
}

/**
 * The checks a repo declares in `.forge/merge.json` (`text` is its content
 * on the base branch, or null when it has none):
 *   { "preMerge": [ { "name": "…", "run": ["node", "scripts/x.mjs", "{pr}"] } ] }
 * `run` is an argument list, run with no shell; `{pr}` becomes the PR number
 * and `{sha}` the head commit being merged. No file is no checks. Anything
 * else malformed, a misspelt key included, throws: skipping a check the repo
 * asked for would be a silent pass.
 */
function parsePreMerge(text) {
  if (text === null) {
    return [];
  }
  const bad = why => new Error(`.forge/merge.json: ${why}`);
  let config;
  try {
    config = JSON.parse(text);
  } catch (error) {
    throw bad(`not JSON: ${error.message}`);
  }
  const keys =
    config && typeof config === 'object' && !Array.isArray(config)
      ? Object.keys(config)
      : [];
  if (keys.length !== 1 || keys[0] !== 'preMerge') {
    throw bad(
      `must be { "preMerge": [...] } and nothing else (has: ${
        keys.join(', ') || typeof config
      })`
    );
  }
  const checks = config.preMerge;
  const wellFormed =
    Array.isArray(checks) &&
    checks.every(
      check =>
        check &&
        typeof check.name === 'string' &&
        Array.isArray(check.run) &&
        check.run.length > 0 &&
        check.run.every(arg => typeof arg === 'string')
    );
  if (!wellFormed) {
    throw bad('preMerge must be [{ name, run: [argv…] }]');
  }
  return checks;
}

/**
 * @param {object} o
 * @param {string} o.repo owner/name
 * @param {string} o.pr   digits
 * @param {() => Promise<object>} o.prView   rest.prView for this PR (state, isDraft, headRefOid, baseRefName, mergeableState, mergeCommit)
 * @param {(sha: string) => Promise<{code: number, line: string}>} o.gate  checks-gate on that commit: exit code and RESULT line
 * @param {() => Promise<{status: string, detail: string, refusal?: string}>} o.device  the device-test verification; `refusal` is the text to show when pending
 * @param {(start: object) => Promise<Array<{name: string, run: string[]}>>} o.loadPreMerge  the checks, from the base branch
 * @param {(check, start: object) => Promise<{code: number|null, output: string}>} o.runCheck  code null: did not start or finish
 * @param {(sha: string) => Promise<object>} o.merge  the REST merge, pinned to `sha`
 */
async function mergePr({
  repo,
  pr,
  prView,
  gate,
  device,
  loadPreMerge,
  runCheck,
  merge,
  sleep,
  settleMs = 3000,
  log = () => {},
  dryRun = false,
}) {
  const label = `${repo}#${pr}`;
  const opened = await readStart(prView, label);
  if (opened.fail) {
    return opened.fail;
  }
  const { start } = opened;

  // Before the CI wait, which can take two hours: a malformed config or a
  // stale checkout should stop the run in seconds, not after it.
  let preMerge;
  try {
    preMerge = await loadPreMerge(start);
  } catch (error) {
    return done(
      'UNKNOWN',
      `could not load the pre-merge checks: ${reason(error)}`
    );
  }

  const gated = await gate(start.headRefOid);
  if (gated.code !== 0) {
    const key = GATE_RESULT[gated.code] || 'UNKNOWN';
    return done(
      key,
      `checks on ${start.headRefOid} did not pass; not merged`,
      gated.line
    );
  }
  log(gated.line);

  // After the wait, not before: a device test can pass while CI runs.
  const queue = await device();
  if (queue.status === 'pending') {
    return done(
      'REFUSED',
      `${queue.detail}: nobody has seen this change pass on a device yet (forge#104)`,
      queue.refusal
    );
  }
  if (queue.status !== 'clear') {
    return done(
      'UNKNOWN',
      `could not confirm the device-test queue: ${queue.detail}`
    );
  }

  for (const check of preMerge) {
    const out = await runCheck(check, start);

    // Any exit code is the check's answer; read the output to tell a refusal
    // from a crash. No exit code at all: it did not start, or did not finish.
    if (typeof out.code !== 'number') {
      return done(
        'UNKNOWN',
        `pre-merge check "${check.name}" did not run to the end`,
        out.output
      );
    }
    if (out.code !== 0) {
      return done(
        'REFUSED',
        `pre-merge check "${check.name}" failed (exit ${out.code})`,
        out.output
      );
    }
  }

  return pinnedMerge({
    repo,
    pr,
    sha: start.headRefOid,
    prView,
    merge,
    sleep,
    settleMs,
    dryRun,
  });
}

/**
 * The last step of every merge route (forge-merge, safe-merge: forge#227).
 * Given the commit the checks passed on: re-read the PR (closed, merged, or
 * a newer head: stop), merge exactly that commit, then let the PR's STATE
 * decide, never the call's exit code (alate 2026-09-07: one merge reported
 * both ways). Returns the same {result, code, line, detail} as mergePr.
 */
async function pinnedMerge({
  repo,
  pr,
  sha,
  prView,
  merge,
  sleep,
  settleMs = 3000,
  dryRun = false,
}) {
  const label = `${repo}#${pr}`;
  const view = readPr(prView, label);

  // The checks passed on one head. A push since then is code nobody checked.
  // GitHub answers `mergeable: null` while it is still working the answer
  // out, so a null read gets a pause and another read (forge#229).
  let again = await view('after the checks');
  for (
    let tries = 0;
    tries < MERGEABLE_TRIES &&
    !again.fail &&
    again.pull.state === 'OPEN' &&
    again.pull.mergeable === null;
    tries += 1
  ) {
    await sleep(settleMs);
    again = await view('after the checks');
  }
  if (again.fail) {
    return again.fail;
  }
  const head = again.pull;
  if (head.state === 'MERGED' || head.state === 'CLOSED') {
    return done(
      head.state,
      `${label} was ${head.state.toLowerCase()} by someone else during this run`
    );
  }
  if (head.headRefOid !== sha) {
    return done(
      'REFUSED',
      `the head moved from ${sha} to ${head.headRefOid} after the checks; run again`
    );
  }

  // Before any merge call, dry run included: a WOULD MERGE on a PR GitHub
  // calls conflicting is a false answer (alate#2233, forge#229).
  if (head.mergeable === false) {
    const base = head.baseRefName || 'the base';
    return done(
      'REFUSED',
      `${label} conflicts with ${base}; merge ${base} into it, then run again`
    );
  }
  if (head.mergeable !== true) {
    return done(
      'UNKNOWN',
      `could not tell whether ${label} can merge (GitHub said mergeable: ${head.mergeable}); run again`
    );
  }

  // Every gate has answered: a dry run (a shadow next to another route,
  // alate#2175) stops here, at the one step that changes anything.
  if (dryRun) {
    return done('WOULD_MERGE', sha);
  }
  let mergeError = '';
  try {
    await merge(sha);
  } catch (error) {
    mergeError = reason(error);
  }

  // The state decides, never the call's exit code. Read it at once; only a
  // PR still open gets a moment to settle and one more read.
  let after = await view('after the merge call');
  if (!after.fail && after.pull.state === 'OPEN') {
    await sleep(settleMs);
    after = await view('after the merge call');
  }
  if (after.fail) {
    return { ...after.fail, detail: mergeError };
  }
  const end = after.pull;
  if (end.state === 'MERGED') {
    // Ours only if our call succeeded: a call that failed while the PR
    // merged is someone else's merge (or one we cannot claim).
    return done('MERGED', end.mergeCommit || '-', mergeError, !mergeError);
  }
  if (end.state === 'OPEN') {
    // A push landed after the re-read, so GitHub refused the pinned merge.
    if (end.headRefOid !== sha) {
      return done(
        'REFUSED',
        'the head moved during the merge call; run again',
        mergeError
      );
    }
    const mergeable =
      end.mergeableState === 'dirty'
        ? 'CONFLICTING'
        : String(end.mergeableState || '?').toUpperCase();
    return done(
      'REFUSED',
      `PR still OPEN (mergeable: ${mergeable})`,
      mergeError
    );
  }
  return done(
    'UNKNOWN',
    `PR state is '${end.state}' after the merge call`,
    mergeError
  );
}

module.exports = {
  mergePr,
  readStart,
  pinnedMerge,
  parsePreMerge,
  RESULT,
  EXIT,
};
