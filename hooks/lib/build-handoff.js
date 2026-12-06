/**
 * Plans and research lead into build-feature. Rule and reasons:
 * standards/workflows.md → "Plans and research lead into build-feature".
 *
 * A planning or research step used to end at "here is the doc", and the
 * session then built from the chat (or stopped), skipping build-feature's
 * acceptance criteria, TDD, verification and status update. The skill texts
 * say where to go next; this hook says it again at the three points where a
 * session enters planning or research, so the handoff does not depend on the
 * session remembering a line from a skill it loaded an hour ago.
 *
 * Points at the standard by heading and does not restate it.
 */

const HEADING = 'Plans and research lead into build-feature';

// Skill names (with or without a plugin prefix) that plan or research.
const PLAN_SKILL = /^(?:[\w-]+:)?plan$/i;
const RESEARCH_SKILL = /^(?:[\w-]+:)?(?:deep-)?research$/i;

// A typed slash command at the start of a prompt.
const PLAN_PROMPT = /^\s*\/(?:[\w-]+:)?plan\b/i;
const RESEARCH_PROMPT = /^\s*\/(?:[\w-]+:)?(?:deep-)?research\b/i;

/**
 * Which handoff, if any, this hook payload calls for.
 * @returns {'plan-mode'|'plan'|'research'|null}
 */
function triggerOf(payload) {
  if (!payload || typeof payload !== 'object') {
    return null;
  }
  const event = payload.hook_event_name;
  if (event === 'UserPromptSubmit') {
    const prompt = String(payload.prompt || '');
    if (PLAN_PROMPT.test(prompt)) {
      return 'plan';
    }
    if (RESEARCH_PROMPT.test(prompt)) {
      return 'research';
    }
    return null;
  }
  const tool = payload.tool_name;
  if (tool === 'ExitPlanMode') {
    return 'plan-mode';
  }
  if (tool === 'Skill') {
    const skill = String(payload.tool_input?.skill || '').trim();
    if (PLAN_SKILL.test(skill)) {
      return 'plan';
    }
    if (RESEARCH_SKILL.test(skill)) {
      return 'research';
    }
  }
  return null;
}

const OPENERS = {
  'plan-mode':
    'The plan is accepted. Build it through the forge:build-feature skill (Skill tool), not from the chat:',
  plan: 'When this planning step ends with a decision to build or fix something, the session continues in the forge:build-feature skill (Skill tool):',
  research:
    'When this research is for a feature or fix the session will build, the session continues in the forge:build-feature skill (Skill tool) once it is done:',
};

function handoff(kind) {
  if (!OPENERS[kind]) {
    return '';
  }
  return [
    `Forge handoff: ${OPENERS[kind]}`,
    '- Pass the ask plus a pointer to what was produced (the decision doc path, the accepted plan, the research findings with their sources).',
    '- build-feature does not re-plan: its planning gate takes that as the planning input.',
    '- Skip the handoff only when the user said to stop at the plan or research, or nothing is to be built (a decision with no change). Say which in one line.',
    `Rule: standards/workflows.md → "${HEADING}".`,
  ].join('\n');
}

module.exports = { triggerOf, handoff, HEADING };
