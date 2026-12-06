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

/**
 * A file's text at a commit: the string, null when the file does not exist
 * there (HTTP 404), undefined when it could not be read. route.js treats
 * undefined as the strict answer, so a failed read never loosens the gate.
 */
async function readContent(gh, repo, path, ref) {
  if (!ref) {
    return undefined;
  }
  const result = await gh([
    'api',
    `repos/${repo}/contents/${path
      .split('/')
      .map(encodeURIComponent)
      .join('/')}?ref=${ref}`,
    '--jq',
    '.content',
  ]);
  if (!result.ok) {
    return /HTTP 404|Not Found/i.test(result.stderr || '') ? null : undefined;
  }
  try {
    return Buffer.from(result.stdout.replace(/\s/g, ''), 'base64').toString(
      'utf8'
    );
  } catch {
    return undefined;
  }
}

module.exports = { readCi, readFiles, readContent };
