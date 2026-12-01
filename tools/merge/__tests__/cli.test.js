'use strict';

const { parseArgs, runCheck } = require('../cli');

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
      '42',
      __dirname
    );
    expect(out).toEqual({ code: 0, output: '42' });
  });

  it('runs no shell: a ; in an argument is text, not a second command', async () => {
    const out = await runCheck(
      {
        name: 'echo',
        run: [node, '-e', 'console.log(process.argv[1])', 'a; echo pwned'],
      },
      '1',
      __dirname
    );
    expect(out.output).toBe('a; echo pwned');
  });

  it("keeps a failing check's exit code and output", async () => {
    const out = await runCheck(
      {
        name: 'fail',
        run: [node, '-e', 'console.error("clash"); process.exit(1)'],
      },
      '1',
      __dirname
    );
    expect(out).toEqual({ code: 1, output: 'clash' });
  });

  it('reads a check that cannot start as "could not run" (2), not a refusal (1)', async () => {
    const out = await runCheck(
      { name: 'missing', run: ['no-such-command-forge-222'] },
      '1',
      __dirname
    );
    expect(out.code).toBe(2);
  });
});
