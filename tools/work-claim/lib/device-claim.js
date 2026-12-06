// What `wip claim` and `wip touch` decide about a phone before they write
// anything. Pure, so the decisions are tested rather than read off a CLI that
// exits (forge#233; adversarial review of PR #235).
//
// The phone rule itself lives in skills/device-test/scripts/claim-lib.js.
// This file only answers the three questions the CLI asks around a write.

'use strict';

const path = require('path');

const { claimedDevice, deviceFor } = require(path.join(
  __dirname,
  '..',
  '..',
  '..',
  'skills',
  'device-test',
  'scripts',
  'claim-lib.js'
));

/**
 * The phone this write would newly lock, or null when it locks nothing new.
 *
 * A `--device` that names a phone the claim does not already hold (by the
 * board's own rule, claimedDevice) is a new lock, and must pass the busy
 * check like a fresh claim. The 'already ours' path once wrote
 * `Device: pixel` onto a Device-less claim with no check, and the older
 * comment id then took the phone from a live drain.
 */
function deviceChange(existing, deviceName) {
  if (!deviceName) {
    return null;
  }
  const wanted = deviceFor(deviceName);
  return claimedDevice(existing || {}) === wanted ? null : wanted;
}

/**
 * Everyone a `--force` takes over, for the claim's `Took over:` line: every
 * rival holding the phone, plus this test's live holder when it is someone
 * else. Naming only one left the next leftover claim, with its lower comment
 * id, holding the phone over the forcer.
 *
 * @param phoneHolders heldBy names from deviceClaimVerdict's `holders`
 * @param liveRival this test's live claim when it is not mine, else null
 */
function takeoverNames(phoneHolders, liveRival, force) {
  if (!force) {
    return [];
  }
  const names = [...(phoneHolders || [])];
  if (liveRival && liveRival.heldBy) {
    names.push(liveRival.heldBy);
  }
  return [...new Set(names)];
}

/**
 * What a `claimed` label that would not attach means. Fatal when the board
 * counts this claim as holding a phone (`lockDevice` from claimedDevice, so a
 * Device-less drain claim too): dtq finds phone locks by that label, so the
 * phone would read free while this session drives it.
 */
function labelFailure(lockDevice) {
  return lockDevice ? 'fatal' : 'warn';
}

module.exports = { deviceChange, takeoverNames, labelFailure };
