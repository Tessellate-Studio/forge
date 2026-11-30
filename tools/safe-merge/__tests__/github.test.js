// safe-merge's three GitHub calls, by REST (forge#218): `gh pr checks`,
// `gh pr view --json files` and `gh pr merge` go through GraphQL, which a
// cloud session refuses, so safe-merge could not merge anything there.

const { readCi, readFiles, mergePr } = require('../lib/github');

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
    await expect(readCi(gh, 'o/r', 3)).resolves.toEqual({
      ok: true,
      checks: [{ name: 'test', bucket: 'fail' }],
    });
  });

  it("a failed read says so, with gh's error", async () => {
    await expect(
      readCi(async () => failed('HTTP 502'), 'o/r', 3)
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

describe('mergePr', () => {
  it('squash-merges through the REST endpoint', async () => {
    const gh = jest.fn(async () => ok('{"merged":true,"sha":"abc"}'));
    await expect(mergePr(gh, 'o/r', 3)).resolves.toEqual({
      ok: true,
      detail: '',
    });
    expect(gh.mock.calls[0][0]).toEqual([
      'api',
      '-X',
      'PUT',
      'repos/o/r/pulls/3/merge',
      '-f',
      'merge_method=squash',
    ]);
  });

  it('a refused merge says why', async () => {
    const gh = async () =>
      failed('HTTP 405: Required status check "test" is failing');
    await expect(mergePr(gh, 'o/r', 3)).resolves.toEqual({
      ok: false,
      detail: 'HTTP 405: Required status check "test" is failing',
    });
  });
});
