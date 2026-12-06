// safe-merge's three GitHub calls, by REST (forge#218): `gh pr checks`,
// `gh pr view --json files` and `gh pr merge` go through GraphQL, which a
// cloud session refuses, so safe-merge could not merge anything there.

const { readCi, readFiles } = require('../lib/github');

const ok = stdout => ({ ok: true, code: 0, stdout, stderr: '' });
const failed = stderr => ({ ok: false, code: 1, stdout: '', stderr });

describe('readCi', () => {
  it('gives the `{name, bucket}` rows summariseChecks reads', async () => {
    const gh = jest.fn(async args => {
      expect(args[0]).toBe('api');
      return args.some(a => /check-runs/.test(a))
        ? ok(
            JSON.stringify({
              id: 1,
              name: 'test',
              status: 'completed',
              conclusion: 'failure',
            })
          )
        : ok('{"statuses":[]}');
    });
    await expect(readCi(gh, 'o/r', 'c'.repeat(40))).resolves.toEqual({
      ok: true,
      checks: [{ name: 'test', bucket: 'fail' }],
    });
  });

  it('with a sha, reads the checks of that commit: the one safe-merge will merge (forge#227)', async () => {
    const sha = 'b'.repeat(40);
    const gh = jest.fn(async args =>
      args.some(a => /check-runs/.test(a)) ? ok('') : ok('{"statuses":[]}')
    );
    await readCi(gh, 'o/r', sha);
    const paths = gh.mock.calls.map(([args]) =>
      args.find(a => a.startsWith('repos/'))
    );
    expect(paths.every(p => p.startsWith(`repos/o/r/commits/${sha}/`))).toBe(
      true
    );
  });

  it('with no commit, reads nothing: never the lagging pull ref', async () => {
    const gh = jest.fn();
    await expect(readCi(gh, 'o/r', undefined)).resolves.toMatchObject({
      ok: false,
    });
    expect(gh).not.toHaveBeenCalled();
  });

  it("a failed read says so, with gh's error", async () => {
    await expect(
      readCi(async () => failed('HTTP 502'), 'o/r', 'c'.repeat(40))
    ).resolves.toEqual({ ok: false, detail: 'HTTP 502' });
  });
});

describe('readFiles', () => {
  it('gives `{path, additions, deletions}` for every changed file', async () => {
    const gh = async () =>
      ok(JSON.stringify({ path: 'src/a.js', additions: 4, deletions: 1 }));
    await expect(readFiles(gh, 'o/r', 3)).resolves.toEqual([
      { path: 'src/a.js', additions: 4, deletions: 1 },
    ]);
  });

  it('null when the read fails (the caller refuses on null)', async () => {
    await expect(
      readFiles(async () => failed('HTTP 404'), 'o/r', 3)
    ).resolves.toBeNull();
  });
});
