#!/usr/bin/env node
// PreToolUse gate: a session may change a phone over adb only while it holds a
// live device claim on that phone (forge#237).
//
// The rule is standards/workflows.md → "Claiming the device"; this is what
// enforces it. Before it, the claim was advisory, and on 2026-12-06 a session
// that never claimed drove the Pixel under a live drain's claim. The classifier
// and the decision live in lib/adb-guard.js (pure, tested); who holds a phone
// is claim-lib's rule, read with queue-lib readDeviceClaims, exactly as dtq
// and `wip claim --device` read it.
//
// Fails CLOSED: claims that cannot be read refuse the command. The owner's
// emergency override is FORGE_ADB_GUARD=off in Claude Code's own environment
// (not in the command, where the model could type it); every command it lets
// through is appended to ~/.claude/forge-adb-guard.log.
//
// Read-only adb (devices, logcat, dumpsys, screencap, …) and every other
// command pass after one regex test, with no network and no file read.

import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const require = createRequire(import.meta.url);

// The only work done for a command that cannot reach a phone: this test on
// the raw payload, before parsing it or loading any library.
const MAY_TOUCH_A_PHONE = /adb|tap-label|maestro/i;

const execFileAsync = promisify(execFile);

// hooks.json gives the hook 30 s: `adb devices` (3 s at most) plus the claim
// read (12 s) plus node start-up, with room to spare, so a slow GitHub ends in
// a clear refusal rather than the harness killing the hook.
const READ_DEADLINE_MS = 12_000;

// A cached read is only ever used to ALLOW; a refusal always re-reads. When
// it may answer, and when it is refreshed in the background, is
// lib/adb-guard-cache.js (forge#254: a 5 s cache made a drain wait 14-38 s
// per tap).
const OVERRIDE_LOG = path.join(os.homedir(), '.claude', 'forge-adb-guard.log');

const readStdin = async () => {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
};

const allow = () => process.exit(0);

const deny = reason => {
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: reason,
      },
    })
  );
  process.exit(0);
};

const cacheLib = () => require('./lib/adb-guard-cache.js');

// One detached read that rewrites the cache after this hook has answered, so
// the next call sees any claim taken since. The marker, not the cache, records
// it, so a tap loop starts one refresh and no read is ever rewritten here.
const refreshInBackground = file => {
  try {
    fs.writeFileSync(
      cacheLib().markerFile(file),
      JSON.stringify({ refreshingAt: Date.now() })
    );
    spawn(
      process.execPath,
      [fileURLToPath(import.meta.url), '--refresh', file],
      {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      }
    ).unref();
  } catch {
    // No refresh only means the next call past the lease reads in line.
  }
};

const freshRead = async (file, { background = false } = {}) => {
  const {
    setGhBudget,
    HOOK_GH_TIMEOUT_MS,
  } = require('../tools/work-claim/lib/claim.js');
  setGhBudget(HOOK_GH_TIMEOUT_MS);
  const {
    readDeviceClaims,
  } = require('../skills/device-test/scripts/queue-lib.js');
  const { withDeadline } = require('./lib/session-start.js');
  const { mayWrite, markerFile, readJson } = cacheLib();

  // Stamped with the time it was ASKED, so a slow read never looks newer
  // than a release that landed while it ran (forge#254 review).
  const startedAt = Date.now();
  const read = (await withDeadline(
    readDeviceClaims().catch(err => ({
      claims: [],
      errors: [err?.message ?? 'read failed'],
    })),
    READ_DEADLINE_MS
  )) || {
    claims: [],
    errors: [`no answer from GitHub in ${READ_DEADLINE_MS / 1000}s`],
  };
  try {
    if (!read.errors.length) {
      if (mayWrite(readJson(file), startedAt)) {
        fs.writeFileSync(file, JSON.stringify({ at: startedAt, read }));
      }
    } else if (background) {
      // A failed refresh ends the lease: the next call reads in line and
      // refuses if that fails too (fail closed).
      fs.writeFileSync(
        markerFile(file),
        JSON.stringify({ failedAt: Date.now() })
      );
    }
  } catch {
    // A cache that cannot be written only costs the next call a read.
  }
  return read;
};

const connected = async () => {
  try {
    const { stdout } = await execFileAsync(
      process.env.ADB || 'adb',
      ['devices'],
      {
        encoding: 'utf8',
        timeout: 3_000,
      }
    );
    return require('./lib/adb-guard.js').connectedSerials(stdout);
  } catch {
    return [];
  }
};

const main = async () => {
  const raw = await readStdin();
  if (!MAY_TOUCH_A_PHONE.test(raw)) {
    return allow();
  }
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    return allow(); // no tool call to judge
  }
  const command = payload?.tool_input?.command;
  if (payload?.tool_name !== 'Bash' && payload?.tool_name !== 'PowerShell') {
    return allow();
  }
  const { phoneChanges, targetDevice, decide } = require('./lib/adb-guard.js');

  const changes = phoneChanges(command, process.env);
  if (!changes.length) {
    return allow();
  }

  if (String(process.env.FORGE_ADB_GUARD || '').toLowerCase() === 'off') {
    try {
      fs.mkdirSync(path.dirname(OVERRIDE_LOG), { recursive: true });
      fs.appendFileSync(
        OVERRIDE_LOG,
        `${new Date().toISOString()}\t${payload?.session_id || '?'}\t${command
          .replace(/\s+/g, ' ')
          .slice(0, 500)}\n`
      );
    } catch {
      // The override still applies; the log is a record, not a gate.
    }
    return allow();
  }

  const serials = changes.some(c => !c.serial && !c.emulator)
    ? await connected()
    : [];
  const devices = [
    ...new Set(changes.map(c => targetDevice(c, serials)).filter(Boolean)),
  ];
  if (!devices.length) {
    return allow(); // emulators only
  }

  const sessionIds = [payload?.session_id, process.env.CLAUDE_CODE_SESSION_ID];
  const verdicts = read =>
    devices.map(device => decide(read, device, sessionIds));

  const { cachePlan, cacheFile, markerFile, readJson } = cacheLib();
  const file = cacheFile(sessionIds.find(Boolean) || 'anonymous');
  const plan = cachePlan(
    readJson(file),
    readJson(markerFile(file)),
    Date.now()
  );
  if (plan.use && verdicts(plan.use).every(v => v.allow)) {
    if (plan.refresh) {
      refreshInBackground(file);
    }
    return allow();
  }
  const refused = verdicts(await freshRead(file)).find(v => !v.allow);
  if (refused) {
    return deny(refused.message);
  }
  allow();
};

if (process.argv[2] === '--refresh' && process.argv[3]) {
  freshRead(process.argv[3], { background: true })
    .catch(() => {
      // A refresh that throws is a failed refresh: end the lease.
      try {
        fs.writeFileSync(
          cacheLib().markerFile(process.argv[3]),
          JSON.stringify({ failedAt: Date.now() })
        );
      } catch {
        // cachePlan treats a refresh that never lands as failed anyway.
      }
    })
    .finally(() => process.exit(0));
} else {
  main().catch(err => {
    // Only a command already known to change a phone reaches anything that can
    // throw, so an error here fails closed.
    deny(
      `Refused: the adb guard errored while judging a phone-changing command ` +
        `(${
          err?.message ?? 'unknown error'
        }). It fails closed. Re-run; if it ` +
        'keeps failing, the owner can start Claude Code with FORGE_ADB_GUARD=off.'
    );
  });
}
