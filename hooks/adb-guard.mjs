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

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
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

// A tap loop runs one adb call per step: a fresh claim read on each would
// hammer GitHub. A cached read is only ever used to ALLOW; a refusal always
// re-reads, so a claim posted seconds ago is seen at once. One file per
// session, and a timestamp from the future is no cache at all.
const CACHE_TTL_MS = 5_000;
const cacheFile = sessionId =>
  path.join(
    os.homedir(),
    '.claude',
    `forge-adb-guard-${String(sessionId).replace(/[^\w-]/g, '')}.json`
  );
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

const cachedRead = file => {
  try {
    const cached = JSON.parse(fs.readFileSync(file, 'utf8'));
    const age = Date.now() - cached.at;
    return age >= 0 && age < CACHE_TTL_MS ? cached.read : null;
  } catch {
    return null;
  }
};

const freshRead = async file => {
  const {
    setGhBudget,
    HOOK_GH_TIMEOUT_MS,
  } = require('../tools/work-claim/lib/claim.js');
  setGhBudget(HOOK_GH_TIMEOUT_MS);
  const {
    readDeviceClaims,
  } = require('../skills/device-test/scripts/queue-lib.js');
  const { withDeadline } = require('./lib/session-start.js');
  const read = await withDeadline(
    readDeviceClaims().catch(err => ({
      claims: [],
      errors: [err?.message ?? 'read failed'],
    })),
    READ_DEADLINE_MS
  );
  if (!read) {
    return {
      claims: [],
      errors: [`no answer from GitHub in ${READ_DEADLINE_MS / 1000}s`],
    };
  }
  if (!read.errors.length) {
    try {
      fs.writeFileSync(file, JSON.stringify({ at: Date.now(), read }));
    } catch {
      // A cache that cannot be written only costs the next call a read.
    }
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

  const file = cacheFile(sessionIds.find(Boolean) || 'anonymous');
  const cached = cachedRead(file);
  if (cached && verdicts(cached).every(v => v.allow)) {
    return allow();
  }
  const refused = verdicts(await freshRead(file)).find(v => !v.allow);
  if (refused) {
    return deny(refused.message);
  }
  allow();
};

main().catch(err => {
  // Only a command already known to change a phone reaches anything that can
  // throw, so an error here fails closed.
  deny(
    `Refused: the adb guard errored while judging a phone-changing command ` +
      `(${err?.message ?? 'unknown error'}). It fails closed. Re-run; if it ` +
      'keeps failing, the owner can start Claude Code with FORGE_ADB_GUARD=off.'
  );
});
