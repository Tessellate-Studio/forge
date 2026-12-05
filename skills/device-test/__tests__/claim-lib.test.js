// The device lock (ADR-004, superseding RFD-003 §3): no litmus issue. A drain
// claims each device-test issue it takes with the ordinary 🚧 work claim plus
// a `Device` field, and a phone is busy while any open test holds a live claim
// naming it.

const {
  HEARTBEAT_STALE_MINUTES,
  DEVICES,
  deviceFor,
  deviceHolder,
  losesRaceTo,
  resolveDevices,
} = require('../scripts/claim-lib');
const {
  claimBody,
  parseClaim,
} = require('../../../tools/work-claim/lib/claim');

const NOW = Date.parse('2026-09-25T12:00:00Z');
const minutesAgo = m => new Date(NOW - m * 60000).toISOString();

beforeEach(() => {
  jest.useFakeTimers().setSystemTime(NOW);
});
afterEach(() => {
  jest.useRealTimers();
});

let nextId = 7000000000;

/** A parsed 🚧 claim, as the drain would post it with `wip claim --device`. */
const claim = (over = {}) => {
  const id = over.id || nextId++;
  const parsed = parseClaim({
    id,
    html_url: `https://github.com/Tessellate-Studio/alate/issues/990#issuecomment-${id}`,
    body: claimBody({
      heldBy: over.heldBy || 'drain-a (abcd1234)',
      sessionId: 'abcd1234-0000',
      host: 'spectre',
      worktree: null,
      branch: 'master',
      device: 'device' in over ? over.device : 'pixel',
      at: minutesAgo(over.age || 5),
      lastTouch: minutesAgo(over.idle === undefined ? 1 : over.idle),
      waitingOn: over.waitingOn,
      tookOver: over.tookOver,
      held: over.held,
    }),
  });
  return { ...parsed, testId: over.testId || 'alate#990' };
};

const pixel = deviceFor('pixel');
const iphone = deviceFor('iphone');

describe('there is no litmus lock any more', () => {
  it('registers devices without a lock repo or lock issue', () => {
    DEVICES.forEach(d => {
      expect(d.repo).toBeUndefined();
      expect(d.issue).toBeUndefined();
    });
    expect(require('../scripts/claim-lib').LOCK_REPO).toBeUndefined();
  });
});

describe('naming a device', () => {
  it('finds a device by key or by adb serial, case-insensitively', () => {
    expect(deviceFor('Pixel')).toBe(pixel);
    expect(deviceFor('804KPSL1724518')).toBe(pixel);
    expect(deviceFor('iPhone')).toBe(iphone);
  });

  it('falls back to the adb handset for an unknown name', () => {
    // Guessing the iPhone would park an agent-runnable drain on a human.
    expect(deviceFor('some-new-serial')).toBe(pixel);
  });

  it('knows the iPhone waits on a human', () => {
    expect(iphone.adb).toBe(false);
    expect(iphone.waitsOnHuman).toBe(true);
  });
});

describe('the Device field rides on the ordinary work claim', () => {
  it('reads back the device it was posted with', () => {
    expect(claim().device).toBe('pixel');
  });

  it('reads back who a --force took the phone from, and omits it otherwise', () => {
    expect(claim({ tookOver: 'drain-a' }).tookOver).toBe('drain-a');
    expect(claim().tookOver).toBeNull();
  });

  it('leaves a PR claim with no device exactly as it was', () => {
    const body = claimBody({ heldBy: 'x', branch: 'feat/y' });
    expect(body).not.toContain('**Device:**');
    expect(parseClaim({ id: 1, body }).device).toBeNull();
  });
});

