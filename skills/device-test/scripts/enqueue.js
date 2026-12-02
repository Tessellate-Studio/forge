// Enqueue a device test — the write half of the queue, as one GitHub issue.
//
// The template lives HERE, in forge, and not as a `.github/ISSUE_TEMPLATE`
// file in each app repo. ADR-003's zero-files constraint still holds (nothing
// about the queue may reach an app's package), and a template file per repo
// would be four copies drifting apart — the exact failure the single-home
// principle exists to stop. It also sidesteps GitHub's issue-template gap,
// where a template cannot apply labels reliably.
//
// Keep in sync with standards/workflows.md → "Device-test queue".

const path = require('path');

const {
  LABELS,
  PRIORITY,
  labelKey,
  resolveLabels,
  listLabelledIssues,
} = require('./queue-lib');

const rest = require(path.join(
  __dirname,
  '..',
  '..',
  '..',
  'tools',
  'github-rest',
  'lib',
  'rest.js'
));
const { gh } = require(path.join(
  __dirname,
  '..',
  '..',
  '..',
  'tools',
  'work-claim',
  'lib',
  'claim.js'
));

/**
 * A step that needs a person, marked the way the old format marked it.
 *
 * The `HUMAN:` PREFIX, not the word anywhere in the sentence — otherwise
 * "no human needed here, adb does it" would flip the label and park an
 * agent-runnable test on a person forever.
 */
const HUMAN_STEP = /^\s*HUMAN:/;

/**
 * The issue body for a new test.
 *
 * Two shapes matter and differ deliberately:
 *
 * - **Steps are a task list.** A drain ticks a box when it RUNS that step,
 *   pass or fail, so a step nobody reached stays unticked and reads as "not
 *   run" without anyone writing prose about it. That is forge#100's finding:
 *   a single ❌ on an item hid that steps 2-5 were never looked at, and one
 *   of them would have shown that every swipe on that screen crashed the app.
 * - **Expect stays a numbered list.** An expectation is JUDGED, not
 *   performed. Making it a checkbox invites ticking one that actually failed.
 *
 * There is no `**Status:**` line. The issue's own state is the status, which
 * is the whole reason this medium replaced comments.
 */
