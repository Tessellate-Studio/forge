// What a gh porcelain command looks like, in one place (forge#218, forge#220).
//
// `gh pr`, `gh issue`, `gh label`, `gh repo`, `gh search`, `gh release` and
// `gh api graphql` go through GitHub's GraphQL API, which a Claude Code cloud
// session refuses. The code guard and the docs guard both read these, so a
// new group is one edit here.

'use strict';

const fs = require('fs');
const path = require('path');

/** The command groups, as a regex source fragment: `(?:pr|issue|…)`. */
const PORCELAIN_GROUPS = '(?:pr|issue|label|repo|search|release)';

/**
 * A porcelain command in text: `gh <group> <verb>` or `gh api graphql`. Not
 * `forge-gh issue …`: the lookbehind keeps forge's own REST CLI (forge#223)
 * from reading as the porcelain it replaces.
 */
const PORCELAIN_COMMAND = String.raw`(?<![\w-])gh\s+(?:${PORCELAIN_GROUPS}\s+[a-z-]+|api\s+graphql\b)`;

/** Every file under `dir` whose name `match` accepts, skipping `skip` folders. */
function walk(
  dir,
  match,
  skip = ['node_modules', '__tests__', '__fixtures__']
) {
  if (!fs.existsSync(dir)) {
    return [];
  }
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return skip.includes(entry.name) ? [] : walk(full, match, skip);
    }
    return match(entry.name) ? [full] : [];
  });
}

module.exports = { PORCELAIN_GROUPS, PORCELAIN_COMMAND, walk };
