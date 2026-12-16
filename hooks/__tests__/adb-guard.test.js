// The adb guard (forge#237): a session may change a phone over adb only while
// it holds a live device claim on it. Classifier first, then the decision on
// real parsed claims (the same claimBody/parseClaim round trip claim-lib's
// tests use), then the hook entry point end to end.

const { execFileSync } = require('child_process');
const path = require('path');

const {
  phoneChanges,
  connectedSerials,
  targetDevice,
  decide,
} = require('../lib/adb-guard');
const { deviceFor } = require('../../skills/device-test/scripts/claim-lib');
const { claimBody, parseClaim } = require('../../tools/work-claim/lib/claim');

const changes = cmd => phoneChanges(cmd).length > 0;

describe('which commands change a phone', () => {
  it.each([
    'adb shell input tap 540 1200',
    'adb -s 804KPSL1724518 shell input text hello',
    'adb shell "input keyevent 4"',
    'adb shell pm clear com.tessellate.alate.preview',
    'adb shell am start -a android.intent.action.SEND -t text/plain',
    'adb shell am force-stop com.tessellate.alate',
    'adb shell monkey -p com.tessellate.alate 1',
    'adb install -r app.apk',
    'adb uninstall com.tessellate.alate',
    'adb shell settings put global airplane_mode_on 1',
    'adb shell svc wifi disable',
    'adb shell cmd connectivity airplane-mode enable',
    'adb shell',
    'adb reboot',
    'adb push seed.json /sdcard/',
    'adb shell sh -c "input tap 1 2"',
    'adb shell run-as com.tessellate.alate rm -rf files',
    'adb shell "dumpsys window | grep x; input tap 1 2"',
    'node skills/device-test/scripts/tap-label.js "Re-check"',
    'node "${CLAUDE_PLUGIN_ROOT}/skills/device-test/scripts/tap-label.js" "Bought it" --allow-destructive',
    'maestro test flow.yaml',
  ])('changes: %s', cmd => {
    expect(changes(cmd)).toBe(true);
  });

  it.each([
    'adb devices',
    'adb logcat -d | grep -c "FATAL EXCEPTION"',
    'adb shell dumpsys package com.tessellate.alate | grep versionName',
    'adb exec-out screencap -p > shot.png',
    'adb shell screencap -p /sdcard/s.png',
    'adb shell uiautomator dump /sdcard/ui.xml',
    'adb shell getprop ro.build.version.release',
    'adb shell pidof com.tessellate.alate',
    'adb shell settings get global airplane_mode_on',
    'adb shell pm list packages',
    'adb pull /sdcard/ui.xml',
    'adb wait-for-device',
    'adb -s 804KPSL1724518 shell "dumpsys activity activities | grep mResumedActivity"',
    'node tap-label.js "Re-check" --dry-run',
    'git log --grep adb',
    'echo "adb shell input tap 1 2"',
    'gh api repos/x/y/issues -f body="run adb shell pm clear first"',
  ])('reads only: %s', cmd => {
    expect(changes(cmd)).toBe(false);
  });

  it('reads a chained command: one mutating part is enough', () => {
    expect(changes('adb devices && adb shell input tap 1 2')).toBe(true);
    expect(changes('adb devices; adb shell input tap 1 2')).toBe(true);
    expect(changes('adb logcat -d || adb shell pm clear x')).toBe(true);
  });

  it('sees inside $( ) and backticks, even inside double quotes', () => {
    expect(changes('x="$(adb shell input tap 1 2)"')).toBe(true);
    expect(changes('x=`adb shell input tap 1 2`')).toBe(true);
    expect(
      changes(
        'cur="$(adb shell dumpsys activity activities | grep -o x | head -1)"'
      )
    ).toBe(false);
  });

  it('sees the drain helpers that wrap adb in a shell function', () => {
    expect(
      changes('tap()  { need_app || return 1; adb shell input tap "$1" "$2"; }')
    ).toBe(true);
  });

  it('reads PowerShell syntax', () => {
    expect(changes('& adb -s 804KPSL1724518 shell input tap 1 2')).toBe(true);
    expect(
      changes(
        "& 'C:\\platform-tools\\adb.exe' shell pm clear com.tessellate.alate"
      )
    ).toBe(true);
    expect(changes('adb.exe shell input tap 1 2; Start-Sleep 1')).toBe(true);
    expect(changes('& adb devices | Select-String device')).toBe(false);
  });

  it('ignores text in heredocs and PowerShell here-strings (commit messages, PR bodies)', () => {
    expect(
      changes(
        "git commit -F - <<'EOF'\nfix: refuse adb shell input without a claim\nEOF"
      )
    ).toBe(false);
    expect(
      changes("git commit -m @'\nrefuse adb shell pm clear without a claim\n'@")
    ).toBe(false);
  });

  it('reads the serial a command names', () => {
    expect(phoneChanges('adb -s ABC shell input tap 1 2')[0].serial).toBe(
      'ABC'
    );
    expect(
      phoneChanges('ANDROID_SERIAL=XYZ adb shell input tap 1 2')[0].serial
    ).toBe('XYZ');
    expect(
      phoneChanges('node tap-label.js "Done" --device QQQ')[0].serial
    ).toBe('QQQ');
    expect(phoneChanges('adb shell input tap 1 2')[0].serial).toBeNull();
  });
});