describe('is the phone busy?', () => {
  it('is free when no test claims it', () => {
    expect(deviceHolder([], pixel)).toBeNull();
  });

  it('is busy while any open test holds a live claim naming it', () => {
    const c = claim();
    expect(deviceHolder([c], pixel)).toBe(c);
  });

  it('ignores claims naming the other device', () => {
    expect(deviceHolder([claim({ device: 'iphone' })], pixel)).toBeNull();
  });

  it('ignores a drain claim with no device on a loom test (browser-verified)', () => {
    const loom = claim({
      device: null,
      heldBy: 'drain-1970',
      testId: 'loom#41',
    });
    expect(deviceHolder([loom], pixel)).toBeNull();
  });

  it('ignores a claim with no device by a session that is not a drain', () => {
    // A session fixing a failed test claims the issue without driving the
    // phone; that must not lock the handset.
    const fixer = claim({ device: null, heldBy: 'fix/tap-row (abcd1234)' });
    expect(deviceHolder([fixer], pixel)).toBeNull();
  });

  it('holds the adb handset for a drain claim with no Device line (forge#233)', () => {
    // drain-1970 claimed alate#2223 with no --device and drove the Pixel;
    // the board said free. A drain on a device-test issue is on the phone.
    const drain = claim({ device: null, heldBy: 'drain-1970' });
    expect(deviceHolder([drain], pixel)).toBe(drain);
    expect(deviceHolder([drain], iphone)).toBeNull();
  });

  it('ignores a released claim', () => {
    expect(deviceHolder([claim({ held: false })], pixel)).toBeNull();
  });

  it(`still holds the phone after ${HEARTBEAT_STALE_MINUTES} min of silence (forge#233)`, () => {
    // Silence is not release. A drain between touches is still on the phone,
    // and reading it as free is how a second drain got onto the Pixel. Only
    // a release, a close, a --force takeover or the work claim's own
    // seven-day abandonment lets it go.
    const quiet = claim({ idle: HEARTBEAT_STALE_MINUTES + 1 });
    expect(quiet.stale).toBe(false);
    expect(deviceHolder([quiet], pixel)).toBe(quiet);
  });

  it('lets the phone go once the work claim itself is abandoned (seven days)', () => {
    const gone = claim({ age: 8 * 24 * 60, idle: 8 * 24 * 60 });
    expect(gone.stale).toBe(true);
    expect(deviceHolder([gone], pixel)).toBeNull();
  });

  it('holds the phone when the claim has no readable Last touch', () => {
    // Unknown is not free: the device lock fails closed. Parsed from a real
    // body, so the protocol marks it stale — exactly what holdsDevice must
    // override (adversarial review, PR #235).
    const body = claimBody({
      heldBy: 'drain-a',
      sessionId: 'abcd1234-0000',
      host: 'spectre',
      branch: 'master',
      device: 'pixel',
      at: 'garbage',
      lastTouch: 'garbage',
    });
    const c = { ...parseClaim({ id: 1, body }), testId: 'alate#990' };
    expect(c.idleMinutes).toBeNull();
    expect(c.stale).toBe(true);
    expect(deviceHolder([c], pixel)).toBe(c);
  });

  it('holds a long job whose last touch is recent', () => {
    expect(deviceHolder([claim({ age: 180, idle: 3 })], pixel)).not.toBeNull();
  });

  it('never frees a claim parked on a human', () => {
    const parked = claim({
      idle: 600,
      waitingOn: 'human — judge the swipe feel',
    });
    expect(deviceHolder([parked], pixel)).toBe(parked);
  });

  it('names the earliest claim when two drains hold tests on the same phone', () => {
    const first = claim({ id: 100, heldBy: 'drain-a', testId: 'alate#990' });
    const second = claim({ id: 200, heldBy: 'drain-b', testId: 'badige#12' });
    expect(deviceHolder([second, first], pixel)).toBe(first);
  });
});

describe('two drains racing across different tests', () => {
  // Comment ids are global on GitHub, so the lowest-id rule works across
  // issues and repos, not just within one lock issue.
  it('stands the later drain down', () => {
    const a = claim({ id: 100, heldBy: 'drain-a' });
    const b = claim({ id: 200, heldBy: 'drain-b' });
    expect(losesRaceTo([a, b], pixel, 'drain-b')).toBe(a);
    expect(losesRaceTo([a, b], pixel, 'drain-a')).toBeNull();
  });

  it('does not race against itself holding several tests', () => {
    const mine = [
      claim({ id: 100, heldBy: 'drain-a', testId: 'alate#990' }),
      claim({ id: 150, heldBy: 'drain-a', testId: 'alate#1032' }),
    ];
    expect(losesRaceTo(mine, pixel, 'drain-a')).toBeNull();
  });

  it('ignores a rival on the other device', () => {
    const a = claim({ id: 100, heldBy: 'drain-a', device: 'iphone' });
    expect(losesRaceTo([a], pixel, 'drain-b')).toBeNull();
  });
});

