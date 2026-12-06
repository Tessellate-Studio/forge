const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { readFiling, judge } = require('../lib/issue-filing');

const HOOKS_DIR = path.join(__dirname, '..');

describe('reading what a command files (forge#189)', () => {
  it.each([
    [
      'gh issue create -R Tessellate-Studio/alate --title "x" --label "🟡 P2" -l mobile',
      { repo: 'Tessellate-Studio/alate', labels: ['🟡 P2', 'mobile'] },
    ],
    [
      "gh issue create --repo loom --label 'P1,api' --body x",
      { repo: 'loom', labels: ['P1', 'api'] },
    ],
    ['cd x && gh issue create --title y', { repo: null, labels: [] }],
    [
      'gh api repos/o/alate/issues -f title=x -f "labels[]=P2" -f labels[]=mobile',
      { repo: 'o/alate', labels: ['P2', 'mobile'] },
    ],
  ])('%s', (command, want) => {
    expect(readFiling(command)).toMatchObject(want);
  });

  it.each([
    ['gh issue list -R Tessellate-Studio/alate'],
    ['gh issue comment 3 -R Tessellate-Studio/alate --body x'],
    ['gh api repos/o/alate/issues/12/comments -f body=x'],
    ['gh api repos/o/alate/issues'],
    ['wi new --repo alate --title x'],
    ['echo "gh issue create"x'],
  ])('%s files nothing', command => {
    expect(readFiling(command)).toBeNull();
  });
});

describe('the verdict', () => {
  it('refuses an alate issue with no area, and names wi new with --area', () => {
    const v = judge('gh issue create -R Tessellate-Studio/alate -t x -l P2');
    expect(v.allow).toBe(false);
    expect(v.reason).toMatch(/needs an area label, one of: mobile/);
    expect(v.reason).toMatch(/wi new --repo alate .*--area/);
  });

  it('refuses one with no priority anywhere', () => {
    const v = judge('gh issue create -R Tessellate-Studio/forge -t x -l bug');
    expect(v.allow).toBe(false);
    expect(v.reason).toMatch(/priority label P0–P3/);
    expect(v.reason).not.toMatch(/--area/);
  });

  it('allows one that carries what the rule asks', () => {
    expect(
      judge(
        'gh issue create -R Tessellate-Studio/alate -t x -l "🔴 P1" -l backend'
      ).allow
    ).toBe(true);
    expect(
      judge('gh issue create -R Tessellate-Studio/forge -t x -l P3').allow
    ).toBe(true);
  });

  it("reads the checkout's repo when the command names none", () => {
    expect(
      judge('gh issue create -t x -l P2', () => 'Tessellate-Studio/loom').allow
    ).toBe(false);
    expect(judge('gh issue create -t x -l P2', () => null).allow).toBe(true);
  });

  it('checks only Tessellate-Studio repos; a bare name takes the checkout owner', () => {
    expect(judge('gh issue create -R someone/alate -t x').allow).toBe(true);
    expect(
      judge(
        'gh issue create -R alate -t x -l P2',
        () => 'Tessellate-Studio/forge'
      ).allow
    ).toBe(false);
    expect(
      judge('gh issue create -R alate -t x -l P2', () => 'someone/forge').allow
    ).toBe(true);
  });

  it('allows what it cannot read: a REST payload from a file', () => {
    expect(
      judge('gh api repos/Tessellate-Studio/alate/issues --input body.json')
        .allow
    ).toBe(true);
  });
});

describe('the hook', () => {
  const run = (command, env = {}) =>
    execFileSync(process.execPath, [path.join(HOOKS_DIR, 'issue-filing.mjs')], {
      input: JSON.stringify({ tool_name: 'Bash', tool_input: { command } }),
      env: { ...process.env, ...env },
      encoding: 'utf8',
    });

  it('denies a short filing as PreToolUse', () => {
    const out = JSON.parse(
      run('gh issue create -R Tessellate-Studio/alate -t x -l P2')
    );
    expect(out.hookSpecificOutput.permissionDecision).toBe('deny');
  });

  it('says nothing for a filing that passes, or when switched off', () => {
    expect(
      run('gh issue create -R Tessellate-Studio/alate -t x -l P2 -l mobile')
    ).toBe('');
    expect(
      run('gh issue create -R Tessellate-Studio/alate -t x', {
        FORGE_ISSUE_FILING_DISABLE: '1',
      })
    ).toBe('');
  });

  it('is registered on Bash and PowerShell', () => {
    const hooks = JSON.parse(
      fs.readFileSync(path.join(HOOKS_DIR, 'hooks.json'), 'utf8')
    ).hooks;
    const entry = hooks.PreToolUse.find(e =>
      e.hooks.some(h => h.command.includes('hooks/issue-filing.mjs'))
    );
    expect(entry.matcher).toMatch(/Bash/);
    expect(entry.matcher).toMatch(/PowerShell/);
  });
});
