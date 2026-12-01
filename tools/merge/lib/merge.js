// forge-merge: one merge command for every repo (forge#222).
//
// Before this, forge skills merged with checks-gate + a REST merge call, and
// alate kept its own scripts/merge-on-green.sh with a second copy of the
// check rules (both needed the same "newest run by id" fix: forge#221,
// alate#2176). This is the one route:
//
//   1. the PR's state (already merged or closed → say so, stop; a draft →
//      refuse, because promoting it is the owner's call);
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

const RESULT = {
  MERGED: 'MERGED',
  CLOSED: 'CLOSED',
  CHECKS_RED: 'CHECKS RED',
  NO_CHECKS: 'NO CHECKS',
  TIMED_OUT: 'TIMED OUT',
  REFUSED: 'REFUSED',
  UNKNOWN: 'UNKNOWN',
};

const EXIT = {
  MERGED: 0,
  UNKNOWN: 1,
  USAGE: 2,
  CHECKS_RED: 10,
  NO_CHECKS: 11,
  TIMED_OUT: 12,
  REFUSED: 13,
  CLOSED: 14,
};

/** checks-gate's exit codes (tools/checks-gate/cli.js). 0 is green, or no CI at all. */
const GATE_RESULT = { 10: 'CHECKS_RED', 11: 'NO_CHECKS', 12: 'TIMED_OUT' };

const done = (key, line, detail = '') => ({
  result: RESULT[key],
  code: EXIT[key],
  line: `RESULT: ${RESULT[key]} — ${line}`,
  detail,
});

const reason = error =>
  String((error && (error.stderr || error.message)) || '').trim();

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
 * @param {() => Promise<object>} o.prView   rest.prView for this PR (state, headRefOid, mergeable, mergeableState, mergeCommit)
 * @param {(sha: string) => Promise<{code: number, line: string}>} o.gate  checks-gate on that commit: exit code and RESULT line
 * @param {() => Promise<{status: string, detail: string}>} o.device  the device-test verification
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
}) {
  let start;
  try {
    start = await prView();
  } catch (error) {
    return done('UNKNOWN', `could not read ${repo}#${pr}: ${reason(error)}`);
  }
  if (start.state === 'MERGED') {
    return done('MERGED', 'already merged before this run');
  }
  if (start.state === 'CLOSED') {
    return done('CLOSED', `${repo}#${pr} was closed without merging`);
  }
  if (start.isDraft) {
    return done(
      'REFUSED',
      `${repo}#${pr} is a draft: marking it ready is the owner's call`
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

  const queue = await device();
  if (queue.status === 'pending') {
    return done(
      'REFUSED',
      `${queue.detail}: nobody has seen this change pass on a device yet (forge#104)`,
      'Run the test first (/forge:device-test), or merge before a device pass on purpose ' +
        `and say so on the PR: gh api repos/${repo}/issues/${pr}/labels -f 'labels[]=device-unverified'`
    );
  }
  if (queue.status !== 'clear') {
    return done(
      'UNKNOWN',
      `could not confirm the device-test queue: ${queue.detail}`
    );
  }

  let preMerge;
  try {
    preMerge = await loadPreMerge(start);
  } catch (error) {
    return done(
      'UNKNOWN',
      `could not load the pre-merge checks: ${reason(error)}`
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

  // The checks passed on one head. A push since then is code nobody checked.
  let head;
  try {
    head = await prView();
  } catch (error) {
    return done('UNKNOWN', `could not re-read ${repo}#${pr}: ${reason(error)}`);
  }
  if (head.state === 'MERGED' || head.state === 'CLOSED') {
    return done(
      head.state,
      `${repo}#${pr} was ${head.state.toLowerCase()} by someone else during this run`
    );
  }
  if (head.headRefOid !== start.headRefOid) {
    return done(
      'REFUSED',
      `the head moved from ${start.headRefOid} to ${head.headRefOid} after the checks; run again`
    );
  }

  let mergeError = '';
  try {
    await merge(head.headRefOid);
  } catch (error) {
    mergeError = reason(error);
  }

  // The state decides, never the call's exit code.
  await sleep(settleMs);
  let end;
  try {
    end = await prView();
  } catch (error) {
    return done(
      'UNKNOWN',
      `the merge call returned, but the PR state could not be read: ${reason(
        error
      )}`,
      mergeError
    );
  }
  if (end.state === 'MERGED') {
    return done('MERGED', end.mergeCommit || '-');
  }
  if (end.state === 'OPEN') {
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

module.exports = { mergePr, parsePreMerge, RESULT, EXIT };
