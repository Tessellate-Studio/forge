#!/usr/bin/env node
// PreToolUse gate: a raw `gh issue create` (or REST POST to .../issues) must
// carry the labels `wi new` would (standards/workflows.md → "Filing an
// issue", forge#189). Logic: lib/issue-filing.js.
//
// Failure policy: it guards labels, not shipped code, so anything it cannot
// read is ALLOWED. Only a filing it read and found short is denied; the cost
// is one retry through `wi new`.
//
// OFF SWITCH: FORGE_ISSUE_FILING_DISABLE=1.

import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { judge } = require('./lib/issue-filing.js');

const allow = () => process.exit(0);

const readStdin = async () => {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
};

/** owner/name of the checkout's origin, or null. */
const originOf = cwd => {
  try {
    const url = execFileSync(
      'git',
      ['-C', cwd || '.', 'remote', 'get-url', 'origin'],
      {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 3000,
      }
    ).trim();
    const m = url.match(/[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?$/);
    return m ? m[1] : null;
  } catch {
    return null;
  }
};

const main = async () => {
  if (/^(1|true|yes|on)$/i.test(process.env.FORGE_ISSUE_FILING_DISABLE ?? '')) {
    return allow();
  }
  let payload;
  try {
    payload = JSON.parse(await readStdin());
  } catch {
    return allow();
  }
  const tool = payload?.tool_name;
  if (tool !== 'Bash' && tool !== 'PowerShell') {
    return allow();
  }
  const verdict = judge(payload?.tool_input?.command, () =>
    originOf(payload?.cwd)
  );
  if (verdict.allow) {
    return allow();
  }
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: verdict.reason,
      },
    })
  );
  process.exit(0);
};

main().catch(() => allow());
