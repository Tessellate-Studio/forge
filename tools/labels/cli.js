#!/usr/bin/env node

// forge-label <key> [--repo <name|owner/name>]
//
// Prints a label's CURRENT name, so a hand-typed command never sends a stale
// one (RFD 005): `gh issue list -l "$(forge-label P1)"`. With --repo it reads
// the repo's live labels; without, it prints the registry's display name.
// Exit 1 when the repo has no label for the key: an empty -l would list
// everything, and a wrong name would silently list nothing.

const { execFileSync } = require('child_process');
const { displayName, resolveLabel } = require('./lib/labels');
const { listLabels } = require('../github-rest/lib/rest');
const { slug } = require('../backlog-migrate/lib/github');

function main(
  argv,
  { run = execFileSync, out = console.log, err = console.error } = {}
) {
  const at = argv.indexOf('--repo');
  const key = argv.find(
    (a, i) => !a.startsWith('--') && (at < 0 || i !== at + 1)
  );
  const repo = at >= 0 ? argv[at + 1] : null;
  if (!key || (at >= 0 && !repo)) {
    err('usage: forge-label <key> [--repo <name|owner/name>]');
    return 2;
  }
  if (!repo) {
    out(displayName(key));
    return 0;
  }
  const repoSlug = slug(repo);

  // REST, not `gh label list`: that goes through GraphQL, which a cloud
  // session refuses (forge#218).
  const live = listLabels(
    args => run('gh', args, { encoding: 'utf8', maxBuffer: 1 << 26 }),
    repoSlug
  );
  const name = resolveLabel(key, live);
  if (!name) {
    err(`${repoSlug} has no label for "${key}"`);
    return 1;
  }
  out(name);
  return 0;
}

if (require.main === module) {
  process.exit(main(process.argv.slice(2)));
}

module.exports = { main };
