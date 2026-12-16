// The adb guard's claim-read cache (forge#254). Pure apart from cacheFile's
// path and dropCache's unlink, so the hook and `wip release` share one rule.
//
// Why a lease: the claim read takes 3-6 s with an empty board and grows with
// every claimed test, and a drain pauses between steps to screenshot and
// judge. A 5 s cache expired between almost every step, so each tap waited
// 14-38 s and a drain missed every timed control (alate#2462: a 5 s Undo).
//
// The rule: a cached read is only ever used to ALLOW (the hook re-reads on any
// refusal). Inside FRESH_MS it answers as it is. Past that and inside LEASE_MS
// it still answers at once, and the hook starts ONE background refresh, so a
// claim another session took (a --force takeover) is seen within about one
// read, not after the lease. `wip release` drops the file, so a phone this
// session let go of is refused on the very next call.

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const FRESH_MS = 5_000;
const LEASE_MS = 10 * 60_000;
const REFRESH_GAP_MS = 30_000;

/** What a cached read may do at `now`: answer (`use`), and whether to start a
 *  background refresh. A read from the future, past the lease or unreadable
 *  answers nothing. */
function cachePlan(cached, now) {
  const none = { use: null, refresh: false };
  if (!cached || !cached.read || !Number.isFinite(cached.at)) {
    return none;
  }
  const age = now - cached.at;
  if (age < 0 || age >= LEASE_MS) {
    return none;
  }
  if (age < FRESH_MS) {
    return { use: cached.read, refresh: false };
  }
  const busy =
    Number.isFinite(cached.refreshingAt) &&
    now - cached.refreshingAt < REFRESH_GAP_MS;
  return { use: cached.read, refresh: !busy };
}

const cacheFile = (sessionId, home = os.homedir()) =>
  path.join(
    home,
    '.claude',
    `forge-adb-guard-${String(sessionId).replace(/[^\w-]/g, '')}.json`
  );

/** Forget every cached read for these session ids (wip release). */
function dropCache(sessionIds, home) {
  for (const id of (sessionIds || []).filter(Boolean)) {
    try {
      fs.unlinkSync(cacheFile(id, home));
    } catch {
      // No cache is the state we want.
    }
  }
}

module.exports = {
  FRESH_MS,
  LEASE_MS,
  REFRESH_GAP_MS,
  cachePlan,
  cacheFile,
  dropCache,
};