describe('the Devices block the board prints', () => {
  it('reports each device with its holder, or free', () => {
    const c = claim();
    const out = resolveDevices([c]);
    expect(out.find(d => d.device === pixel).claim).toBe(c);
    expect(out.find(d => d.device === iphone).claim).toBeNull();
  });

  it('reads UNREADABLE, never free, when any queue could not be read', () => {
    const out = resolveDevices([], ['alate: HTTP 502']);
    out.forEach(d => {
      expect(d.error).toMatch(/alate: HTTP 502/);
      expect(d.claim).toBeUndefined();
    });
  });
});

describe('a taken-over claim cannot come back (review 2026-09-25)', () => {
  // A claim parked on a human never expires, so the only way off it is a
  // --force takeover — which leaves the old comment HELD.
  const parkedDead = () =>
    claim({ id: 100, heldBy: 'drain-a', idle: 90, waitingOn: 'human — tap' });

  it('hands the phone to the taker, not the older parked claim', () => {
    const taker = claim({ id: 200, heldBy: 'drain-b', age: 2 });
    expect(deviceHolder([parkedDead(), taker], pixel)).toBe(taker);
    expect(losesRaceTo([parkedDead(), taker], pixel, 'drain-b')).toBeNull();
  });

  it('keeps it retired after the taker releases', () => {
    const released = claim({ id: 200, heldBy: 'drain-b', age: 2, held: false });
    expect(deviceHolder([parkedDead(), released], pixel)).toBeNull();
  });

  it('a named --force on the same test retires the old claim at once, silent or not', () => {
    const dead = claim({ id: 100, heldBy: 'drain-a', idle: 5 });
    const taker = claim({ id: 200, heldBy: 'drain-b', tookOver: 'drain-a' });
    expect(deviceHolder([dead, taker], pixel)).toBe(taker);
  });

  it('does NOT let a later racer retire a fresh claim on the same test', () => {
    // Both posted within seconds: the lower id keeps the phone.
    const first = claim({ id: 100, heldBy: 'drain-a', age: 1, idle: 1 });
    const second = claim({ id: 200, heldBy: 'drain-b', age: 1, idle: 1 });
    expect(losesRaceTo([first, second], pixel, 'drain-b')).toBe(first);
  });

  it('a --force over a silent drain retires its claims on OTHER tests too', () => {
    // A crashed drain holds 14 tests; the taker claims one test of its own.
    // The takeover is of the PHONE, so every silent claim on it retires.
    const crashed = claim({
      id: 100,
      heldBy: 'drain-a',
      testId: 'alate#990',
      age: 90,
      idle: 90,
    });
    const taker = claim({
      id: 200,
      heldBy: 'drain-b',
      testId: 'alate#1032',
      tookOver: 'drain-a',
    });
    expect(deviceHolder([crashed, taker], pixel)).toBe(taker);
    expect(losesRaceTo([crashed, taker], pixel, 'drain-b')).toBeNull();
    expect(losesRaceTo([crashed, taker], pixel, 'drain-a')).toBe(taker);
  });

  it('one --force naming every leftover holder retires them all (PR #235)', () => {
    // Old drains that finished without releasing, one with no Device line.
    const left1 = claim({
      id: 100,
      heldBy: 'drain-a',
      testId: 'alate#1',
      idle: 300,
    });
    const left2 = claim({
      id: 110,
      heldBy: 'drain-x',
      testId: 'alate#2',
      device: null,
      idle: 300,
    });
    const taker = claim({
      id: 200,
      heldBy: 'drain-b',
      testId: 'alate#3',
      tookOver: 'drain-a, drain-x',
    });
    expect(deviceHolder([left1, left2, taker], pixel)).toBe(taker);
    expect(losesRaceTo([left1, left2, taker], pixel, 'drain-b')).toBeNull();
  });

  it('the busy verdict names every rival holder, so one --force can take them all', () => {
    const { deviceClaimVerdict } = require('../scripts/claim-lib');
    const a = claim({ id: 100, heldBy: 'drain-a', testId: 'alate#1' });
    const x = claim({ id: 110, heldBy: 'drain-x', testId: 'alate#2' });
    const a2 = claim({ id: 120, heldBy: 'drain-a', testId: 'alate#4' });
    const v = deviceClaimVerdict({ claims: [a, x, a2], errors: [] }, 'pixel');
    expect(v.reason).toBe('held');
    expect(v.holder).toBe(a);
    expect(v.holders).toEqual(['drain-a', 'drain-x']);
  });

  it('a plain later claim on another test never retires a quiet live drain', () => {
    // No Took over line: nobody forced anything, so drain-a, 76 minutes
    // between touches and still on the phone, keeps it (review 2026-12-03).
    const quiet = claim({
      id: 100,
      heldBy: 'drain-a',
      testId: 'alate#990',
      idle: 76,
    });
    const sibling = claim({ id: 200, heldBy: 'drain-b', testId: 'alate#1032' });
    expect(deviceHolder([quiet, sibling], pixel)).toBe(quiet);
    expect(losesRaceTo([quiet, sibling], pixel, 'drain-b')).toBe(quiet);
  });

  it('still races two live claims on DIFFERENT tests', () => {
    const a = claim({ id: 100, heldBy: 'drain-a', testId: 'alate#990' });
    const b = claim({ id: 200, heldBy: 'drain-b', testId: 'alate#1032' });
    expect(losesRaceTo([a, b], pixel, 'drain-b')).toBe(a);
  });
});

