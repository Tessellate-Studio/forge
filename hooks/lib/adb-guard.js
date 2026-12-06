// The adb guard's pure half: which shell commands change a phone, which phone
// they reach, and whether this session may do that now (forge#237).
//
// WHY. Device claims were advisory: claim-lib.js said so in its own header
// ("nothing can stop a raw `adb` command"). On 2026-12-06 a drain held the
// Pixel by claim while another session decided the phone was free, shared a
// link into the preview app over adb and never claimed; the drain's `pm clear`
// then signed that session out mid-test. Every earlier fix (forge#215,
// forge#233) made the claim more ACCURATE; this makes it REQUIRED. The hook
// (hooks/adb-guard.mjs) refuses a device-changing adb command unless this
// session holds a live claim on that phone.
//
// THE RULE IS NOT RESTATED HERE. Who holds a phone is claim-lib's question
// (deviceClaimVerdict, deviceHolder), read through queue-lib readDeviceClaims,
// the same read `dtq` and `wip claim --device` make. This file only adds the
// two things the hook needs on top: a command classifier, and "which claims
// are this session's".

'use strict';

const {
  deviceFor,
  deviceClaimVerdict,
  deviceHolder,
} = require('../../skills/device-test/scripts/claim-lib.js');

/** Cheap pre-check run on EVERY shell command: anything that cannot reach a
 *  phone skips the classifier entirely. */
const MAY_TOUCH_A_PHONE = /\badb\b|tap-label|\bmaestro\b/i;

/** adb sub-commands that only read. Anything else (install, uninstall, push,
 *  reboot, root, emu, sideload, an unknown one) changes the phone. */
const READ_ONLY_ADB = new Set([
  'devices',
  'version',
  'help',
  'get-state',
  'get-serialno',
  'get-devpath',
  'logcat',
  'bugreport',
  'pull',
  'forward',
  'reverse',
  'start-server',
  'kill-server',
  'connect',
  'disconnect',
  'pair',
  'mdns',
  'features',
  'host-features',
  'jdwp',
  'track-devices',
  'keygen',
]);

/** adb's global options that take a value (`-s <serial>` is the one we read). */
const ADB_VALUE_OPTS = new Set(['-s', '-t', '-H', '-P', '-L']);

/** Commands run ON the phone (`adb shell …`, `adb exec-out …`) that only read.
 *  A command not listed here is treated as changing the phone: failing closed
 *  costs a claim, failing open costs someone's test. */
const READ_ONLY_ON_DEVICE = new Set([
  'dumpsys',
  'logcat',
  'screencap',
  'screenrecord', // records the screen to a file; does not drive the app
  'getprop',
  'pidof',
  'ps',
  'top',
  'ls',
  'cat',
  'id',
  'whoami',
  'echo',
  'printf',
  'date',
  'df',
  'du',
  'uptime',
  'grep',
  'head',
  'tail',
  'wc',
  'stat',
  'sleep',
  'true',
  'test',
]);

/** On-device commands that read only with a given first argument. */
const READ_ONLY_VERB = {
  settings: new Set(['get', 'list']),
  pm: new Set(['list', 'path', 'dump']),
  uiautomator: new Set(['dump']),
  wm: new Set(['size', 'density']),
};

/** A script that drives the phone itself, so a call to it is a tap. */
const DRIVING_SCRIPTS = [/(^|[\\/])tap-label(\.js)?$/i];

/**
 * Blank heredoc and PowerShell here-string bodies: they are data (a commit
 * message, a PR body, a file being written), never commands. Without this the
 * commit that documents `adb shell input` would be refused. Same terminator
 * rules as merge-gate's stripHeredocBodies.
 */
