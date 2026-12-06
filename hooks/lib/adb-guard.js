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
// (deviceHolder), read through queue-lib readDeviceClaims,
// the same read `dtq` and `wip claim --device` make. This file only adds the
// two things the hook needs on top: a command classifier, and "which claims
// are this session's".

'use strict';

const {
  deviceFor,
  deviceHolder,
  describeDeviceClaim,
} = require('../../skills/device-test/scripts/claim-lib.js');
const { stripHeredocBodies } = require('./merge-gate.js');
const { isMine } = require('../../tools/work-claim/lib/claim.js');

/** Cheap pre-check run on EVERY shell command: anything that cannot reach a
 *  phone skips the classifier entirely. */
const MAY_TOUCH_A_PHONE = /adb|tap-label|maestro/i;

/** adb sub-commands that only read. Anything else (install, uninstall, push,
 *  reboot, root, emu, sideload, reverse, kill-server, disconnect, an unknown
 *  one, or none at all as in `xargs adb`) changes the phone or another
 *  session's link to it. */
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
  'start-server',
  'features',
  'host-features',
  'jdwp',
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

/** `dumpsys battery unplug`, `dumpsys deviceidle force-idle` and the like
 *  change the phone; any of these words makes a dumpsys call a change. */
const DUMPSYS_SETTERS = new Set([
  'set',
  'unplug',
  'reset',
  'force-idle',
  'force-inactive',
  'unforce',
  'step',
  'enable',
  'disable',
  'whitelist',
]);

/** On-device commands that read only with this first argument and nothing
 *  else that changes state (`wm size` reads, `wm size 100x100` sets). */
const READ_ONLY_VERB = {
  settings: { verbs: new Set(['get', 'list']) },
  pm: { verbs: new Set(['list', 'path', 'dump']) },
  uiautomator: { verbs: new Set(['dump']) },
  wm: { verbs: new Set(['size', 'density']), noMoreArgs: true },
};

/** A unquoted redirect, kept as its own token: on the host it ends adb's
 *  arguments, on the phone it writes a file. */
const REDIRECT = '\u0000>';

/** Words that may stand before a program and still leave it in command
 *  position: `sudo adb`, `xargs -n1 adb`, `timeout 10 adb`, `do adb`. */
const PREFIXES = new Set([
  'sudo',
  'xargs',
  'timeout',
  'exec',
  'command',
  'nohup',
  'nice',
  'stdbuf',
  'if',
  'elif',
  'while',
  'until',
  '!',
  'time',
  'env',
  'do',
  'then',
  'else',
  'call',
  'start-process',
]);

/** Shells whose `-c` / `/c` / `-Command` argument is itself a command line. */
const SHELLS = /^(bash|sh|zsh|dash|cmd|powershell|pwsh)(\.exe)?$/;
const SHELL_FLAGS = /^(-[a-z]*c|\/c|\/k|-c(o(m(m(a(n(d)?)?)?)?)?)?)$/i;

/** Interpreters whose code argument may call adb itself. */
const INTERPRETERS = /^(node|python3?|py|perl|ruby|deno|bun)(\.exe)?$/;
const CODE_FLAGS = /^(-e|-c|-p|-E|--eval|--print)$/;

/** stdin handed to a shell or interpreter: `bash <<EOF`, `sh <<< "…"`,
 *  `echo … | bash`, `python - <<EOF`. */
const FEEDS_A_SHELL =
  /\b(bash|sh|zsh|dash|pwsh|powershell|cmd|node|python3?|py|perl|ruby)(\.exe)?\b[^\n|;&]*<<|\|\s*(bash|sh|zsh|dash|pwsh|powershell|cmd|node|python3?|py|perl|ruby)(\.exe)?\b/i;

/** A script that drives the phone itself, so running it is a tap. */
const DRIVING_SCRIPT = /(^|[\\/])tap-label(\.js)?$/i;

/**
 * Blank heredoc and PowerShell here-string bodies: they are data (a commit
 * message, a PR body, a file being written), never commands. Without this the
 * commit that documents `adb shell input` would be refused. Heredocs go
 * through merge-gate's stripHeredocBodies; PowerShell here-strings are added.
 */
function stripDataBlocks(text) {
  return stripHeredocBodies(text)
    .replace(/@'\r?\n[\s\S]*?\r?\n'@/g, "@''@")
    .replace(/@"\r?\n[\s\S]*?\r?\n"@/g, '@""@');
}

