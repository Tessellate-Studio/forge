// safe-merge's GitHub reads, by REST only (forge#218). `gh pr checks`,
// `gh pr view` and `gh pr merge` go through GraphQL, which a Claude Code cloud
// session refuses, so the CLI could not read or merge anything there. Each
// call takes the CLI's own runner ({ok, stdout, stderr}, never throwing) and
// answers in a shape that says whether it worked; none of them decides.

'use strict';

const rest = require('../../github-rest/lib/rest');

/**
 * The PR's checks as `{name, bucket}` rows, or why they could not be read.
 * With `sha`, the checks of that commit: the one safe-merge will merge
 * (forge#227), since the pull ref lags a push.
 */
async function readCi(gh, repo, pr, sha) {
  try {
    return {
      ok: true,
      checks: await rest.prChecks(rest.throwing(gh), repo, pr, sha),
    };
  } catch (error) {
    return { ok: false, detail: rest.errorText(error) };
  }
}

/** Every changed file as `{path, additions, deletions}`, or null on a failed read. */
async function readFiles(gh, repo, pr) {
  try {
    return await rest.prFiles(rest.throwing(gh), repo, pr);
  } catch {
    return null;
  }
}

// The merge itself is not here: it goes through the step forge-merge uses
// (tools/merge/lib/merge.js pinnedMerge), pinned to the checked commit and
// confirmed by the PR's state (forge#227).

module.exports = { readCi, readFiles };