describe('wip claim --device fails closed (forge#215)', () => {
  const { deviceClaimVerdict } = require('../scripts/claim-lib');

  it('refuses when any queue could not be read, even with no claims seen', () => {
    const v = deviceClaimVerdict(
      { claims: [], errors: ['alate: gh timed out'] },
      'pixel'
    );
    expect(v).toMatchObject({ ok: false, reason: 'unreadable', device: pixel });
    expect(v.errors).toEqual(['alate: gh timed out']);
  });

  it('refuses, naming the holder, when another live claim holds the phone', () => {
    const drain = claim({ heldBy: 'drain-a (abcd1234)', testId: 'alate#2029' });
    const v = deviceClaimVerdict({ claims: [drain], errors: [] }, 'pixel');
    expect(v).toMatchObject({ ok: false, reason: 'held' });
    expect(v.holder.heldBy).toBe('drain-a (abcd1234)');
    expect(v.holder.testId).toBe('alate#2029');
    expect(v.holder.sessionId).toBe('abcd1234-0000');
  });

  it('does not count my own claims as a rival', () => {
    const mine = claim({ heldBy: 'me (11112222)' });
    const v = deviceClaimVerdict(
      { claims: [mine], errors: [] },
      'pixel',
      c => c.heldBy === 'me (11112222)'
    );
    expect(v).toEqual({ ok: true, device: pixel });
  });

  it('refuses while the holder is silent past the heartbeat window: take it with --force', () => {
    const quiet = claim({ idle: HEARTBEAT_STALE_MINUTES + 1 });
    expect(
      deviceClaimVerdict({ claims: [quiet], errors: [] }, 'pixel').reason
    ).toBe('held');
  });

  it("after my --force, the crashed holder's OTHER tests do not refuse my next claim", () => {
    const dead = id =>
      claim({
        id,
        heldBy: 'drain-a',
        testId: `alate#${id}`,
        age: 90,
        idle: 90,
      });
    const mine = claim({
      id: 300,
      heldBy: 'drain-b',
      testId: 'alate#100',
      tookOver: 'drain-a',
    });
    const v = deviceClaimVerdict(
      { claims: [dead(100), dead(101), mine], errors: [] },
      'pixel',
      c => c.heldBy === 'drain-b'
    );
    expect(v).toEqual({ ok: true, device: pixel });
  });

  it('a claim on the iPhone does not lock the Pixel', () => {
    const other = claim({ device: 'iphone' });
    expect(
      deviceClaimVerdict({ claims: [other], errors: [] }, 'pixel').ok
    ).toBe(true);
    expect(
      deviceClaimVerdict({ claims: [other], errors: [] }, 'iphone').reason
    ).toBe('held');
  });
});

