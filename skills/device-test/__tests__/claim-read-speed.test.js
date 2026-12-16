// forge#255: a device-claim read used to spawn one `gh` per queue repo plus
// one per claimed test. Measured 3.2-5.8 s on 2026-12-16, growing with each
// claimed test, and dtq, `wip claim --device` and the adb guard all wait on
// it. The default read now answers every call in this process: no gh spawn
// per call, so its time is the network's, not one process per claimed test.

const fx = require('./fixtures/forge-233-claims.json');

const LATENCY_MS = 150;
const COMMENT = fx.case2_drain1970_no_device_held.comment;

const reply = (body, status = 200) => ({
  ok: status < 300,
  status,
  headers: { get: () => null },
  text: async () => JSON.stringify(body),
});

/** GitHub, answering every REST GET after LATENCY_MS. */
const fakeGitHub = claimedPerRepo =>
  jest.fn(async url => {
    await new Promise(r => setTimeout(r, LATENCY_MS));
    const path = new URL(url).pathname;
    const repo = path.split('/')[3];
    return reply(
      /\/comments$/.test(path)
        ? [COMMENT]
        : Array.from({ length: claimedPerRepo[repo] || 0 }, (_, i) => ({
            number: 100 + i,
          }))
    );
  });

describe('the device-claim read (forge#255)', () => {
  const saved = { fetch: global.fetch, token: process.env.GH_TOKEN };

  beforeEach(() => {
    jest.resetModules();
    process.env.GH_TOKEN = 'test-token';
  });
  afterEach(() => {
    global.fetch = saved.fetch;
    if (saved.token === undefined) {
      delete process.env.GH_TOKEN;
    } else {
      process.env.GH_TOKEN = saved.token;
    }
  });

  it.each([
    ['an empty board', {}, 0],
    ['5 claimed tests', { alate: 3, 'mood-layer': 2 }, 5],
  ])(
    '%s: every call answered in process, in under 1 s',
    async (_, claimed, n) => {
      global.fetch = fakeGitHub(claimed);
      const queue = require('../scripts/queue-lib');

      const started = Date.now();
      const { claims, errors } = await queue.readDeviceClaims();
      const ms = Date.now() - started;

      expect(errors).toEqual([]);
      expect(claims).toHaveLength(n);

      // One list call per queue repo, then one per claimed test, all in this
      // process: a gh spawn anywhere would have gone round fetch.
      expect(global.fetch).toHaveBeenCalledTimes(queue.REPOS.length + n);
      expect(ms).toBeLessThan(1000);
    }
  );

  it('a repo GitHub refuses is an error, never an empty list (fail closed)', async () => {
    global.fetch = jest.fn(async url =>
      url.includes('/loom/') ? reply({ message: 'Not Found' }, 404) : reply([])
    );
    const queue = require('../scripts/queue-lib');
    const { errors } = await queue.readDeviceClaims();
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/^loom: .*HTTP 404/);
  });
});