describe('the adversarial review (forge#237)', () => {
  it.each([
    "bash -c 'adb shell input tap 1 1'",
    'cmd /c "adb shell input tap 1 1"',
    'powershell -c "adb shell input tap 1 1"',
    'pwsh -Command "adb shell pm clear com.x"',
    "node -e \"require('child_process').execSync('adb shell input tap 1 1')\"",
    'python -c "import os; os.system(\'adb shell pm clear com.x\')"',
    "python -c \"import subprocess; subprocess.run(['adb', 'shell', 'input'])\"",
    'echo "shell input tap 1 1" | xargs adb',
    '"$ADB" shell input tap 1 1',
    'adb shell wm size 100x100',
    'adb shell wm density 120',
    'adb kill-server',
    'adb disconnect',
    'adb reverse tcp:8081 tcp:8081',
    'adb logcat -c',
    'adb shell logcat -c',
    'adb shell "echo 0 > /sdcard/x"',
  ])('changes: %s', cmd => {
    expect(changes(cmd)).toBe(true);
  });

  it.each([
    "bash -c 'adb devices'",
    'grep -rn adb hooks/',
    'rg -n "adb" .',
    'Select-String -Pattern adb -Path x',
    'cat skills/device-test/scripts/tap-label.js',
    'git add skills/device-test/scripts/tap-label.js',
    'node --check skills/device-test/scripts/tap-label.js',
    'echo run adb shell input tap',
    'maestro test --help',
    'adb devices # then adb shell input tap 1 2',
    'adb logcat -d 2>&1 | tail -5',
    'adb exec-out screencap -p > shot.png',
  ])('reads only: %s', cmd => {
    expect(changes(cmd)).toBe(false);
  });

  it.each([
    'if adb shell pm clear com.x; then echo ok; fi',
    "bash -lc 'adb shell input tap 540 1200'",
    "bash <<'EOF'\nadb shell pm clear com.tessellate.alate\nEOF",
    'echo "adb shell input tap 1 2" | sh',
    'bash <<< "adb shell input tap 1 2"',
    '"$ADB_BIN" shell input tap 1 1',
    'adb shell dumpsys deviceidle force-idle',
    'adb shell dumpsys battery unplug',
  ])('code review: changes: %s', cmd => {
    expect(changes(cmd)).toBe(true);
  });

  it('keeps ${VAR} in one word: a variable serial reads as a serial', () => {
    expect(changes('adb -s ${SERIAL} shell dumpsys window')).toBe(false);
    expect(phoneChanges('adb -s ${EMU} shell input tap 1 1')[0].serial).toBe(
      '${EMU}'
    );
  });

  it('a named serial wins over -e', () => {
    const [c] = phoneChanges('adb -e -s 804KPSL1724518 shell input tap 1 1');
    expect(c.emulator).toBe(false);
    expect(targetDevice(c)).toBe(deviceFor('pixel'));
  });

  it('reads ANDROID_SERIAL only as a prefix assignment', () => {
    const [c] = phoneChanges(
      'adb shell input text ANDROID_SERIAL=emulator-5554'
    );
    expect(c.serial).toBeNull();
  });
});

describe('which phone a change reaches', () => {
  const pixel = deviceFor('pixel');

  it('maps the Pixel serial, an unnamed single device, and an unknown serial to the Pixel', () => {
    expect(targetDevice({ serial: '804KPSL1724518' })).toBe(pixel);
    expect(targetDevice({ serial: null }, ['804KPSL1724518'])).toBe(pixel);
    expect(targetDevice({ serial: null }, [])).toBe(pixel);
    expect(targetDevice({ serial: 'SOMETHINGNEW' })).toBe(pixel);
  });

  it('needs no claim for an emulator', () => {
    expect(targetDevice({ serial: 'emulator-5554' })).toBeNull();
    expect(targetDevice({ serial: null, emulator: true })).toBeNull();
    expect(targetDevice({ serial: null }, ['emulator-5554'])).toBeNull();
  });

  it('reads adb devices output', () => {
    expect(
      connectedSerials(
        'List of devices attached\n804KPSL1724518\tdevice\nX\toffline\n\n'
      )
    ).toEqual(['804KPSL1724518']);
  });
});

