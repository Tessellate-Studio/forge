// safe-merge's GitHub reads, by REST only (forge#218). `gh pr checks`,
// `gh pr view` and `gh pr merge` go through GraphQL, which a Claude Code cloud
// session refuses, so the CLI could not read or merge anything there. Each
// call takes the CLI's own runner ({ok, stdout, stderr}, never throwing) and
// answers in a shape that says whether it worked; none of them decides.

'use strict';

const rest = require('../../github-rest/lib/rest');

/**
 * The checks of commit `sha` as `{name, bucket}` rows, or why they could not
 * be read. Always a commit, never the pull ref: `sha` is the one safe-merge
 * will merge, and the pull ref lags a push (forge#227).
 */
async function readCi(gh, repo, sha) {
  if (!sha) {
    return { ok: false, detail: 'no commit to read the checks of' };
  }
  try {
    return {
      ok: true,
      checks: await rest.prChecks(rest.throwing(gh), repo, null, sha),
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

module.exports = { readCi, readFiles };
