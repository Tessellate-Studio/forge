// The in-process REST runner (forge#255). A device-claim read used to spawn
// one `gh` per queue repo plus one per claimed test, and on Windows each
// spawn costs about as much as the request itself: 4.6 s for six claimed
// tests on 2026-12-16, against 1.5 s for the same reads in one process.
//
// Every test is offline: fetch and the token are injected.

const { httpExec, UNANSWERED } = require('../lib/http');

const res = (body, { status = 200, link } = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: h => (h.toLowerCase() === 'link' ? link || null : null) },
  text: async () => JSON.stringify(body),
});

const API = 'https://api.github.com';
const tok = async () => 'tok';

describe('httpExec — gh api, answered in process', () => {
  it('a GET returns gh-shaped stdout and sends the token only to the API', async () => {
    const fetchImpl = jest.fn(async () => res([{ number: 1 }]));
    const exec = httpExec({ fetchImpl, getToken: tok });
    const { stdout } = await exec('gh', ['api', 'repos/o/r/issues?x=1']);
    expect(JSON.parse(stdout)).toEqual([{ number: 1 }]);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe(`${API}/repos/o/r/issues?x=1`);
    expect(init.headers.authorization).toBe('Bearer tok');
  });

  it('--paginate follows Link: next and joins the pages into one array', async () => {
    const pages = {
      [`${API}/repos/o/r/issues`]: res([1, 2], {
        link: `<${API}/repos/o/r/issues?page=2>; rel="next", <${API}/repos/o/r/issues?page=3>; rel="last"`,
      }),
      [`${API}/repos/o/r/issues?page=2`]: res([3], {
        link: `<${API}/repos/o/r/issues?page=3>; rel="next"`,
      }),
      [`${API}/repos/o/r/issues?page=3`]: res([4]),
    };
    const exec = httpExec({
      fetchImpl: async url => pages[url],
      getToken: tok,
    });
    const { stdout } = await exec('gh', [
      'api',
      'repos/o/r/issues',
      '--paginate',
    ]);
    expect(JSON.parse(stdout)).toEqual([1, 2, 3, 4]);
  });

  it('without --paginate, reads one page only', async () => {
    const fetchImpl = jest.fn(async () =>
      res([1], { link: `<${API}/x?page=2>; rel="next"` })
    );
    const exec = httpExec({ fetchImpl, getToken: tok });
    await exec('gh', ['api', 'repos/o/r/issues']);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('never follows a next link off the API host (the token rides along)', async () => {
    const exec = httpExec({
      fetchImpl: async () =>
        res([1], { link: '<https://evil.example/x>; rel="next"' }),
      getToken: tok,
    });
    await expect(
      exec('gh', ['api', 'repos/o/r/issues', '--paginate'])
    ).rejects.toThrow(/off the API host/);
  });

  it('an HTTP error throws, worded so a 5xx reads as transient', async () => {
    const exec = httpExec({
      fetchImpl: async () => res({ message: 'Server Error' }, { status: 502 }),
      getToken: tok,
    });
    await expect(exec('gh', ['api', 'repos/o/r/issues'])).rejects.toThrow(
      /HTTP 502/
    );
  });

  it('a timeout reads as a killed child, as gh()’s timeout path expects', async () => {
    const exec = httpExec({
      fetchImpl: (url, { signal }) =>
        new Promise((_, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason))
        ),
      getToken: tok,
    });
    await expect(
      exec('gh', ['api', 'repos/o/r/issues'], { timeout: 20 })
    ).rejects.toMatchObject({ killed: true });
  });

  it('a dropped connection keeps its cause code, so it reads as transient', async () => {
    const exec = httpExec({
      fetchImpl: async () => {
        throw Object.assign(new TypeError('fetch failed'), {
          cause: { code: 'ECONNRESET' },
        });
      },
      getToken: tok,
    });
    await expect(exec('gh', ['api', 'repos/o/r/issues'])).rejects.toThrow(
      /ECONNRESET/
    );
  });

  it('leaves to gh what it cannot answer: writes, --jq, GraphQL, porcelain', async () => {
    const fetchImpl = jest.fn();
    const exec = httpExec({ fetchImpl, getToken: tok });
    for (const args of [
      ['api', 'repos/o/r/issues', '-f', 'a=b'],
      ['api', 'repos/o/r/issues', '--method', 'POST'],
      ['api', 'repos/o/r/issues', '--jq', '.[]'],
      ['api', 'graphql'],
      ['issue', 'list'],
    ]) {
      await expect(exec('gh', args)).rejects.toMatchObject({
        code: UNANSWERED,
      });
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('a connection dropped mid-body fails with its cause code, as transient', async () => {
    const exec = httpExec({
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        headers: { get: () => null },
        text: async () => {
          throw Object.assign(new TypeError('terminated'), {
            cause: { code: 'UND_ERR_SOCKET' },
          });
        },
      }),
      getToken: tok,
    });
    const error = await exec('gh', ['api', 'repos/o/r/issues']).catch(e => e);
    expect(error.message).toMatch(/UND_ERR_SOCKET.*repos\/o\/r\/issues/);
    const { isTransient } = require('../../work-claim/lib/claim');
    expect(isTransient(error)).toBe(true);
  });

  it('asks gh for github.com’s token, the only host it is sent to', async () => {
    const { ghToken } = require('../lib/http');
    const run = jest.fn((file, args, opts, cb) => cb(null, 'tok\n'));
    expect(await ghToken({ env: {}, run })).toBe('tok');
    expect(run.mock.calls[0][1]).toEqual([
      'auth',
      'token',
      '--hostname',
      'github.com',
    ]);
  });

  it('behind a proxy, or for another host, there is no token: gh answers', async () => {
    const { ghToken } = require('../lib/http');
    const run = jest.fn();
    expect(
      await ghToken({ env: { GH_TOKEN: 'x', HTTPS_PROXY: 'http://p' }, run })
    ).toBeNull();
    expect(
      await ghToken({ env: { GH_TOKEN: 'x', GH_HOST: 'ghe.example' }, run })
    ).toBeNull();
    expect(run).not.toHaveBeenCalled();
  });

  it('no token: leaves the call to gh', async () => {
    const exec = httpExec({ fetchImpl: jest.fn(), getToken: async () => null });
    await expect(exec('gh', ['api', 'repos/o/r/issues'])).rejects.toMatchObject(
      { code: UNANSWERED }
    );
  });
});
