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
const { mergePr, parsePreMerge, EXIT } = require('./lib/merge');

const execFileAsync = promisify(execFile);
// No call may hang the merge with no RESULT line: a gh read gets 2 minutes,
// a repo's pre-merge check 10.
const GH_TIMEOUT_MS = 2 * 60 * 1000;
const CHECK_TIMEOUT_MS = 10 * 60 * 1000;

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
    timeout: GH_TIMEOUT_MS,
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
function runGate(repo, pr, sha) {
  return new Promise(resolve => {
    const child = spawn(
      process.execPath,
      [
        path.join(__dirname, '..', 'checks-gate', 'cli.js'),
        '--repo',
        repo,
        '--pr',
        pr,
        '--sha',
        sha,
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

/**
 * One pre-merge check, no shell: `{pr}` becomes the PR number, `{sha}` the
 * head commit being merged. `code` is null when it did not start (ENOENT) or
 * did not finish (killed at the timeout).
 */
async function runCheck(check, { pr, sha, cwd, timeout = CHECK_TIMEOUT_MS }) {
  const [cmd, ...args] = check.run.map(arg =>
    arg.replace(/\{pr\}/g, pr).replace(/\{sha\}/g, sha)
  );
  try {
    const { stdout, stderr } = await execFileAsync(cmd, args, {
      cwd,
      timeout,
      encoding: 'utf8',
      maxBuffer: 1 << 24,
    });
    return { code: 0, output: `${stdout}${stderr}`.trim() };
  } catch (error) {
    return {
      code: typeof error.code === 'number' ? error.code : null,
      output: `${error.stdout || ''}${
        error.stderr || error.message || ''
      }`.trim(),
    };
  }
}

const git = async (args, cwd) =>
  (
    await execFileAsync('git', args, {
      cwd,
      timeout: GH_TIMEOUT_MS,
      encoding: 'utf8',
    })
  ).stdout;
const gitOk = (args, cwd) =>
  git(args, cwd).then(
    () => true,
    () => false
  );

/**
 * The pre-merge checks as the BASE branch declares them, so the PR being
 * merged cannot drop or weaken its own checks. The config is read from the
 * base; every file a check names must match the base's copy in this checkout,
 * since that copy is what runs.
 */
async function loadPreMerge(root, base) {
  await git(['fetch', '--quiet', 'origin', base], root);
  const baseSha = (await git(['rev-parse', 'FETCH_HEAD'], root)).trim();
  const configRef = `${baseSha}:.forge/merge.json`;
  const text = (await gitOk(['cat-file', '-e', configRef], root))
    ? await git(['show', configRef], root)
    : null;
  const checks = parsePreMerge(text);
  const args = [...new Set(checks.flatMap(check => check.run))];
  const files = [];
  for (const arg of args) {
    if (
      !arg.startsWith('-') &&
      (await gitOk(['cat-file', '-e', `${baseSha}:${arg}`], root))
    ) {
      files.push(arg);
    }
  }
  if (
    files.length &&
    !(await gitOk(['diff', '--quiet', baseSha, '--', ...files], root))
  ) {
    throw new Error(
      `this checkout's copy of ${files.join(
        ', '
      )} differs from origin/${base}; run forge-merge from an up-to-date ${base} checkout`
    );
  }
  return checks;
}

/** The checkout's top folder and the repo its origin names. */
async function checkout() {
  try {
    const root = (await git(['rev-parse', '--show-toplevel'])).trim();
    const origin = rest.repoFromRemote(
      (await git(['remote', 'get-url', 'origin'])).trim()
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
  if ((here.origin || '').toLowerCase() !== repo.toLowerCase()) {
    process.stdout.write(
      `RESULT: UNKNOWN — run forge-merge from a checkout of ${repo} (this one is ${
        here.origin || 'not a git checkout'
      }), so its pre-merge checks run\n`
    );
    return EXIT.UNKNOWN;
  }
  const {
    fetchVerification,
  } = require('../../skills/device-test/scripts/verification');
  const out = await mergePr({
    repo,
    pr,
    prView: () => rest.prView(gh, repo, pr),
    gate: sha => runGate(repo, pr, sha),
    device: () =>
      fetchVerification(repo, pr).catch(error => ({
        status: 'unknown',
        detail: error.message,
      })),
    loadPreMerge: start => loadPreMerge(here.root, start.baseRefName),
    runCheck: (check, start) => {
      process.stderr.write(`pre-merge: ${check.name}\n`);
      return runCheck(check, { pr, sha: start.headRefOid, cwd: here.root });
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

module.exports = { parseArgs, runCheck, loadPreMerge };
