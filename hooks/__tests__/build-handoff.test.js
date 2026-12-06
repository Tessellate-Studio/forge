const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { triggerOf, handoff, HEADING } = require('../lib/build-handoff');

const HOOKS_DIR = path.join(__dirname, '..');
const ROOT = path.join(HOOKS_DIR, '..');

const skill = name => ({
  hook_event_name: 'PostToolUse',
  tool_name: 'Skill',
  tool_input: { skill: name },
});
const prompt = text => ({ hook_event_name: 'UserPromptSubmit', prompt: text });

describe('which payloads call for the handoff', () => {
  it.each([
    [
      { hook_event_name: 'PostToolUse', tool_name: 'ExitPlanMode' },
      'plan-mode',
    ],
    [skill('forge:plan'), 'plan'],
    [skill('plan'), 'plan'],
    [skill('anthropic-skills:deep-research'), 'research'],
    [skill('research'), 'research'],
    [prompt('/forge:plan the new onboarding'), 'plan'],
    [prompt('  /plan'), 'plan'],
    [prompt('/research offline sync options'), 'research'],
    [prompt('/deep-research x'), 'research'],
  ])('%j → %s', (payload, kind) => {
    expect(triggerOf(payload)).toBe(kind);
  });

  it.each([
    [skill('forge:build-feature')],
    [skill('forge:roadmap-pulse')],
    [skill('planner')],
    [prompt('can you plan this?')],
    [prompt('/planning')],
    [prompt('/forge:build-feature')],
    [{ hook_event_name: 'PostToolUse', tool_name: 'Bash' }],
    [null],
    [{}],
  ])('%j → nothing', payload => {
    expect(triggerOf(payload)).toBeNull();
  });
});

describe('the handoff text', () => {
  it('names build-feature and the standard, for every kind', () => {
    for (const kind of ['plan-mode', 'plan', 'research']) {
      const text = handoff(kind);
      expect(text).toMatch(/forge:build-feature/);
      expect(text).toContain(`"${HEADING}"`);
    }
  });

  it('names a heading that exists in workflows.md', () => {
    const workflows = fs.readFileSync(
      path.join(ROOT, 'standards', 'workflows.md'),
      'utf8'
    );
    expect(workflows).toContain(`## ${HEADING}`);
  });

  it('is empty for an unknown kind', () => {
    expect(handoff('nope')).toBe('');
  });
});

describe('the hook', () => {
  const run = (payload, env = {}) =>
    execFileSync(
      process.execPath,
      [path.join(HOOKS_DIR, 'build-handoff.mjs')],
      {
        input: JSON.stringify(payload),
        env: { ...process.env, ...env },
        encoding: 'utf8',
      }
    );

  it('adds the handoff on ExitPlanMode as PostToolUse context', () => {
    const out = JSON.parse(
      run({ hook_event_name: 'PostToolUse', tool_name: 'ExitPlanMode' })
    );
    expect(out.hookSpecificOutput.hookEventName).toBe('PostToolUse');
    expect(out.hookSpecificOutput.additionalContext).toBe(handoff('plan-mode'));
  });

  it('adds it on a typed /forge:plan as UserPromptSubmit context', () => {
    const out = JSON.parse(run(prompt('/forge:plan x')));
    expect(out.hookSpecificOutput.hookEventName).toBe('UserPromptSubmit');
    expect(out.hookSpecificOutput.additionalContext).toBe(handoff('plan'));
  });

  it('says nothing for an unrelated tool, or when switched off', () => {
    expect(run(skill('forge:build-feature')).trim()).toBe('');
    expect(
      run(skill('forge:plan'), { FORGE_BUILD_HANDOFF_DISABLE: '1' }).trim()
    ).toBe('');
  });

  it('is registered for ExitPlanMode, Skill and UserPromptSubmit', () => {
    const hooks = JSON.parse(
      fs.readFileSync(path.join(HOOKS_DIR, 'hooks.json'), 'utf8')
    ).hooks;
    const cmdsFor = (event, match) =>
      (hooks[event] || [])
        .filter(e => match(e.matcher))
        .flatMap(e => e.hooks.map(h => h.command));
    const has = cmds => cmds.some(c => c.includes('hooks/build-handoff.mjs'));
    expect(
      has(cmdsFor('PostToolUse', m => /\bExitPlanMode\b/.test(m || '')))
    ).toBe(true);
    expect(has(cmdsFor('PostToolUse', m => /\bSkill\b/.test(m || '')))).toBe(
      true
    );
    expect(has(cmdsFor('UserPromptSubmit', () => true))).toBe(true);
  });
});
