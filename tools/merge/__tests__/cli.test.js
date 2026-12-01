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

  /** An origin whose master has the config and script, and a clone of it. */
  function cloneWithBase({ config = CONFIG } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-merge-'));
    const origin = path.join(dir, 'origin');
    const seed = path.join(dir, 'seed');
    const clone = path.join(dir, 'clone');
    git(dir, 'init', '--quiet', '--bare', '--initial-branch=master', origin);
    git(dir, 'init', '--quiet', '--initial-branch=master', seed);
    git(seed, 'config', 'user.email', 't@t');
    git(seed, 'config', 'user.name', 't');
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
    git(seed, 'commit', '--quiet', '-m', 'base');
    git(seed, 'push', '--quiet', origin, 'master');
    git(dir, 'clone', '--quiet', origin, clone);
    return clone;
  }

  it('reads the config from the base branch', async () => {
    await expect(loadPreMerge(cloneWithBase(), 'master')).resolves.toEqual(
      CONFIG.preMerge
    );
  });

  it('no config on the base is no checks', async () => {
    await expect(
      loadPreMerge(cloneWithBase({ config: null }), 'master')
    ).resolves.toEqual([]);
  });

  it('ignores a PR branch that drops the checks: the base still has them', async () => {
    const clone = cloneWithBase();
    fs.writeFileSync(
      path.join(clone, '.forge', 'merge.json'),
      JSON.stringify({ preMerge: [] })
    );
    await expect(loadPreMerge(clone, 'master')).resolves.toEqual(
      CONFIG.preMerge
    );
  });

  it('refuses when the local copy of a check script differs from the base', async () => {
    const clone = cloneWithBase();
    fs.writeFileSync(
      path.join(clone, 'scripts', 'check.mjs'),
      'process.exit(0) // weakened\n'
    );
    await expect(loadPreMerge(clone, 'master')).rejects.toThrow(
      /scripts\/check\.mjs differs from origin\/master/
    );
  });
});