describe('whether this session may change the phone', () => {
  const NOW = Date.parse('2026-12-06T08:05:00Z');
  const minutesAgo = m => new Date(NOW - m * 60000).toISOString();
  beforeEach(() => jest.useFakeTimers().setSystemTime(NOW));
  afterEach(() => jest.useRealTimers());

  let nextId = 9000000000;
  const claim = (over = {}) => {
    const id = over.id || nextId++;
    const parsed = parseClaim({
      id,
      html_url: `https://github.com/Tessellate-Studio/alate/issues/2286#issuecomment-${id}`,
      body: claimBody({
        heldBy: over.heldBy || 'drain-f4a9',
        sessionId: over.sessionId || 'drain-session',
        host: 'spectre',
        worktree: null,
        branch: 'master',
        device: 'device' in over ? over.device : 'pixel',
        at: minutesAgo(over.age || 10),
        lastTouch: minutesAgo(over.idle === undefined ? 1 : over.idle),
        waitingOn: over.waitingOn,
        held: over.held,
      }),
    });
    return { ...parsed, testId: over.testId || 'alate#2286' };
  };
  const pixel = deviceFor('pixel');
  const read = claims => ({ claims, errors: [] });

  it('refuses when another session holds the phone, and names it', () => {
    const v = decide(read([claim()]), pixel, ['other-session']);
    expect(v.allow).toBe(false);
    expect(v.reason).toBe('held');
    expect(v.message).toMatch(/drain-f4a9/);
    expect(v.message).toMatch(/alate#2286/);
    expect(v.message).toMatch(/last touch 1m ago/);
    expect(v.message).toMatch(/wip claim <repo>#<n> --device pixel/);
  });

  it('refuses while the holder is waiting on a human: that claim still holds', () => {
    const v = decide(
      read([claim({ waitingOn: 'human — sign in', idle: 40 })]),
      pixel,
      ['other-session']
    );
    expect(v.allow).toBe(false);
    expect(v.reason).toBe('held');
    expect(v.message).toMatch(/waiting on human/);
  });

  it('refuses a silent drain claim too: silence is not release (forge#233)', () => {
    const v = decide(read([claim({ idle: 90 })]), pixel, ['other-session']);
    expect(v.reason).toBe('held');
  });

  it('allows the session that holds the claim, a drain --holder claim included', () => {
    expect(decide(read([claim()]), pixel, ['drain-session'])).toEqual({
      allow: true,
    });
  });

  it('matches on either session id the hook knows', () => {
    expect(
      decide(read([claim()]), pixel, [undefined, 'drain-session']).allow
    ).toBe(true);
  });

  it('refuses a free phone nobody has claimed: free is not mine (the 2026-12-06 incident)', () => {
    const v = decide(read([]), pixel, ['other-session']);
    expect(v.allow).toBe(false);
    expect(v.reason).toBe('unclaimed');
    expect(v.message).toMatch(/--device pixel/);
  });

  it('refuses once my claim is released', () => {
    const v = decide(read([claim({ sessionId: 'me', held: false })]), pixel, [
      'me',
    ]);
    expect(v.reason).toBe('unclaimed');
  });

  it('refuses my later claim when a rival claimed the phone first (race rule)', () => {
    const v = decide(
      read([
        claim({ id: 1, heldBy: 'drain-aaaa' }),
        claim({ id: 2, heldBy: 'drain-bbbb', sessionId: 'me' }),
      ]),
      pixel,
      ['me']
    );
    expect(v.reason).toBe('held');
    expect(v.message).toMatch(/drain-aaaa/);
  });

  it('allows the session that claimed first while a rival claim posted later stands', () => {
    const v = decide(
      read([
        claim({ id: 1, heldBy: 'drain-aaaa', sessionId: 'me' }),
        claim({ id: 2, heldBy: 'drain-bbbb' }),
      ]),
      pixel,
      ['me']
    );
    expect(v.allow).toBe(true);
  });

  it('a claim with no Device line by a non-drain does not hold the phone', () => {
    const v = decide(
      read([claim({ device: null, heldBy: 'fix/x (me)', sessionId: 'me' })]),
      pixel,
      ['me']
    );
    expect(v.reason).toBe('unclaimed');
  });

  it('fails closed when the claims cannot be read', () => {
    const v = decide(
      { claims: [claim({ sessionId: 'me' })], errors: ['alate: HTTP 502'] },
      pixel,
      ['me']
    );
    expect(v.allow).toBe(false);
    expect(v.reason).toBe('unreadable');
    expect(v.message).toMatch(/HTTP 502/);
    expect(v.message).toMatch(/FORGE_ADB_GUARD=off/);
  });

  it('refuses a session with no id to match', () => {
    expect(decide(read([claim()]), pixel, [null, undefined]).reason).toBe(
      'anonymous'
    );
  });
});

describe('the hook entry point', () => {
  const HOOK = path.join(__dirname, '..', 'adb-guard.mjs');
  const run = (payload, env = {}) =>
    execFileSync(process.execPath, [HOOK], {
      input: typeof payload === 'string' ? payload : JSON.stringify(payload),
      encoding: 'utf8',
      env: { ...process.env, ...env },
    });

  it('passes a non-adb command with no output', () => {
    expect(
      run({ tool_name: 'Bash', tool_input: { command: 'git status' } })
    ).toBe('');
  });

  it('passes read-only adb with no output', () => {
    expect(
      run({ tool_name: 'Bash', tool_input: { command: 'adb devices' } })
    ).toBe('');
  });

  it('passes unreadable stdin and other tools', () => {
    expect(run('not json')).toBe('');
    expect(
      run({ tool_name: 'Read', tool_input: { command: 'adb shell input' } })
    ).toBe('');
  });

  it('lets a phone-changing command through only under the owner override', () => {
    const out = run(
      {
        tool_name: 'Bash',
        session_id: 'test',
        tool_input: { command: 'adb -s emulator-5554 shell input tap 1 2' },
      },
      {
        FORGE_ADB_GUARD: 'off',
        HOME: require('os').tmpdir(),
        USERPROFILE: require('os').tmpdir(),
      }
    );
    expect(out).toBe('');
  });

  // forge#254: inside the lease the hook answers from its cache, with no
  // GitHub read in line (a real read would find no claim for this session
  // and refuse), and starts one background refresh.
  it('answers from a leased read at once and marks one background refresh', () => {
    const home = require('fs').mkdtempSync(
      path.join(require('os').tmpdir(), 'lease-')
    );
    const { cacheFile } = require('../../tools/work-claim/lib/adb-guard-cache');
    const now = new Date().toISOString();
    const id = 9100000001;
    const mine = parseClaim({
      id,
      html_url: `https://github.com/Tessellate-Studio/alate/issues/2286#issuecomment-${id}`,
      body: claimBody({
        heldBy: 'drain-ab12',
        sessionId: 'lease-session',
        host: 'spectre',
        worktree: null,
        branch: 'master',
        device: 'pixel',
        at: now,
        lastTouch: now,
      }),
    });
    const file = cacheFile('lease-session', home);
    require('fs').mkdirSync(path.dirname(file), { recursive: true });
    require('fs').writeFileSync(
      file,
      JSON.stringify({
        at: Date.now() - 60_000,
        read: { claims: [{ ...mine, testId: 'alate#2286' }], errors: [] },
      })
    );
    const out = run(
      {
        tool_name: 'Bash',
        session_id: 'lease-session',
        tool_input: { command: 'adb -s 804KPSL1724518 shell input tap 1 2' },
      },
      {
        HOME: home,
        USERPROFILE: home,
        GH_TOKEN: 'invalid',
        GH_HOST: 'invalid.invalid',
      }
    );
    expect(out).toBe('');
    const {
      markerFile,
      readJson,
    } = require('../../tools/work-claim/lib/adb-guard-cache');
    expect(readJson(markerFile(file))).toEqual(expect.anything());

    // The background refresh cannot reach GitHub here, so it records a
    // failure, and the lease ends: the next call reads in line and refuses
    // (fail closed, forge#254 review).
    const deadline = Date.now() + 30_000;
    while (
      !(readJson(markerFile(file)) || {}).failedAt &&
      Date.now() < deadline
    ) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
    }
    expect(readJson(markerFile(file)).failedAt).toEqual(expect.any(Number));
    const after = run(
      {
        tool_name: 'Bash',
        session_id: 'lease-session',
        tool_input: { command: 'adb -s 804KPSL1724518 shell input tap 1 2' },
      },
      {
        HOME: home,
        USERPROFILE: home,
        GH_TOKEN: 'invalid',
        GH_HOST: 'invalid.invalid',
      }
    );
    expect(JSON.parse(after).hookSpecificOutput.permissionDecision).toBe(
      'deny'
    );
  }, 60_000);

  it('passes an emulator with no claim read', () => {
    expect(
      run({
        tool_name: 'PowerShell',
        session_id: 'test',
        tool_input: { command: 'adb -s emulator-5554 shell input tap 1 2' },
      })
    ).toBe('');
  });
});
