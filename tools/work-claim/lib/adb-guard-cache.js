// The adb guard's claim-read cache (forge#254). The hook and `wip release`
// share this one rule.
//
// Why a lease: the claim read takes 3-6 s with an empty board and grows with
// every claimed test, and a drain pauses between steps to screenshot and
// judge. A 5 s cache expired between almost every step, so each tap waited
// 14-38 s and a drain missed every timed control (alate#2462: a 5 s Undo).
//
// The rule: a cached read is only ever used to ALLOW (the hook re-reads on any
// refusal). Inside FRESH_MS it answers as it is. Past that and inside LEASE_MS
// it still answers at once, and the hook starts ONE background refresh, so a
// claim another session took is seen within about one read.
//
// Two files per session. The CACHE holds the last good read, stamped with the
// time the read STARTED, and only freshRead and `wip release` write it. The
// MARKER holds the refresh bookkeeping (refreshingAt, failedAt), so marking a
// refresh never rewrites a read. Fail closed, both ways the review found
// (forge#254 review):
//  - `wip release` writes a tombstone ({ releasedAt }), and a read that
//    started before it is never written over it, so a refresh in flight
//    cannot bring a released phone back.
//  - A refresh that fails records failedAt, and one that never lands (killed,
//    crashed) counts as failed after REFRESH_GAP_MS: from then on the cached
//    read answers nothing, so the hook reads in line and refuses if that
//    fails too. A refresh that lands ends the throttle at once, so the next
//    tap past FRESH_MS starts the next one.

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const FRESH_MS = 5_000;
const LEASE_MS = 10 * 60_000;
const REFRESH_GAP_MS = 30_000;

/** What a cached read may do at `now`: answer (`use`), and whether to start a
 *  background refresh. A tombstone, a read from the future, past the lease,
 *  after a failed refresh, or unreadable answers nothing. */
function cachePlan(cached, marker, now) {
  const none = { use: null, refresh: false };
  if (!cached || !cached.read || !Number.isFinite(cached.at)) {
    return none;
  }
  const age = now - cached.at;
  if (age < 0 || age >= LEASE_MS) {
    return none;
  }
  const m = marker || {};
  if (Number.isFinite(m.failedAt) && m.failedAt >= cached.at) {
    return none;
  }
  if (age < FRESH_MS) {
    return { use: cached.read, refresh: false };
  }

  // A refresh is in flight while it is newer than the read it refreshes (a
  // landed one stamps the read at or after it). One that has not landed
  // within REFRESH_GAP_MS died without a word: treat it as failed.
  if (Number.isFinite(m.refreshingAt) && m.refreshingAt > cached.at) {
    return now - m.refreshingAt < REFRESH_GAP_MS
      ? { use: cached.read, refresh: false }
      : none;
  }
  return { use: cached.read, refresh: true };
}

/** May a read that started at `startedAt` be written over `current`? Never
 *  over a later release. */
const mayWrite = (current, startedAt) =>
  !(
    current &&
    Number.isFinite(current.releasedAt) &&
    current.releasedAt >= startedAt
  );

const cacheFile = (sessionId, home = os.homedir()) =>
  path.join(
    home,
    '.claude',
    `forge-adb-guard-${String(sessionId).replace(/[^\w-]/g, '')}.json`
  );
const markerFile = file => file.replace(/\.json$/, '.refresh.json');

const readJson = file => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
};

/** A background refresh that failed: the lease ends (fail closed). */
function markFailed(file, now = Date.now()) {
  try {
    fs.writeFileSync(markerFile(file), JSON.stringify({ failedAt: now }));
  } catch {
    // cachePlan treats a refresh that never lands as failed anyway.
  }
}

/** `wip release`: leave a tombstone in place of the read, so the next adb
 *  call re-reads and no refresh already running can write an older read. */
function dropCache(sessionIds, home, now = Date.now()) {
  for (const id of (sessionIds || []).filter(Boolean)) {
    const file = cacheFile(id, home);
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ releasedAt: now }));
    } catch {
      // Best effort: with no file there is no read to trust either.
    }
    try {
      fs.unlinkSync(markerFile(file));
    } catch {
      // No marker is fine.
    }
  }
}

module.exports = {
  FRESH_MS,
  LEASE_MS,
  REFRESH_GAP_MS,
  cachePlan,
  mayWrite,
  cacheFile,
  markerFile,
  readJson,
  markFailed,
  dropCache,
};
