// What `wip claim` / `wip touch` decide about a phone before they write
// anything (forge#233 adversarial review, PR #235). Pure: no gh, no exit.

const {
  deviceChange,
  takeoverNames,
  labelFailure,
} = require('../lib/device-claim');
const { deviceFor } = require('../../../skills/device-test/scripts/claim-lib');

const pixel = deviceFor('pixel');
const iphone = deviceFor('iphone');

describe('deviceChange — does this write add or move a phone lock?', () => {
  it('adding --device to a claim with no Device line is a change (finding 1)', () => {
    // The 'already ours' path used to write `Device: pixel` with no busy check.
    const mine = {
      device: null,
      heldBy: 'fix/x (abcd1234)',
      testId: 'alate#1',
    };
    expect(deviceChange(mine, 'pixel')).toBe(pixel);
  });

  it('moving a claim to another phone is a change', () => {
    const mine = { device: 'pixel', heldBy: 'drain-a', testId: 'alate#1' };
    expect(deviceChange(mine, 'iphone')).toBe(iphone);
  });

  it('repeating the phone the claim already holds is not', () => {
    const mine = { device: 'pixel', heldBy: 'drain-a', testId: 'alate#1' };
    expect(deviceChange(mine, 'pixel')).toBeNull();
  });

  it('a drain claim with no Device line already holds the Pixel: naming it is not a change', () => {
    const mine = { device: null, heldBy: 'drain-a', testId: 'alate#1' };
    expect(deviceChange(mine, 'pixel')).toBeNull();
  });

  it('no --device is never a change', () => {
    expect(deviceChange({ device: null, heldBy: 'x' }, undefined)).toBeNull();
  });
});

describe('takeoverNames — every holder a --force retires (findings 2, 3)', () => {
  const live = heldBy => ({ heldBy });

  it('names every holder of the phone, not just the first', () => {
    expect(takeoverNames(['drain-a', 'drain-x'], null, true)).toEqual([
      'drain-a',
      'drain-x',
    ]);
  });

  it("adds this test's live holder when it differs from the phone's", () => {
    expect(takeoverNames(['drain-a'], live('drain-b'), true)).toEqual([
      'drain-a',
      'drain-b',
    ]);
  });

  it('does not repeat a holder named twice', () => {
    expect(takeoverNames(['drain-a'], live('drain-a'), true)).toEqual([
      'drain-a',
    ]);
  });

  it('takes nothing without --force, and never my own claim', () => {
    expect(takeoverNames([], live('drain-b'), false)).toEqual([]);
    expect(takeoverNames([], null, true)).toEqual([]);
  });
});

describe('labelFailure — an unlabelled claim the board would count as a phone lock (finding 4)', () => {
  it('is fatal for a Device-less drain claim that holds the Pixel', () => {
    expect(labelFailure(pixel)).toBe('fatal');
  });

  it('is only a warning for a claim that holds no phone', () => {
    expect(labelFailure(null)).toBe('warn');
  });
});
