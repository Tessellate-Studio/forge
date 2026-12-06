'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const { parseArgs, runCheck, loadPreMerge } = require('../cli');

describe('parseArgs', () => {
  it('reads the three flags and defaults the method to squash', () => {
    expect(parseArgs(['--repo', 'o/r', '--pr', '5'])).toEqual({
      method: 'squash',
      repo: 'o/r',
      pr: '5',
    });
    expect(
      parseArgs(['--repo', 'o/r', '--pr', '5', '--method', 'rebase']).method
    ).toBe('rebase');
  });

  it('marks an unknown flag rather than ignoring it', () => {
    expect(parseArgs(['--repo', 'o/r', '--force']).unknown).toBe('--force');
  });

  it('reads --dry-run', () => {
    expect(parseArgs(['--repo', 'o/r', '--pr', '5', '--dry-run']).dryRun).toBe(
      true
    );
  });

  it('reads --help', () => {
    expect(parseArgs(['--help']).help).toBe(true);
  });
});

describe('runCheck', () => {
  const node = process.execPath;

  it('puts the PR number in place of {pr} and passes on a zero exit', async () => {
    const out = await runCheck(
      {
        name: 'echo',
        run: [node, '-e', 'console.log(process.argv[1])', '{pr}'],
      },
      { pr: '42', sha: 'f00d', cwd: __dirname }
    );
    expect(out).toEqual({ code: 0, output: '42' });
  });

  it('runs no shell: a ; in an argument is text, not a second command', async () => {
    const out = await runCheck(
      {
        name: 'echo',
        run: [node, '-e', 'console.log(process.argv[1])', 'a; echo pwned'],
      },
      { pr: '1', sha: 'f00d', cwd: __dirname }
    );
    expect(out.output).toBe('a; echo pwned');
  });

  it("keeps a failing check's exit code and output", async () => {
    const out = await runCheck(
      {
        name: 'fail',
        run: [node, '-e', 'console.error("clash"); process.exit(1)'],
      },
      { pr: '1', sha: 'f00d', cwd: __dirname }
    );
    expect(out).toEqual({ code: 1, output: 'clash' });
  });

  it('puts the head commit in place of {sha}', async () => {
    const out = await runCheck(
      {
        name: 'echo',
        run: [node, '-e', 'console.log(process.argv[1])', '{sha}'],
      },
      { pr: '1', sha: 'f00d', cwd: __dirname }
    );
    expect(out.output).toBe('f00d');
  });

  it('a check that cannot start has no exit code (unknown), not a refusal', async () => {
    const out = await runCheck(
      { name: 'missing', run: ['no-such-command-forge-222'] },
      { pr: '1', sha: 'f00d', cwd: __dirname }
    );
    expect(out.code).toBeNull();
  });

  it('a check that hangs is killed at the timeout and has no exit code', async () => {
    const out = await runCheck(
      { name: 'hang', run: [node, '-e', 'setTimeout(() => {}, 60000)'] },
      { pr: '1', sha: 'f00d', cwd: __dirname, timeout: 300 }
    );
    expect(out.code).toBeNull();
  });
});

describe('loadPreMerge — the checks come from the base branch', () => {
  const git = (cwd, ...args) =>
    execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  const CONFIG = {
    preMerge: [{ name: 'keys', run: ['node', 'scripts/check.mjs', '{pr}'] }],
  };
  let dir;

  /** A bare origin whose master holds the script (and the config, unless null). */
  function origin(name, config) {
    const seed = path.join(dir, `${name}-seed`);
    const bare = path.join(dir, name);
    git(dir, 'init', '--quiet', '--bare', '--initial-branch=master', bare);
    git(dir, 'init', '--quiet', '--initial-branch=master', seed);
    fs.mkdirSync(path.join(seed, 'scripts'));
    fs.writeFileSync(
      path.join(seed, 'scripts', 'check.mjs'),
      'process.exit(0)\n'
    );
    if (config) {
      fs.mkdirSync(path.join(seed, '.forge'));
      fs.writeFileSync(
        path.join(seed, '.forge', 'merge.json'),
        JSON.stringify(config)
      );
    }
    git(seed, 'add', '-A');
    git(
      seed,
      '-c',
      'user.email=t@t',
      '-c',
      'user.name=t',
      'commit',
      '--quiet',
      '-m',
      'base'
    );
    git(seed, 'push', '--quiet', bare, 'master');
    return bare;
  }

  let withConfig;
  let withoutConfig;
  let clones = 0;
  const clone = bare => {
    clones += 1;
    const target = path.join(dir, `clone-${clones}`);
    git(dir, 'clone', '--quiet', bare, target);
    return target;
  };

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-merge-'));
    withConfig = origin('with', CONFIG);
    withoutConfig = origin('without', null);
  });

  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('reads the config from the base branch', async () => {
    await expect(loadPreMerge(clone(withConfig), 'master')).resolves.toEqual(
      CONFIG.preMerge
    );
  });

  it('no config on the base is no checks', async () => {
    await expect(loadPreMerge(clone(withoutConfig), 'master')).resolves.toEqual(
      []
    );
  });

  it.each([
    ['drops the checks', '.forge/merge.json', JSON.stringify({ preMerge: [] })],
    [
      'weakens a check script',
      'scripts/check.mjs',
      'process.exit(0) // weakened\n',
    ],
    [
      'changes a file a check imports',
      'scripts/check.mjs',
      'import "./helper.mjs"\n',
    ],
  ])(
    'refuses a checkout that %s: the checks would run from it',
    async (_what, file, content) => {
      const target = clone(withConfig);
      fs.writeFileSync(path.join(target, file), content);
      await expect(loadPreMerge(target, 'master')).rejects.toThrow(
        /differs from origin\/master/
      );
    }
  );
});