describe('readDeviceClaims — the read wip and dtq share', () => {
  const {
    readDeviceClaims,
    fetchDeviceClaims,
  } = require('../scripts/queue-lib');

  it('reports a failed repo as an error, never as an empty list', async () => {
    const run = jest.fn(async args => {
      if (args[1].includes('/alate/')) {
        throw new Error(
          'Command failed: gh api repos/x/alate/issues?labels=a&state=open'
        );
      }
      return '[]';
    });
    const { claims, errors } = await readDeviceClaims(run);
    expect(claims).toEqual([]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/^alate: /);
    const devices = await fetchDeviceClaims(run);
    devices.forEach(d => expect(d.error).toMatch(/alate/));
  });

  it('an empty response is unknown, not an empty queue', async () => {
    const { errors } = await readDeviceClaims(async () => '');
    expect(errors.length).toBeGreaterThan(0);
  });
});

describe('the three real claims from 2026-12-03 (forge#233)', () => {
  // Bodies as they read while live, from GitHub's edit history; only the
  // Session and Worktree values are redacted (fixtures/forge-233-claims.json).
  const fx = require('./fixtures/forge-233-claims.json');
  const {
    readDeviceClaims,
    fetchDeviceClaims,
  } = require('../scripts/queue-lib');

  const read = (key, at) => {
    jest.setSystemTime(Date.parse(at));
    const { testId, comment } = fx[key];
    return { ...parseClaim(comment), testId };
  };
  const pixelHolder = claims =>
    resolveDevices(claims).find(d => d.device === pixel).claim;

  it('case 1: drain-b41e, Device pixel, silent 37 min: busy', () => {
    const c = read('case1_drainB41e_device_held', '2026-12-02T19:05:00Z');
    expect(c.device).toBe('pixel');
    expect(pixelHolder([c])).toBe(c);
  });

  it('case 2: drain-1970, no Device line, driving the Pixel: busy', () => {
    const c = read('case2_drain1970_no_device_held', '2026-12-03T12:10:00Z');
    expect(c.device).toBeNull();
    expect(pixelHolder([c])).toBe(c);
  });

  it('case 3: drain-c7a2, Device pixel, waiting on a human: busy', () => {
    const c = read(
      'case3_drainC7a2_device_waiting_on_human_held',
      '2026-12-03T17:00:00Z'
    );
    expect(pixelHolder([c])).toBe(c);
  });

  it('a released claim: free', () => {
    const c = read('released_drainC7a2', '2026-12-03T17:35:00Z');
    resolveDevices([c]).forEach(d => expect(d.claim).toBeNull());
  });

  it('read over the wire with one queue unreadable: UNREADABLE, never free', async () => {
    jest.setSystemTime(Date.parse('2026-12-03T12:10:00Z'));
    const comments = [fx.case2_drain1970_no_device_held.comment];
    const wire = async args => {
      const url = args[1];
      if (url.includes('/alate/issues?')) {
        return JSON.stringify([{ number: 2223 }]);
      }
      if (url.includes('/alate/issues/2223/comments')) {
        return JSON.stringify(comments);
      }
      return '[]';
    };
    const loomDown = async args => {
      if (args[1].includes('/loom/')) {
        throw new Error('HTTP 502');
      }
      return wire(args);
    };

    const devices = await fetchDeviceClaims(loomDown);
    devices.forEach(d => {
      expect(d.claim).toBeUndefined();
      expect(d.error).toMatch(/loom/);
    });

    // Every queue readable: the same read says busy.
    const { claims } = await readDeviceClaims(wire);
    expect(claims).toHaveLength(1);
    expect(
      (await fetchDeviceClaims(wire)).find(d => d.device === pixel).claim.heldBy
    ).toBe('drain-1970');
  });
});