function renderTestBody(fields) {
  const {
    verifies,
    sha,
    delivery,
    needsRuntime,
    afterShip,
    behindFlag,
    steps = [],
    expect = [],
    why,
    seed,
  } = fields || {};

  const lines = [];

  // `Verifies:`, never `closes:` — a merged PR carrying a closing keyword
  // would close the very test that exists to check it (RFD-003 §2).
  if (verifies) {
    lines.push(`- **Verifies:** #${verifies}${sha ? ` (\`${sha}\`)` : ''}`);
  }

  const delivered = [
    delivery && `**Delivery:** ${delivery}`,
    needsRuntime && `**Needs runtime:** ${needsRuntime}`,
  ].filter(Boolean);
  if (delivered.length) {
    lines.push(`- ${delivered.join(' · ')}`);
  }
  // Read by the merge gate (verification.js): a test that can only run once
  // the change reaches the phone, or a change behind a flag, does not hold
  // the merge (owner, 2026-12-02).
  if (afterShip) {
    lines.push('- **Runs:** after ship');
  }
  if (behindFlag) {
    lines.push(`- **Behind flag:** ${behindFlag}`);
  }
  if (why) {
    lines.push(`- **Why this item exists:** ${why}`);
  }

  // The app state the steps need (owner, 2026-11-23): the drain builds it on
  // the preview app or a persona instead of reporting the test blocked.
  if (seed) {
    lines.push(`- **Seed:** ${seed}`);
  }

  lines.push('- **Steps:**');
  steps.forEach((step, i) => lines.push(`  - [ ] ${i + 1}. ${step}`));

  lines.push('- **Expect:**');
  expect.forEach((line, i) => lines.push(`  ${i + 1}. ${line}`));

  return lines.join('\n');
}

/** device-test always; needs-human when a step is prefixed `HUMAN:`; the
 *  priority when one was decided. */
function labelsFor(fields) {
  const steps = (fields && fields.steps) || [];
  const labels = [LABELS.ITEM];
  if (steps.some(s => HUMAN_STEP.test(s))) {
    labels.push(LABELS.NEEDS_HUMAN);
  }
  if (fields && fields.priority) {
    labels.push(fields.priority);
  }
  return labels;
}

/** An explicit priority must be a real P label — a typo would otherwise mint
 *  a stray label and rank the test below every P3. */
function checkPriority(p) {
  if (!PRIORITY.test(String(p))) {
    throw new Error(`--priority must be one of P0-P3 (got "${p}")`);
  }
  return p;
}

/** A test with no priority of its own is ordinary work, not urgent work. */
const DEFAULT_PRIORITY = 'P2';

/**
 * The priority a test inherits: the most urgent P label on whatever it
 * verifies — the PR itself, and the issues that PR closes (a fix PR rarely
 * carries a P label; the bug it closes does). P0 beats P3.
 *
 * @param labelLists one array of label names per thing it verifies
 */
function priorityFrom(labelLists) {
  const found = (labelLists || [])
    .flat()
    .map(n => labelKey(String(n)))
    .filter(n => PRIORITY.test(n))
    .sort();
  return found[0] || DEFAULT_PRIORITY;
}

/**
 * Read the labels of the verified PR/issue and of every issue it closes.
 * Best effort: a lookup that fails files the test at the default priority
 * rather than failing the enqueue — a test with the wrong rank is still a
 * test; a test never filed is a change nobody checks.
 */
async function inheritedPriority(repo, given, run = gh) {
  // `12`, `#12` or a PR URL all name PR 12; anything else names nothing.
  const number = String(given || '').match(/(?:^#?|\/pull\/)(\d+)\/?$/);
  if (!number) {
    return DEFAULT_PRIORITY;
  }
  const verifies = number[1];
  const names = item => item.labels.map(l => l.name);
  try {
    // One read: the issues endpoint serves a PR too, and says which it is.
    const item = await rest.getIssue(run, repo, verifies);
    if (!item.isPr) {
      return priorityFrom([names(item)]);
    }
    // A PR can close an issue in ANOTHER repo (alate PR → loom issue). REST
    // has no closing references, so they are read off the body's keywords.
    const closed = await Promise.all(
      rest
        .closingIssueRefs(item.body, repo)
        // One closed issue that cannot be read costs its labels, not the PR's.
        .map(ref =>
          rest.getIssue(run, ref.repo, ref.number).catch(() => ({ labels: [] }))
        )
    );
    return priorityFrom([names(item), ...closed.map(names)]);
  } catch {
    // Best effort: a lookup that fails files at the default priority.
    return DEFAULT_PRIORITY;
  }
}

/** A title reduced to something two sessions would write identically. */
function intentSlug(intent) {
  return String(intent || '')
    .toLowerCase()
    .replace(/^\s*\[device-test\]\s*/, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** Is this existing issue the same test someone is about to enqueue again? */
function matchesIntent(issue, intent) {
  return intentSlug((issue && issue.title) || '') === intentSlug(intent);
}

/**
 * Create the test, or append to the one that already covers it.
 *
 * Searching before creating is the Kubernetes dedup rule: the same failure
 * gets reported by several sessions, and a queue that accumulates four copies
 * of one test wastes a device sitting four times over. On a hit the new
 * detail becomes a comment on the existing issue instead.
 */

async function enqueue({ repo, intent, fields, dryRun, run = gh }) {
  // Payloads go through a temp file: work-claim's gh cannot pass stdin.
  const api = rest.inputViaFile(run);
  const body = renderTestBody(fields);
  const priority =
    (fields && fields.priority && checkPriority(fields.priority)) ||
    (await inheritedPriority(repo, fields && fields.verifies, run));
  const labels = labelsFor({ ...fields, priority });
  const title = `[device-test] ${intent}`;

  const existing = (await listLabelledIssues(repo, 'open', run)).find(i =>
    matchesIntent(i, intent)
  );

  if (dryRun) {
    return {
      action: existing ? 'append' : 'create',
      title,
      labels,
      body,
      existing: existing && existing.number,
    };
  }

  if (existing) {
    await rest.commentIssue(api, repo, existing.number, body);
    return { action: 'append', number: existing.number };
  }

  // Send the repo's LIVE names: `labels` holds keys, and GitHub silently
  // creates a label for a name it does not have (github/docs#35718).
  const names = resolveLabels(labels, await rest.listLabels(run, repo));
  const created = await rest.createIssue(api, repo, {
    title,
    body,
    labels: names,
  });
  return { action: 'create', number: created.number };
}

module.exports = {
  renderTestBody,
  labelsFor,
  priorityFrom,
  checkPriority,
  inheritedPriority,
  DEFAULT_PRIORITY,
  intentSlug,
  matchesIntent,
  enqueue,
};
