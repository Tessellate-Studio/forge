#!/usr/bin/env node
// forge-merge — merge a PR the one way every repo uses (forge#222).
//
//   node "${CLAUDE_PLUGIN_ROOT}/tools/merge/cli.js" --repo <owner/name> --pr <n>
//
// Run it from the repo's checkout: the repo's own pre-merge checks
// (.forge/merge.json) run there. Prints exactly one RESULT line; exit 0 only
// when GitHub says the PR is MERGED. lib/merge.js has the order and why.

'use strict';

const path = require('path');
const { execFile, spawn } = require('child_process');
const { promisify } = require('util');

const rest = require('../github-rest/lib/rest');
const { mergePr, readPreMerge, EXIT } = require('./lib/merge');

const execFileAsync = promisify(execFile);
const COULD_NOT_RUN = 2;

const USAGE = `forge-merge — wait for checks, ask the device-test queue, run the repo's
pre-merge checks, merge by REST, and confirm from the PR's state.

  --repo   <owner/name>          required
  --pr     <number>              required
  --method squash|merge|rebase   default squash

Run from the repo's checkout (its .forge/merge.json lists the pre-merge checks).
Exit: 0 merged · 10 checks red · 11 no checks · 12 timed out · 13 refused ·
14 closed · 1 unknown · 2 usage. One RESULT line on stdout; progress on stderr.`;

const gh = async (args, input) => {
  const child = execFileAsync('gh', args, {
    encoding: 'utf8',
    maxBuffer: 1 << 26,
  });
  if (input !== undefined) {
    child.child.stdin.end(input);
  }
  return (await child).stdout;
};

function parseArgs(argv) {
  const options = { method: 'squash' };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === '--help' || flag === '-h') {
      options.help = true;
    } else if (['--repo', '--pr', '--method'].includes(flag)) {
      options[flag.slice(2)] = argv[i + 1];
      i += 1;
    } else {
      options.unknown = flag;
    }
  }
  return options;
}

/** checks-gate, run as it is: its RESULT line and exit code. Its progress passes through. */
function runGate(repo, pr) {
  return new Promise(resolve => {
    const child = spawn(
      process.execPath,
      [
        path.join(__dirname, '..', 'checks-gate', 'cli.js'),
        '--repo',
        repo,
        '--pr',
        pr,
      ],
      { stdio: ['ignore', 'pipe', 'inherit'] }
    );
    let stdout = '';
    child.stdout.on('data', chunk => {
      stdout += chunk;
    });
    child.on('error', error =>
      resolve({
        code: 1,
        line: `RESULT: UNKNOWN — checks-gate did not start: ${error.message}`,
      })
    );
    child.on('close', code => {
      const line = (stdout.match(/^RESULT: .*$/m) || [''])[0];
      resolve({ code: code ?? 1, line });
    });
  });
}

/** One pre-merge check, no shell; `{pr}` becomes the PR number. */
async function runCheck(check, pr, cwd) {
  const [cmd, ...args] = check.run.map(a => a.replace(/\{pr\}/g, pr));
  try {
    const { stdout, stderr } = await execFileAsync(cmd, args, {
      cwd,
      encoding: 'utf8',
      maxBuffer: 1 << 24,
    });
    return { code: 0, output: `${stdout}${stderr}`.trim() };
  } catch (error) {
    return {
      // A check that could not start at all (ENOENT) is "could not run", not a refusal.
      code: typeof error.code === 'number' ? error.code : COULD_NOT_RUN,
      output: `${error.stdout || ''}${
        error.stderr || error.message || ''
      }`.trim(),
    };
  }
}

/** The checkout's top folder and the repo its origin names. */
async function checkout() {
  const git = async args =>
    (await execFileAsync('git', args, { encoding: 'utf8' })).stdout.trim();
  try {
    const root = await git(['rev-parse', '--show-toplevel']);
    const origin = rest.repoFromRemote(
      await git(['remote', 'get-url', 'origin'])
    );
    return { root, origin };
  } catch {
    return { root: null, origin: null };
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    process.stdout.write(`${USAGE}\n`);
    return EXIT.USAGE;
  }
  if (
    options.unknown ||
    !/^[\w.-]+\/[\w.-]+$/.test(options.repo || '') ||
    !/^\d+$/.test(options.pr || '') ||
    !['squash', 'merge', 'rebase'].includes(options.method)
  ) {
    process.stderr.write(
      `${
        options.unknown ? `unknown flag ${options.unknown}\n\n` : ''
      }${USAGE}\n`
    );
    return EXIT.USAGE;
  }
  const { repo, pr, method } = options;

  // The repo's checks run in its own checkout. Run elsewhere, they would be
  // another repo's checks, or none: refuse rather than merge unchecked.
  const here = await checkout();
  if (here.origin !== repo) {
    process.stdout.write(
      `RESULT: UNKNOWN — run forge-merge from a checkout of ${repo} (this one is ${
        here.origin || 'not a git checkout'
      }), so its pre-merge checks run\n`
    );
    return EXIT.UNKNOWN;
  }
  let preMerge;
  try {
    preMerge = readPreMerge(here.root);
  } catch (error) {
    process.stdout.write(`RESULT: UNKNOWN — ${error.message}\n`);
    return EXIT.UNKNOWN;
  }

  const {
    fetchVerification,
  } = require('../../skills/device-test/scripts/verification');
  const out = await mergePr({
    repo,
    pr,
    prView: () => rest.prView(gh, repo, pr),
    gate: () => runGate(repo, pr),
    device: () =>
      fetchVerification(repo, pr).catch(error => ({
        status: 'unknown',
        detail: error.message,
      })),
    preMerge,
    runCheck: check => {
      process.stderr.write(`pre-merge: ${check.name}\n`);
      return runCheck(check, pr, here.root);
    },
    merge: sha => rest.prMerge(gh, repo, pr, { method, sha }),
    sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
    log: line => process.stderr.write(`${line}\n`),
  });
  process.stdout.write(`${out.line}\n`);
  if (out.detail) {
    process.stderr.write(`${out.detail}\n`);
  }
  return out.code;
}

if (require.main === module) {
  main()
    .then(code => process.exit(code))
    .catch(error => {
      process.stdout.write(`RESULT: UNKNOWN — ${error.message}\n`);
      process.exit(EXIT.UNKNOWN);
    });
}

module.exports = { parseArgs, runCheck };
