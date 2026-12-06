// Device lock — a soft lock so two sessions don't drive the same phone at once.
//
// WHY THIS EXISTS. The status board (dtq) answers "what is pending?". Nothing
// answered "is anyone on the device RIGHT NOW?". On 2026-09-01 two sessions
// reached for the same handset within the hour, and on 2026-09-07 two drains
// interleaved through alate's body-profile mutate/restore flow and wiped the
// user's real saved profile. Every session commits under the same GitHub
// account, so the byline never says who is on the phone.
//
// WHERE IT LIVES (ADR-004, 2026-09-25, superseding RFD-003 §3). It used to be
// a 🔒 comment on one pinned issue per handset in Tessellate-Studio/litmus.
// That was a second place to look, a second claim format, and a lock that
// said nothing about WHICH test was running. Now there is no lock issue: a
// drain claims each device-test issue it takes with the ordinary 🚧 work
// claim (`wip claim <repo>#<n> --device pixel`) — same `claimed` label, same
// session / worktree / related fields a PR claim carries — and a phone is
// busy while any OPEN device-test issue holds a live claim naming it. The
// test list and the lock are the same list.
//
// SILENCE IS NOT RELEASE (forge#233, 2026-12-03). A held device claim holds
// the phone until it is released, its test is closed, someone takes it over
// with `wip claim --force`, or the work claim itself is abandoned (seven days
// of silence, STALE_MINUTES). It used to stop holding after
// HEARTBEAT_STALE_MINUTES with no `wip touch`, and drains do not touch that
// often: drain-1970 went 76 minutes between touches on alate#2223 while it
// drove the Pixel, and the board said `free`. That window now only decides
// when a claim is SILENT: the board says so. Only `wip claim --force` takes
// it, and the claim it posts names every holder (`Took over:`), which
// retires each one's claims on every test (supersedes). Freeing the phone is
// always an act on the record, never a timeout.
//
// A DRAIN'S CLAIM HOLDS THE PHONE EVEN WITHOUT A DEVICE LINE. Every claim
// read here sits on a device-test issue, and a holder named `drain-…` is a
// drain (SKILL.md has every drain pick one). drain-1970 claimed with no
// `--device` and was on the Pixel; nothing read it. Such a claim holds the
// adb handset, the same safe default deviceFor takes for an unknown name.
//
// ENFORCED since forge#237 (2026-12-06): hooks/adb-guard.mjs refuses a
// phone-changing adb command unless this session holds a live claim on the
// phone, by this file's rule. A session that never claimed drove the Pixel
// under a live drain's claim; accuracy alone had not stopped it.

/** No touch for this long and a device claim reads as SILENT: the board says
 *  so, and a `--force` takeover posted after it retires the claim. It does
 *  NOT free the phone on its own (forge#233). */
const HEARTBEAT_STALE_MINUTES = 30;

/** The holder name every drain picks (`drain-` + 4 hex, SKILL.md Step 0). */
const DRAIN_HOLDER = /^drain-/i;

/** Queue apps whose tests never touch a phone: loom is browser-verified, and
 *  SKILL.md has drains claim its tests with no --device. */
const NO_PHONE_APPS = /^loom#/i;

/**
 * The physical devices, claimed independently: a drain can hold the Pixel
 * over adb while a human is mid-sitting on the iPhone, and neither blocks the
 * other. `key` is what a claim's `Device` field says.
 */
const DEVICES = [
  {
    key: 'pixel',
    serial: '804KPSL1724518',
    label: 'Pixel, Android',
    short: 'Pixel',
    adb: true,
    waitsOnHuman: false,
  },
  {
    key: 'iphone',
    serial: 'iphone',
    label: 'iPhone — TestFlight, no adb',
    short: 'iPhone',
    adb: false,

    // Every step on this device is someone's hands, so its claims sit at
    // `Waiting on: human` — and a claim parked on a human never expires.
    waitsOnHuman: true,
  },
];

/**
 * The device a name or serial refers to, defaulting to the adb handset.
 *
 * An unregistered name is far likelier to be the Pixel re-flashed or
 * re-paired than a second phone nobody told the queue about, and guessing the
 * iPhone would park an agent-runnable drain on a human indefinitely — the
 * expensive direction to be wrong in. For the busy check it is also the SAFE
 * direction: a claim naming an unknown device locks the handset rather than
 * nothing.
 */
function deviceFor(name) {
  const n = String(name || '')
    .trim()
    .toLowerCase();
  return (
    DEVICES.find(d => d.key === n || d.serial.toLowerCase() === n) ||
    DEVICES.find(d => d.adb)
  );
}