/**
 * Split a shell command into segments of words. Quotes group (and are
 * removed); `;` `|` `&` `&&` `||` newlines, parentheses and braces end a
 * segment; a `#` starting a word comments out the rest of the line; an
 * unquoted `>` or `<` becomes the REDIRECT token. Good enough for Bash and
 * PowerShell alike: PowerShell's `&` call operator simply starts a new
 * segment whose first word is the program.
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
    } else if (ch === '$' && (text[i + 1] === '{' || text[i + 1] === '(')) {
      // ${VAR} and $( … ) stay one word; substitutions() reads $( … ) bodies.
      const [open, close] = text[i + 1] === '{' ? ['{', '}'] : ['(', ')'];
      let depth = 0;
      let j = i + 1;
      for (; j < text.length; j++) {
        if (text[j] === open) {
          depth++;
        } else if (text[j] === close && --depth === 0) {
          break;
        }
      }
      word += text.slice(i, j + 1);
      inWord = true;
      i = j;
    } else if (ch === '#' && !inWord) {
      const eol = text.indexOf('\n', i);
      i = eol === -1 ? text.length : eol - 1;
    } else if (ch === '\\' && text[i + 1] === '\n') {
      i++; // line continuation
    } else if (/[;|&\n(){}`]/.test(ch)) {
      endSegment();
    } else if (ch === '>' || ch === '<') {
      endWord();
      words.push(REDIRECT);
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
const isAdb = word => /^adb(\.exe)?$/.test(base(word));
const clearsLogcat = args => args.includes('-c') || args.includes('--clear');

/** `$ADB`, `${ADB}`, `$env:ADB`: adb named through a variable. */
const isAdbVariable = word => /^\$(\{?|env:)\w*adb\w*\}?$/i.test(word);
const isAssignment = word => /^[A-Za-z_]\w*=/.test(word);

/** Is word `i` of the segment in command position (not an argument)? */
function inCommandPosition(seg, i) {
  return seg
    .slice(0, i)
    .every(
      w =>
        isAssignment(w) ||
        PREFIXES.has(w.toLowerCase()) ||
        /^-/.test(w) ||
        /^\d+[smh]?$/.test(w)
    );
}

/** Does a command run on the phone (`adb shell <these words>`) change it? */
function changesOnDevice(words) {
  // `adb shell` alone is an interactive shell: anything can follow.
  if (!words.length) {
    return true;
  }
  return segments(words.join(' ')).some(seg => {
    if (seg.includes(REDIRECT)) {
      return true; // writes a file on the phone
    }
    const [cmd, verb] = seg;
    const name = base(cmd);
    if ((name === 'sh' && seg[1] === '-c') || name === 'run-as') {
      return changesOnDevice(seg.slice(2));
    }
    if (name === 'dumpsys') {
      return seg.some(w => DUMPSYS_SETTERS.has(w));
    }
    if (name === 'logcat') {
      return clearsLogcat(seg);
    }
    const rule = READ_ONLY_VERB[name];
    if (rule) {
      return !rule.verbs.has(verb) || (rule.noMoreArgs && seg.length > 2);
    }
    return !READ_ONLY_ON_DEVICE.has(name);
  });
}

/** One adb invocation's verdict: does it change the phone, and which serial
 *  does it name (null when it names none). */
function adbInvocation(allArgs, assigned) {
  const cut = allArgs.indexOf(REDIRECT);
  const args = cut === -1 ? allArgs : allArgs.slice(0, cut);
  let serial = null;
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
  if (sub === 'logcat') {
    changes = clearsLogcat(args);
  } else if (READ_ONLY_ADB.has(sub) || sub.startsWith('wait-for-')) {
    changes = false;
  } else if (sub === 'shell' || sub === 'exec-out') {
    let rest = args.slice(i + 1);
    while (rest.length && /^-[a-zA-Z]+$/.test(rest[0])) {
      rest = rest.slice(1); // shell's own -t / -T / -x / -n
    }
    changes = changesOnDevice(rest);
  } else {
    changes = true; // including no sub-command at all (`xargs adb`)
  }

  // A named serial wins over -e: only `adb -e` alone means the emulator.
  return {
    changes,
    serial: serial || assigned || null,
    emulator: emulator && !serial,
  };
}

const change = (serial, what) => ({
  changes: true,
  serial: serial || null,
  emulator: false,
  what,
});

/** The phone changes one segment makes, recursing into `bash -c '…'`,
 *  `cmd /c "…"`, `powershell -Command "…"` and interpreter code. */
