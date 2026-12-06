#!/usr/bin/env node

// forge-gh — short GitHub commands for forge's skills, REST only.
// `forge-gh help` lists them. See lib/forge-gh.js and
// memory/decisions/pitch-001-forge-gh-cli.md.

'use strict';

const { execFileSync } = require('child_process');
const rest = require('../github-rest/lib/rest');
const { forgeGh } = require('./lib/forge-gh');

function run(args, input) {
  return execFileSync('gh', args, {
    encoding: 'utf8',
    input,
    maxBuffer: 1 << 28,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

function originRepo() {
  try {
    return rest.repoFromRemote(
      execFileSync('git', ['remote', 'get-url', 'origin'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      })
    );
  } catch {
    return null;
  }
}

if (require.main === module) {
  forgeGh(process.argv.slice(2), {
    run,
    originRepo,
    out: s => process.stdout.write(`${s}\n`),
    err: s => process.stderr.write(`${s}\n`),
  }).then(code => {
    process.exitCode = code;
  });
}

module.exports = { run, originRepo };