/**
 * The phone a claim on a device-test issue is about, or null when none: its
 * Device line, else the adb handset when the holder is a drain on a phone
 * app's test (`testId` is `<app>#<n>`).
 */
function claimedDevice(claim) {
  if (claim.device) {
    return deviceFor(claim.device);
  }
  const drain = DRAIN_HOLDER.test(String(claim.heldBy || '').trim());
  return drain && !NO_PHONE_APPS.test(claim.testId || '')
    ? deviceFor(null)
    : null;
}

/** Silent past the heartbeat window, and not parked on a human. An unreadable
 *  Last touch reads as silent: it may be taken over, but it still holds. */
function isSilent(claim) {
  return (
    !claim.waitingOnHuman &&
    (claim.idleMinutes === null || claim.idleMinutes > HEARTBEAT_STALE_MINUTES)
  );
}

/**
 * Does this parsed claim hold this phone right now? THE rule: dtq's Devices
 * block, the SessionStart hook and `wip claim --device` all reach it through
 * deviceHolder, so they cannot disagree (forge#233).
 *
 * Held, not abandoned, and about this phone. Abandoned is the work claim's
 * own `stale` (seven days of silence), with one exception: an unreadable
 * timestamp, which the protocol counts as stale, still holds here, because
 * for a phone "unknown" must never read as free.
 */
function holdsDevice(claim, device) {
  return Boolean(
    claim &&
      claim.held &&
      claimedDevice(claim) === device &&
      (!claim.stale || claim.idleMinutes === null)
  );
}

const byCommentId = (a, b) => (a.commentId || 0) - (b.commentId || 0);

/**
 * Drop claims a later claim on the SAME test has superseded.
 *
 * `wip claim --force` takes a silent test over by posting a new claim; the
 * crashed holder's comment stays HELD because nobody alive can release it.
 * Counting it would hand the phone back to a dead drain — it has the lower
 * comment id — the moment anything made it look alive (review 2026-09-25).
 *
 * But only a TAKEOVER supersedes. Two drains racing for one test both post
 * fresh claims, and there the lower id must still win; if "later retires
 * earlier" applied to them too, the race rule would invert. So a later claim
 * by a different holder retires an earlier one only if, when it was posted,
 * the earlier was already silent past the window or parked on a human —
 * i.e. only a `--force` over something the phone rules had let go of, or a
 * deliberate takeover of a human-parked claim.
 */
function takenOver(earlier, later) {
  if (earlier.waitingOnHuman) {
    return true;
  }
  const touched = Date.parse(earlier.lastTouch);
  const posted = Date.parse(later.at);
  if (Number.isNaN(touched) || Number.isNaN(posted)) {
    return true; // unreadable reads as stale, as everywhere in the protocol
  }
  return posted - touched > HEARTBEAT_STALE_MINUTES * 60000;
}

/** The holders a claim's `Took over:` line names: every holder of the phone
 *  that one `wip claim --force` took it from, comma-separated. */
function tookOverFrom(claim) {
  return String(claim.tookOver || '')
    .split(',')
    .map(name => name.trim())
    .filter(Boolean);
}

/**
 * Has `later` retired `c`? When `later` names `c`'s holder in `Took over:`
 * (`wip claim --force` writes it), on any test on this phone: a crashed drain
 * holding fourteen tests is cleared by one forced claim, but a sibling's plain
 * claim never retires a live drain however long it has been quiet
 * (forge#233). On the same test, also by the silence rule above, which is
 * how claims posted before `Took over:` existed still retire.
 */
function supersedes(later, c, device) {
  if (
    later.heldBy === c.heldBy ||
    (later.commentId || 0) <= (c.commentId || 0)
  ) {
    return false;
  }
  const named = tookOverFrom(later).includes(c.heldBy);
  if (later.testId === c.testId) {
    return named || takenOver(c, later);
  }
  return named && claimedDevice(later) === device;
}

function current(claims, device) {
  const list = (claims || []).filter(Boolean);
  return list.filter(c => !list.some(later => supersedes(later, c, device)));
}

/**
 * Who holds the phone, or null when it is free.
 *
 * @param claims every parsed claim on every OPEN device-test issue, across
 *   all queue repos (see queue-lib `fetchDeviceClaims`)
 *
 * When two drains both hold tests on one phone, the EARLIEST claim is the
 * holder — the same verdict `losesRaceTo` gives the later drain.
 */
function deviceHolder(claims, device) {
  return holderAmong(current(claims, device), device);
}

/** The earliest claim holding `device` among claims already retired by
 *  `current`, or null. */