function segmentChanges(seg, env, depth) {
  const found = [];

  // ANDROID_SERIAL counts only as a prefix assignment, never as an argument.
  const prefix = seg.slice(
    0,
    seg.findIndex(w => !isAssignment(w))
  );
  const assigned =
    (prefix.find(w => w.startsWith('ANDROID_SERIAL=')) || '').slice(15) ||
    env.ANDROID_SERIAL;
  seg.forEach((word, i) => {
    if (!inCommandPosition(seg, i)) {
      return;
    }
    const name = base(word);
    const rest = seg.slice(i + 1);
    const what = seg.slice(i).join(' ');
    if (isAdb(word) || isAdbVariable(word)) {
      const call = adbInvocation(rest, assigned);
      if (call.changes) {
        found.push({ ...call, what });
      }
    } else if (SHELLS.test(name) && depth < 4) {
      const at = rest.findIndex(w => SHELL_FLAGS.test(w));
      if (at !== -1) {
        // eslint-disable-next-line no-use-before-define
        found.push(...changesIn(rest.slice(at + 1).join(' '), env, depth + 1));
      }
    } else if (INTERPRETERS.test(name)) {
      const at = rest.findIndex(w => CODE_FLAGS.test(w));
      const code = at === -1 ? '' : rest[at + 1] || '';
      if (/\badb\b/i.test(code)) {
        // Code that mentions adb is read for its quoted literals; when none
        // reads as a change it still fails closed: the call may be built in
        // a way no shell parser can see (`['adb', 'shell', 'input']`).
        const literals = [
          ...code.matchAll(/(['"`])([^'"`]*\badb\b[^'"`]*)\1/gi),
        ].map(m => m[2]);
        const inner = literals.flatMap(l =>
          // eslint-disable-next-line no-use-before-define
          changesIn(l, env, depth + 1)
        );
        found.push(...(inner.length ? inner : [change(assigned, what)]));
      } else if (
        rest.some(w => DRIVING_SCRIPT.test(w)) &&
        !rest.includes('--check')
      ) {
        const script = rest.find(w => DRIVING_SCRIPT.test(w));
        if (!rest.includes('--dry-run')) {
          const at2 = rest.indexOf('--device');
          found.push(
            change(
              (at2 !== -1 && rest[at2 + 1]) || assigned,
              `${name} ${script}`
            )
          );
        }
      }
    } else if (DRIVING_SCRIPT.test(word) && !rest.includes('--dry-run')) {
      const at = rest.indexOf('--device');
      found.push(change((at !== -1 && rest[at + 1]) || assigned, what));
    } else if (
      name === 'maestro' &&
      rest[0] === 'test' &&
      !rest.includes('--help')
    ) {
      found.push(change(assigned, what));
    }
  });
  return found;
}

function changesIn(text, env, depth) {
  const pieces = [text, ...substitutions(text)];
  return pieces.flatMap(piece =>
    segments(piece).flatMap(seg => segmentChanges(seg, env, depth))
  );
}

/**
 * Every phone-changing call in a shell command, with the serial it names.
 *
 * It stops honest mistakes, not deliberate evasion: adb reached through an
 * obfuscated name or from inside an arbitrary script is not seen.
 *
 * @returns {{ serial: string|null, emulator: boolean, what: string }[]}
 *   empty when the command changes no phone
 */
function phoneChanges(command, env = {}) {
  if (typeof command !== 'string' || !MAY_TOUCH_A_PHONE.test(command)) {
    return [];
  }
  const found = changesIn(stripDataBlocks(command), env, 0);

  // A heredoc, here-string or pipe INTO a shell or interpreter is a script,
  // not data: read it unstripped, and read every quoted string in it that
  // names adb as a command line of its own (`echo "adb …" | sh`).
  if (FEEDS_A_SHELL.test(command)) {
    const quoted = [...command.matchAll(/(['"])([^'"]*adb[^'"]*)\1/gi)].map(
      m => m[2]
    );
    for (const text of [command, ...quoted]) {
      found.push(...changesIn(text, env, 0));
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

  // wip's own ownership rule, asked once per id this session goes by.
  const mine = c => ids.some(sessionId => isMine(c, { sessionId }));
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
  const errors = (read && read.errors) || [];
  if (errors.length) {
    return {
      allow: false,
      reason: 'unreadable',
      message:
        `Refused: this adb command changes the ${device.label}, and the device ` +
        'claims could not be read, so another session may be on it right now ' +
        `(${errors.join('; ')}). Re-run in a minute; do not drive the ` +
        `phone another way. ${OVERRIDE_HINT}`,
    };
  }

  // The race rule, not just "anyone else holds it": the EARLIEST live claim
  // on the phone is its holder (claim-lib deviceHolder, the verdict
  // losesRaceTo gives), so a rival's later losing claim never locks out the
  // session that claimed first.
  const holder = deviceHolder(read.claims || [], device);
  if (holder && mine(holder)) {
    return { allow: true };
  }
  if (holder) {
    // The board's own line for the holder, so a refusal and `dtq` agree.
    return {
      allow: false,
      reason: 'held',
      message:
        `Refused: ${describeDeviceClaim(device, holder).replace(
          /^🔒 /,
          ''
        )}. ` +
        `Do not drive it. ${
          holder.sessionId
            ? `Holder: claude --resume ${holder.sessionId}. `
            : ''
        }Queue your test behind it as a device-test issue (dtq enqueue) and let ` +
        `the drain run it. Only if the owner says its drain is gone: ` +
        `${claimCmd} --force.`,
    };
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
  phoneChanges,
  connectedSerials,
  targetDevice,
  decide,

  // for tests
  segments,
  stripDataBlocks,
};
