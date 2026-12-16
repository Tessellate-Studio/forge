// forge#254: the guard's claim read takes 3-6 s with an empty board and much
// longer during a drain, and a 5 s cache expired between almost every step,
// so a drain waited 14-38 s per tap and missed every timed control (alate's
// 5 s Undo, alate#2462). An allow this session earned is now trusted for a
// lease and refreshed in the background; `wip release` ends it at once, and a
// failed refresh ends it too.

const os = require('os');
const path = require('path');
const fs = require('fs');
const {
  FRESH_MS,
  LEASE_MS,
  REFRESH_GAP_MS,
  cachePlan,
  mayWrite,
  cacheFile,
  markerFile,
  readJson,
  dropCache,
} = require('../../tools/work-claim/lib/adb-guard-cache');

const read = { claims: [], errors: [] };
const at = 1_000_000;
const none = { use: null, refresh: false };

describe('when a cached claim read may answer', () => {
  it('a fresh read answers with no refresh', () => {
    expect(cachePlan({ at, read }, null, at + FRESH_MS - 1)).toEqual({
      use: read,
      refresh: false,
    });
  });

  it('an older read inside the lease answers at once and asks for a background refresh', () => {
    expect(cachePlan({ at, read }, null, at + FRESH_MS)).toEqual({
      use: read,
      refresh: true,
    });
    expect(cachePlan({ at, read }, null, at + LEASE_MS - 1)).toEqual({
      use: read,
      refresh: true,
    });
  });

  it('does not start a second refresh while one is in flight', () => {
    const now = at + 20_000;
    expect(cachePlan({ at, read }, { refreshingAt: at + 10_000 }, now)).toEqual(
      { use: read, refresh: false }
    );
  });

  it('a refresh that landed ends the throttle at once (forge#254 review)', () => {
    // The landed read is stamped at or after the refresh began.
    const landed = at + 10_000;
    expect(
      cachePlan(
        { at: landed, read },
        { refreshingAt: landed },
        landed + FRESH_MS
      )
    ).toEqual({ use: read, refresh: true });
  });

  it('a refresh that never lands counts as failed (fail closed)', () => {
    const started = at + 10_000;
    expect(
      cachePlan(
        { at, read },
        { refreshingAt: started },
        started + REFRESH_GAP_MS - 1
      ).use
    ).toBe(read);
    expect(
      cachePlan(
        { at, read },
        { refreshingAt: started },
        started + REFRESH_GAP_MS
      )
    ).toEqual(none);
  });

  it('a failed refresh after the read ends the lease (fail closed)', () => {
    expect(cachePlan({ at, read }, { failedAt: at + 1 }, at + 60_000)).toEqual(
      none
    );
    expect(cachePlan({ at, read }, { failedAt: at }, at + 1)).toEqual(none);

    // A failure older than the read is history: a later read succeeded.
    expect(cachePlan({ at, read }, { failedAt: at - 1 }, at + 1).use).toBe(
      read
    );
  });

  it('a release tombstone, past the lease, from the future, or unreadable answers nothing', () => {
    expect(cachePlan({ releasedAt: at }, null, at + 1)).toEqual(none);
    expect(cachePlan({ at, read }, null, at + LEASE_MS)).toEqual(none);
    expect(cachePlan({ at, read }, null, at - 1)).toEqual(none);
    expect(cachePlan(null, null, at)).toEqual(none);
    expect(cachePlan({ at: 'x', read }, null, at)).toEqual(none);
    expect(cachePlan({ at }, null, at)).toEqual(none);
  });

  it('a read never lands over a release that came after it started', () => {
    expect(mayWrite({ releasedAt: at }, at - 1)).toBe(false);
    expect(mayWrite({ releasedAt: at }, at)).toBe(false);
    expect(mayWrite({ releasedAt: at }, at + 1)).toBe(true);
    expect(mayWrite({ at, read }, at + 1)).toBe(true);
    expect(mayWrite(null, at)).toBe(true);
  });
});

describe('the cache files', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-'));

  it('are per session, with nothing from the id but word characters', () => {
    const file = cacheFile('ab-12/../x', home);
    expect(file).toBe(
      path.join(home, '.claude', 'forge-adb-guard-ab-12x.json')
    );
    expect(markerFile(file)).toBe(
      path.join(home, '.claude', 'forge-adb-guard-ab-12x.refresh.json')
    );
  });

  it('wip release leaves a tombstone and clears the marker', () => {
    const file = cacheFile('s1', home);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ at, read }));
    fs.writeFileSync(markerFile(file), JSON.stringify({ refreshingAt: at }));
    dropCache(['s1', undefined], home, at + 5);
    expect(readJson(file)).toEqual({ releasedAt: at + 5 });
    expect(fs.existsSync(markerFile(file))).toBe(false);
    expect(cachePlan(readJson(file), null, at + 6)).toEqual(none);
    expect(() => dropCache(['gone'], home)).not.toThrow();
  });
});
