// safe-merge's three GitHub calls, by REST only (forge#218). `gh pr checks`,
// `gh pr view` and `gh pr merge` go through GraphQL, which a Claude Code cloud
// session refuses, so the CLI could not read or merge anything there. Each
// call takes the CLI's own runner ({ok, stdout, stderr}, never throwing) and
// answers in a shape that says whether it worked; none of them decides.

'use strict';

const rest = require('../../github-rest/lib/rest');

const reason = error => String(error.stderr || error.message).trim();

/** The PR's checks as `{name, bucket}` rows, or why they could not be read. */
async function readCi(gh, repo, pr) {
  try {
    return { ok: true, checks: await rest.prChecks(rest.throwing(gh), repo, pr) };
  } catch (error) {
    return { ok: false, detail: reason(error) };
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

/** Squash-merge. `{ok: false, detail}` carries GitHub's refusal. */
async function mergePr(gh, repo, pr) {
  try {
    await rest.prMerge(rest.throwing(gh), repo, pr);
    return { ok: true, detail: '' };
  } catch (error) {
    return { ok: false, detail: reason(error) };
  }
}

module.exports = { readCi, readFiles, mergePr };
