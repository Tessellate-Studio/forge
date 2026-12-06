// What every NEW issue must carry, in one place (forge#188, forge#189).
//
// Three filing routes used to hold their own copy of this rule, or none:
// `wi new` checked it, `dtq enqueue` set a P label but never an area, and a
// raw `gh issue create` checked nothing. In alate (2026-11-16) 54 of 87 open
// issues had no area label, 24 of them device tests. Every route now asks
// this module, so the rule cannot differ between them.
//
//   * exactly one priority label, P0–P3;
//   * one area label, in a repo that has area labels (AREA in labels.js).
//
// Rule and reasons: standards/workflows.md → "Filing an issue".

const { AREA, labelKey } = require('./labels');

const P_ANY = /^P\d+$/i;
const P_VALID = /^P[0-3]$/;

/** `Tessellate-Studio/alate` or `alate` → `alate`. */
const shortRepo = repo =>
  String(repo || '')
    .trim()
    .replace(/\.git$/, '')
    .split('/')
    .pop();

/** The area label names a repo's issues must pick from; [] = none needed. */
function areasFor(repo) {
  return (AREA[shortRepo(repo)] || []).map(l => l.name);
}

/**
 * What a new issue in `repo` with these labels is missing.
 *
 * @param {string}   repo   short or owner/name
 * @param {string[]} labels names or keys, with or without emoji
 * @returns {string[]} one line per problem; [] when it may be filed
 */
function filingProblems(repo, labels) {
  const keys = (labels || []).map(l => labelKey(String(l)));
  const problems = [];

  const ps = keys.filter(k => P_ANY.test(k));
  if (ps.length !== 1 || !P_VALID.test(ps[0].toUpperCase())) {
    problems.push(
      `exactly one priority label P0–P3 (got ${
        ps.length ? ps.join(', ') : 'none'
      })`
    );
  }

  const areas = areasFor(repo);
  if (areas.length && !keys.some(k => areas.includes(k))) {
    problems.push(`an area label, one of: ${areas.join(', ')}`);
  }
  return problems;
}

/**
 * The area labels found on related items (a PR and the issues it closes),
 * restricted to `repo`'s own areas, first seen first. An area from another
 * repo's set means nothing here, so it is dropped rather than copied.
 */
function areasFrom(repo, labelLists) {
  const allowed = areasFor(repo);
  const seen = [];
  for (const name of (labelLists || []).flat()) {
    const k = labelKey(String(name));
    if (allowed.includes(k) && !seen.includes(k)) {
      seen.push(k);
    }
  }
  return seen;
}

module.exports = { areasFor, areasFrom, filingProblems, shortRepo };
