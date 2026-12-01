// What safe-merge does with the merge step's answer (forge#227). Kept out of
// cli.js, which runs on require, so the mapping is tested.

'use strict';

const { RESULT } = require('../../merge/lib/merge');

/**
 * `record`: this run merged the PR, so write the auto-ship ledger row.
 * `unknown`: the outcome could not be read; the PR may have merged, so the
 *   caller looks at it before retrying or reporting it unmerged.
 * `refused`: not merged by this run, including a PR merged before the run
 *   or by someone else during it (no ledger row: the row credits this run).
 */
function mergeOutcome(merged) {
  if (merged.mergedHere) {
    return 'record';
  }
  if (merged.result === RESULT.UNKNOWN) {
    return 'unknown';
  }
  return 'refused';
}

module.exports = { mergeOutcome };