function stripDataBlocks(text) {
  return text
    .replace(
      /(<<-\s*)(['"]?)([A-Za-z_][A-Za-z0-9_]*)\2[\s\S]*?^[ \t]*\3$/gm,
      '$1$2$3$2\n$3'
    )
    .replace(
      /(<<\s*)(['"]?)([A-Za-z_][A-Za-z0-9_]*)\2[\s\S]*?^\3$/gm,
      '$1$2$3$2\n$3'
    )
    .replace(/@'\r?\n[\s\S]*?\r?\n'@/g, "@''@")
    .replace(/@"\r?\n[\s\S]*?\r?\n"@/g, '@""@');
}

/**
 * Split a shell command into segments of words. Quotes group (and are
 * removed); `;` `|` `&` `&&` `||` newlines, parentheses and braces end a
 * segment. Good enough for Bash and PowerShell alike: PowerShell's `&` call
 * operator simply starts a new segment whose first word is the program.
 */
function segments(text) {
  const out = [];
  let words = [];
  let word = '';
  let inWord = false;
  const endWord = () => {
    if (inWord) {
      words.push(word);
    }
    word = '';
    inWord = false;
  };
  const endSegment = () => {
    endWord();
    if (words.length) {
      out.push(words);
    }
    words = [];
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "'" || ch === '"') {
      const close = text.indexOf(ch, i + 1);
      const end = close === -1 ? text.length : close;
      word += text.slice(i + 1, end);
      inWord = true;
      i = end;
    } else if (ch === '\\' && text[i + 1] === '\n') {
      i++; // line continuation
    } else if (/[;|&\n(){}`]/.test(ch)) {
      endSegment();
    } else if (/\s/.test(ch)) {
      endWord();
    } else {
      word += ch;
      inWord = true;
    }
  }
  endSegment();
  return out;
}

/** `$( … )` and backtick bodies, which run even inside double quotes. */
function substitutions(text) {
  const found = [];
  for (let i = text.indexOf('$('); i !== -1; i = text.indexOf('$(', i + 2)) {
    let depth = 0;
    for (let j = i + 1; j < text.length; j++) {
      if (text[j] === '(') {
        depth++;
      } else if (text[j] === ')' && --depth === 0) {
        found.push(text.slice(i + 2, j));
        break;
      }
    }
  }
  for (const m of text.matchAll(/`([^`]*)`/g)) {
    found.push(m[1]);
  }
  return found;
}

const base = word => word.split(/[\\/]/).pop().toLowerCase();
const isAdb = word => base(word) === 'adb' || base(word) === 'adb.exe';

/** Does a command run on the phone (`adb shell <these words>`) change it? */
function changesOnDevice(words) {
  // `adb shell` alone is an interactive shell: anything can follow.
  if (!words.length) {
    return true;
  }
  return segments(words.join(' ')).some(seg => {
    const [cmd, verb] = seg;
    const name = base(cmd);
    if (name === 'sh' && seg[1] === '-c') {
      return changesOnDevice(seg.slice(2));
    }
    if (name === 'run-as') {
      return changesOnDevice(seg.slice(2));
    }
    if (READ_ONLY_VERB[name]) {
      return !READ_ONLY_VERB[name].has(verb);
    }
    return !READ_ONLY_ON_DEVICE.has(name);
  });
}

/** One adb invocation's verdict: does it change the phone, and which serial
 *  does it name (null when it names none). */
function adbInvocation(args, assigned) {
  let serial = assigned || null;
  let emulator = false;
  let i = 0;
  while (i < args.length && args[i].startsWith('-')) {
    if (args[i] === '-s') {
      serial = args[i + 1] || null;
    }
    if (args[i] === '-e') {
      emulator = true;
    }
    i += ADB_VALUE_OPTS.has(args[i]) ? 2 : 1;
  }
  const sub = (args[i] || '').toLowerCase();
  let changes;
  if (!sub || READ_ONLY_ADB.has(sub) || sub.startsWith('wait-for-')) {
    changes = false;
  } else if (sub === 'shell' || sub === 'exec-out') {
    let rest = args.slice(i + 1);
    while (rest.length && /^-[a-zA-Z]+$/.test(rest[0])) {
      rest = rest.slice(1); // shell's own -t / -T / -x / -n
    }
    changes = changesOnDevice(rest);
  } else {
    changes = true;
  }
  return { changes, serial, emulator };
}

/**
 * Every phone-changing call in a shell command, with the serial it names.
 *
 * @returns {{ serial: string|null, emulator: boolean, what: string }[]}
 *   empty when the command changes no phone
 */
function phoneChanges(command, env = {}) {
  if (typeof command !== 'string' || !MAY_TOUCH_A_PHONE.test(command)) {
    return [];
  }
  const text = stripDataBlocks(command);
  const pieces = [text, ...substitutions(text)];
  const found = [];
  for (const piece of pieces) {
    for (const seg of segments(piece)) {
      const assigned = (seg.find(w => /^ANDROID_SERIAL=/.test(w)) || '').slice(
        'ANDROID_SERIAL='.length
      );
      seg.forEach((word, i) => {
        if (isAdb(word)) {
          const call = adbInvocation(
            seg.slice(i + 1),
            assigned || env.ANDROID_SERIAL
          );
          if (call.changes) {
            found.push({ ...call, what: seg.slice(i).join(' ') });
          }
        } else if (DRIVING_SCRIPTS.some(re => re.test(word))) {
          const at = seg.indexOf('--device', i);
          const dryRun = seg.includes('--dry-run');
          if (!dryRun) {
            found.push({
              changes: true,
              serial:
                (at !== -1 && seg[at + 1]) ||
                assigned ||
                env.ANDROID_SERIAL ||
                null,
              emulator: false,
              what: seg.slice(i).join(' '),
            });
          }
        } else if (base(word) === 'maestro' && seg[i + 1] === 'test') {
          found.push({
            changes: true,
            serial: assigned || env.ANDROID_SERIAL || null,
            emulator: false,
            what: seg.slice(i).join(' '),
          });
        }
      });
    }
  }
  return found;
}

/** `adb devices` output → the serials in state `device`. */
function connectedSerials(adbDevicesOutput) {
  return String(adbDevicesOutput || '')
    .split(/\r?\n/)
    .map(line => line.trim().split(/\s+/))
    .filter(([serial, state]) => serial && state === 'device')
    .map(([serial]) => serial);
}

/**
 * The phone a change reaches: the serial it names, else the one connected
 * device, else the registry's adb handset (deviceFor's safe default). An
 * emulator is nobody's shared phone and needs no claim.
 *
 * @returns {object|null} a claim-lib DEVICES entry, or null for an emulator
 */
function targetDevice(change, connected = []) {
  if (change.emulator) {
    return null;
  }
  const serial = change.serial || (connected.length === 1 ? connected[0] : '');
  if (/^emulator-\d+$/.test(serial)) {
    return null;
  }
  return deviceFor(serial);
}

const OVERRIDE_HINT =
  'Emergency only: the owner can start Claude Code with FORGE_ADB_GUARD=off ' +
  'in its environment (every command it lets through is logged).';

/**
 * Allow or refuse one phone-changing command.
 *
 * "Mine" is a claim posted from this session: every claim records the
 * session id (`claude --resume <id>`), including a drain's `--holder` claim,
 * and a nested drain shares its parent's id. So the hook keeps SESSIONS
 * apart; two drains inside one session are kept apart by the race rule
 * (`losesRaceTo`), as before.
 *
 * @param read `{ claims, errors }` from queue-lib readDeviceClaims
 * @param device a claim-lib DEVICES entry
 * @param sessionIds this session's ids (hook payload, environment)
 * @returns `{ allow: true }` or `{ allow: false, reason, message }`
 */
function decide(read, device, sessionIds) {
  const ids = (sessionIds || []).filter(Boolean);
  const mine = c => Boolean(c.sessionId) && ids.includes(c.sessionId);
  const claimCmd = `wip claim <repo>#<n> --device ${device.key}`;
  if (!ids.length) {
    return {
      allow: false,
      reason: 'anonymous',
      message:
        `Refused: this adb command changes the ${device.label}, and this session ` +
        `has no session id to match a device claim against. ${OVERRIDE_HINT}`,
    };
  }
  const verdict = deviceClaimVerdict(read, device.key, mine);
  if (verdict.reason === 'unreadable') {
    return {
      allow: false,
      reason: 'unreadable',
      message:
        `Refused: this adb command changes the ${device.label}, and the device ` +
        'claims could not be read, so another session may be on it right now ' +
        `(${verdict.errors.join(
          '; '
        )}). Re-run in a minute; do not drive the ` +
        `phone another way. ${OVERRIDE_HINT}`,
    };
  }
  if (verdict.reason === 'held') {
    const h = verdict.holder;
    const idle = h.idleMinutes === null ? '?' : `${Math.round(h.idleMinutes)}m`;
    return {
      allow: false,
      reason: 'held',
      message:
        `Refused: the ${device.label} is held by ${h.heldBy} (${h.testId}, ` +
        `last touch ${idle} ago${
          h.waitingOnHuman ? `, waiting on ${h.waitingOn}` : ''
        }). Do not drive it. ${
          h.sessionId ? `Holder: claude --resume ${h.sessionId}. ` : ''
        }Queue your test behind it as a device-test issue (dtq enqueue) and let ` +
        `the drain run it. Only if the owner says its drain is gone: ` +
        `${claimCmd} --force.`,
    };
  }
  const holder = deviceHolder((read && read.claims) || [], device);
  if (holder && mine(holder)) {
    return { allow: true };
  }
  return {
    allow: false,
    reason: 'unclaimed',
    message:
      `Refused: this adb command changes the ${device.label}, and this session ` +
      'holds no live claim on it. A phone is only yours once the claim is on ' +
      `the record: ${claimCmd} (a drain adds --holder drain-<hex>), then re-read ` +
      '`dtq` and run this again. Read-only adb (devices, logcat, dumpsys, ' +
      'screencap, uiautomator dump, getprop) needs no claim.',
  };
}

module.exports = {
  MAY_TOUCH_A_PHONE,
  phoneChanges,
  connectedSerials,
  targetDevice,
  decide,

  // for tests
  segments,
  stripDataBlocks,
};
