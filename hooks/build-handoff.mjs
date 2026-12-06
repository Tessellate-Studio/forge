#!/usr/bin/env node
/**
 * PostToolUse (ExitPlanMode, Skill) and UserPromptSubmit hook: when a session
 * enters planning or research, adds the handoff to forge:build-feature
 * (standards/workflows.md → "Plans and research lead into build-feature").
 * Logic: lib/build-handoff.js.
 *
 * Failure policy: anything it cannot read says nothing. It only adds context.
 *
 * OFF SWITCH: set FORGE_BUILD_HANDOFF_DISABLE=1.
 */

import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const { triggerOf, handoff } = require(path.join(
  here,
  'lib',
  'build-handoff.js'
));
const { emit, runHook, disabled } = require(path.join(
  here,
  'lib',
  'session-start.js'
));

const readStdin = async () => {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
};

runHook(async () => {
  if (disabled(process.env.FORGE_BUILD_HANDOFF_DISABLE)) {
    return;
  }
  let payload;
  try {
    payload = JSON.parse(await readStdin());
  } catch {
    return;
  }
  const kind = triggerOf(payload);
  if (!kind) {
    return;
  }
  await emit({ event: payload.hook_event_name, context: handoff(kind) });
});
