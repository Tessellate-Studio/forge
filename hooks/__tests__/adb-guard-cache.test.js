// forge#254: the guard's claim read takes 3-6 s with an empty board and much
// longer during a drain, and a 5 s cache expired between almost every step,
// so a drain waited 14-38 s per tap and missed every timed control (alate's
// 5 s Undo, alate#2462). An allow this session earned is now trusted for a
// lease and refreshed in the background; `wip release` ends it at once.

const os = require('os');
const path = require('path');
const fs = require('fs');
const {
  FRESH_MS,
  LEASE_MS,
  REFRESH_GAP_MS,
  cachePlan,
  cacheFile,
  dropCache,
} = require('../lib/adb-guard-cache');

const read = { claims: [], errors: [] };
const at = 1_000_000;

describe('when a cached claim read may answer', () => {
  it('a fresh read answers with no refresh', () => {
    expect(cachePlan({ at, read }, at + FRESH_MS - 1)).toEqual({
      use: read,
      refresh: false,
    });
  });

  it('an older read inside the lease answers at once and asks for a background refresh', () => {
    expect(cachePlan({ at, read }, at + FRESH_MS)).toEqual({
      use: read,
      refresh: true,
    });
    expect(cachePlan({ at, read }, at + LEASE_MS - 1)).toEqual({
      use: read,
      refresh: true,
    });
  });

  it('does not start a second refresh while one is running', () => {
    const now = at + 60_000;
    expect(
      cachePlan({ at, read, refreshingAt: now - REFRESH_GAP_MS + 1 }, now)
    ).toEqual({ use: read, refresh: false });
    expect(
      cachePlan({ at, read, refreshingAt: now - REFRESH_GAP_MS }, now)
    ).toEqual({ use: read, refresh: true });
  });

  it('past the lease, from the future, or unreadable, nothing answers', () => {
    const none = { use: null, refresh: false };
    expect(cachePlan({ at, read }, at + LEASE_MS)).toEqual(none);
    expect(cachePlan({ at, read }, at - 1)).toEqual(none);
    expect(cachePlan(null, at)).toEqual(none);
    expect(cachePlan({ at: 'x', read }, at)).toEqual(none);
    expect(cachePlan({ at }, at)).toEqual(none);
  });

  it('the lease stays short enough that a refresh lands well inside it', () => {
    expect(LEASE_MS).toBeLessThanOrEqual(10 * 60_000);
    expect(REFRESH_GAP_MS).toBeLessThan(LEASE_MS);
  });
});

describe('the cache file', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-'));

  it('is one file per session, with nothing from the id but word characters', () => {
    expect(cacheFile('ab-12/../x', home)).toBe(
      path.join(home, '.claude', 'forge-adb-guard-ab-12x.json')
    );
  });

  it('wip release drops it, so a released phone is refused on the next call', () => {
    const file = cacheFile('s1', home);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{}');
    dropCache(['s1', undefined], home);
    expect(fs.existsSync(file)).toBe(false);
    expect(() => dropCache(['gone'], home)).not.toThrow();
  });
});