function holderAmong(live, device) {
  return live.filter(c => holdsDevice(c, device)).sort(byCommentId)[0] || null;
}

/**
 * The claim that beats mine, or null when mine stands — the post-then-re-read
 * rule (RFD-003 §3, carried over).
 *
 * LOWEST comment id wins. GitHub comment ids are server-assigned and global,
 * so two drains that claimed DIFFERENT tests, even in different repos, reach
 * the same verdict with no clock and no coordination: the earlier poster
 * keeps the phone, the later releases everything it claimed and stands down.
 * My own other claims are never rivals — one drain holds several tests.
 */
function losesRaceTo(claims, device, myHeldBy) {
  const live = current(claims, device);
  const holder = holderAmong(
    live.filter(c => c.heldBy !== myHeldBy),
    device
  );
  if (!holder) {
    return null;
  }
  const mine = live
    .filter(c => c.heldBy === myHeldBy && holdsDevice(c, device))
    .sort(byCommentId)[0];
  return !mine || holder.commentId < mine.commentId ? holder : null;
}

/**
 * The board's Devices block: one row per phone.
 *
 * Any queue that could not be read makes EVERY device unreadable, never free:
 * the claim that holds the phone may be sitting in exactly that repo, and
 * "nobody is on the phone" and "I could not find out" are opposite
 * instructions to a session about to drive it.
 */
function resolveDevices(claims, errors = []) {
  return DEVICES.map(device =>
    errors.length
      ? { device, error: errors.join('; ') }
      : { device, claim: deviceHolder(claims, device) }
  );
}

/**
 * May this session take `deviceName` now? Asked by `wip claim --device`
 * before it posts anything (forge#215).
 *
 * Fails CLOSED: any queue that could not be read is a refusal, for the same
 * reason resolveDevices prints UNREADABLE. On 2026-11-23 a session read a
 * failing board as a free phone and took it mid-drain.
 *
 * @param read `{ claims, errors }` from queue-lib `readDeviceClaims`
 * @param isMine claim => true for this session's own claims, which are never
 *   rivals (one drain holds several tests)
 * @returns `{ ok: true, device }`, or `{ ok: false, reason: 'unreadable' |
 *   'held', device, errors?, holder?, holders? }`. `holders` is every rival
 *   holder name on the phone, earliest first: a `--force` takes all of them,
 *   or the next leftover claim keeps the phone over the forcer.
 */
function deviceClaimVerdict(read, deviceName, isMine = () => false) {
  const device = deviceFor(deviceName);
  const errors = (read && read.errors) || [];
  if (errors.length) {
    return { ok: false, reason: 'unreadable', device, errors };
  }

  // Retire first, over EVERY claim, then drop mine: my own --force claim is
  // what retired the crashed holder's other tests, and filtering it out
  // first would bring them back (review 2026-12-03).
  const rivals = current((read && read.claims) || [], device).filter(
    c => !isMine(c)
  );
  const holding = rivals.filter(c => holdsDevice(c, device)).sort(byCommentId);
  if (!holding.length) {
    return { ok: true, device };
  }
  const holders = [...new Set(holding.map(c => c.heldBy))];
  return { ok: false, reason: 'held', device, holder: holding[0], holders };
}

/** Why a held claim may need a takeover, for the board line; '' when live. */
function silenceNote(claim) {
  if (!isSilent(claim)) {
    return '';
  }
  if (claim.idleMinutes === null) {
    return '; Last touch unreadable, held until released or taken with wip claim --force';
  }
  return `; silent past ${HEARTBEAT_STALE_MINUTES}m, still held: if its drain is gone, take it with wip claim --force`;
}

/** One-line summary for the board: which phone, which test, who. */
function describeDeviceClaim(device, claim) {
  if (!claim) {
    return '';
  }
  const idle =
    claim.idleMinutes === null ? '?' : `${Math.round(claim.idleMinutes)}m`;
  const parked = claim.waitingOnHuman ? `, waiting on ${claim.waitingOn}` : '';
  const silent = silenceNote(claim);
  const inferred = claim.device
    ? ''
    : '; no Device line, held because the holder is a drain';
  return `🔒 ${device.label} — ${claim.testId || 'a test'} claimed by ${
    claim.heldBy
  } (last touch ${idle} ago${parked}${silent}${inferred})`;
}

module.exports = {
  HEARTBEAT_STALE_MINUTES,
  DEVICES,
  deviceFor,
  claimedDevice,
  holdsDevice,
  deviceHolder,
  losesRaceTo,
  resolveDevices,
  deviceClaimVerdict,
  describeDeviceClaim,
};
