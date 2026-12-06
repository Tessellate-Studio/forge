// The one way forge tools read and write GitHub: `gh api` on REST paths only.
//
// `gh pr …`, `gh issue …`, `gh label …` and `gh repo view` go through GitHub's
// GraphQL API. A Claude Code cloud session refuses GraphQL (HTTP 403), so each
// tool that used them failed there and worked only on the laptop: `dtq
// enqueue` died on `gh label list` (alate#2148 was filed by hand), and merges
// had to go round the gates (forge#218). REST works in both places.
//
// Every operation takes `run(args, input)`, the caller's own gh runner, so
// each tool keeps its timeouts and error handling. The contract: `run` returns
// gh's stdout (a string, or a promise of one) and throws or rejects when gh
// fails. Operations return the shape the porcelain command's `--json` gave,
// so callers did not have to change what they read.
//
// tools/github-rest/__tests__/porcelain-guard.test.js fails on a new gh
// porcelain call anywhere in forge's tool code.

'use strict';

const isPromise = value => !!value && typeof value.then === 'function';

/** Apply `fn` to a value or to a promise of one: works with sync and async runners. */
const then = (value, fn) => (isPromise(value) ? value.then(fn) : fn(value));

/**
 * Apply `fn` to two reads started together. With an async runner they
 * overlap, and Promise.all handles both rejections (a second read left
 * unawaited after the first failed would be an unhandled rejection).
 */
const both = (a, b, fn) =>
  isPromise(a) || isPromise(b)
    ? Promise.all([a, b]).then(([x, y]) => fn(x, y))
    : fn(a, b);

const enc = encodeURIComponent;

/** `gh api --paginate --jq '<expr>'` prints one compact JSON value per line. */
const jsonLines = out =>
  String(out || '')
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)
    .map(line => JSON.parse(line));

const parse = out => JSON.parse(String(out || '').trim() || 'null');

/** Field flags for `gh api`: -f sends a string. */
const fields = obj =>
  Object.entries(obj)
    .filter(([, v]) => v !== undefined && v !== null)
    .flatMap(([k, v]) => ['-f', `${k}=${v}`]);

const upper = state => String(state || '').toUpperCase();
const labelsOf = item => (item.labels || []).map(l => ({ name: l.name }));

// ---------------------------------------------------------------------------
// Pull requests
// ---------------------------------------------------------------------------

/** A PR's state as gh gives it: a merged PR is MERGED, not CLOSED. One rule
 *  for the single read and the list, which used to disagree (forge#223). */
const prState = p => (p.merged || p.merged_at ? 'MERGED' : upper(p.state));

function pullShape(p) {
  return {
    number: p.number,
    state: prState(p),
    isDraft: !!p.draft,
    title: p.title,
    body: p.body || '',
    labels: labelsOf(p),
    headRefOid: p.head && p.head.sha,
    baseRefOid: p.base && p.base.sha,
    headRefName: p.head && p.head.ref,
    baseRefName: p.base && p.base.ref,
    mergeable: p.mergeable,
    mergeableState: p.mergeable_state,
    mergeCommit: p.merge_commit_sha,
    url: p.html_url,
  };
}

/**
 * A PR by number, or the newest PR (any state) for a branch name.
 * @returns the `gh pr view --json` shape, or null for a branch with no PR.
 */
function prView(run, repo, selector) {
  if (/^\d+$/.test(String(selector))) {
    return then(run(['api', `repos/${repo}/pulls/${selector}`]), out =>
      pullShape(parse(out))
    );
  }
  const owner = repo.split('/')[0];
  const path = `repos/${repo}/pulls?head=${enc(
    `${owner}:${selector}`
  )}&state=all&per_page=1`;
  return then(run(['api', path]), out => {
    const rows = parse(out) || [];
    return rows.length ? pullShape(rows[0]) : null;
  });
}

/** Every changed file: `[{path, additions, deletions}]`, as `gh pr view --json files`. */
function prFiles(run, repo, pr) {
  return then(
    run([
      'api',
      '--paginate',
      `repos/${repo}/pulls/${pr}/files?per_page=100`,
      '--jq',
      '.[] | {path: .filename, additions, deletions}',
    ]),
    jsonLines
  );
}

const FAIL_CONCLUSIONS = new Set([
  'failure',
  'timed_out',
  'action_required',
  'startup_failure',
  'stale',
]);

/** A check run's `gh pr checks` bucket. An unknown conclusion is pending, never pass. */
function runBucket({ status, conclusion }) {
  if (status !== 'completed') {
    return 'pending';
  }
  if (conclusion === 'success' || conclusion === 'neutral') {
    return 'pass';
  }
  if (conclusion === 'skipped') {
    return 'skipping';
  }
  if (conclusion === 'cancelled') {
    return 'cancel';
  }
  return FAIL_CONCLUSIONS.has(conclusion) ? 'fail' : 'pending';
}

const STATUS_BUCKET = {
  success: 'pass',
  pending: 'pending',
  failure: 'fail',
  error: 'fail',
};

/**
 * Newest run per check name: a re-run replaces the run before it, as in gh.
 * Newest by id, which grows with time: a queued run has no start time yet,
 * and ordering by start time let an old failure outrank it.
 */
function newestByName(runs) {
  const newest = new Map();
  for (const r of runs) {
    const seen = newest.get(r.name);
    if (!seen || (r.id || 0) > (seen.id || 0)) {
      newest.set(r.name, r);
    }
  }
  return [...newest.values()];
}

/**
 * The PR's checks as `gh pr checks --json name,bucket` gave them: check runs
 * on the PR's head plus commit statuses (an app that posts a status, not a
 * run). Read off `refs/pull/<n>/head`, so no separate head read is needed;
 * with `sha`, off that commit instead (forge-merge: the commit it will merge,
 * since GitHub moves the pull ref a moment after a push).
 * Throws when either read fails: the caller decides what unknown means.
 */
function prChecks(run, repo, pr, sha) {
  const ref = `repos/${repo}/commits/${sha || `refs/pull/${pr}/head`}`;

  // Both reads start before either is awaited: with an async runner they
  // overlap, which matters to checks-gate's polling loop.
  const runsRead = run([
    'api',
    '--paginate',
    `${ref}/check-runs?per_page=100`,
    '--jq',
    '.check_runs[] | {id, name, status, conclusion}',
  ]);
  const statusRead = run(['api', `${ref}/status`]);
  return both(runsRead, statusRead, (runsOut, statusOut) => {
    const runs = newestByName(jsonLines(runsOut)).map(r => ({
      name: r.name,
      bucket: runBucket(r),
    }));
    const statuses = ((parse(statusOut) || {}).statuses || []).map(s => ({
      name: s.context,
      bucket: STATUS_BUCKET[s.state] || 'pending',
    }));
    return [...runs, ...statuses];
  });
}

/** Merge through the REST endpoint. `sha` refuses the merge if the head moved. */
function prMerge(run, repo, pr, { method = 'squash', sha } = {}) {
  return then(
    run([
      'api',
      '-X',
      'PUT',
      `repos/${repo}/pulls/${pr}/merge`,
      ...fields({ merge_method: method, sha }),
    ]),
    parse
  );
}

const CLOSING =
  /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\b:?\s+(?:https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/(\d+)|([\w.-]+\/[\w.-]+)?#(\d+))/gi;

/**
 * The issues a PR body closes, by GitHub's closing keywords. REST has no
 * `closingIssuesReferences` (that is GraphQL), so the body is read the way
 * GitHub reads it. A link made by hand in the sidebar is not seen.
 */
function closingIssueRefs(body, repo) {
  const refs = [];
  const seen = new Set();
  for (const m of String(body || '').matchAll(CLOSING)) {
    const ref = {
      repo: m[1] || m[3] || repo,
      number: Number(m[2] || m[4]),
    };
    const key = `${ref.repo}#${ref.number}`;
    if (!seen.has(key)) {
      seen.add(key);
      refs.push(ref);
    }
  }
  return refs;
}

// ---------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------

/** Every label, over every page: `[{name, color, description}]`. */
function listLabels(run, repo) {
  return then(
    run([
      'api',
      '--paginate',
      `repos/${repo}/labels?per_page=100`,
      '--jq',
      '.[] | {name, color, description}',
    ]),
    out =>
      jsonLines(out).map(l => ({
        name: l.name,
        color: l.color,
        description: l.description || '',
      }))
  );
}

function createLabel(run, repo, { name, color, description }) {
  return run([
    'api',
    '-X',
    'POST',
    `repos/${repo}/labels`,
    ...fields({ name, color, description }),
  ]);
}

/** `name` is the label as it exists; `newName` renames it in place. */
function editLabel(run, repo, { name, newName, color, description }) {
  return run([
    'api',
    '-X',
    'PATCH',
    `repos/${repo}/labels/${enc(name)}`,
    ...fields({
      new_name: newName && newName !== name ? newName : undefined,
      color,
      description,
    }),
  ]);
}

function deleteLabel(run, repo, name) {
  return run(['api', '-X', 'DELETE', `repos/${repo}/labels/${enc(name)}`]);
}

// ---------------------------------------------------------------------------
// Issues
// ---------------------------------------------------------------------------

function issueShape(i) {
  return {
    number: i.number,
    title: i.title,
    body: i.body || '',
    state: upper(i.state),
    labels: labelsOf(i),
    url: i.html_url,
  };
}

/** Issues over every page, pull requests left out (the endpoint serves both). */
function listIssues(run, repo, { state = 'all', labels = [] } = {}) {
  const label = labels.length ? `&labels=${enc(labels.join(','))}` : '';
  return then(
    run([
      'api',
      '--paginate',
      `repos/${repo}/issues?state=${state}&per_page=100${label}`,
      '--jq',

      // Only the fields the shape keeps, and no pull requests (the endpoint
      // serves both): `wi new` reads every open issue to dedupe.
      '.[] | select(.pull_request | not) | {number, title, body, state, labels, html_url}',
    ]),
    out => jsonLines(out).map(issueShape)
  );
}

function listPrs(run, repo, { state = 'open' } = {}) {
  return then(
    run([
      'api',
      '--paginate',
      `repos/${repo}/pulls?state=${state}&per_page=100`,
      '--jq',
      '.[] | {number, title, state, merged_at, draft, labels}',
    ]),
    out =>
      jsonLines(out).map(p => ({
        number: p.number,
        title: p.title,
        state: prState(p),
        isDraft: !!p.draft,
        labels: labelsOf(p),
      }))
  );
}

/**
 * One issue or PR, without comments: the issues endpoint serves both, and
 * `isPr` says which. One read where a PR read and an issue read used to be
 * tried in turn.
 */
function getIssue(run, repo, n) {
  return then(run(['api', `repos/${repo}/issues/${n}`]), out => {
    const i = parse(out);
    return { ...issueShape(i), isPr: !!i.pull_request };
  });
}

/** One issue with its comments, as `gh issue view --json …,comments`. */
function viewIssue(run, repo, n) {
  const issueRead = run(['api', `repos/${repo}/issues/${n}`]);
  const commentsRead = run([
    'api',
    '--paginate',
    `repos/${repo}/issues/${n}/comments?per_page=100`,
    '--jq',
    '.[] | {body, user, created_at}',
  ]);
  return both(issueRead, commentsRead, (issueOut, commentsOut) => ({
    ...issueShape(parse(issueOut)),
    comments: jsonLines(commentsOut).map(c => ({
      body: c.body,
      author: { login: c.user && c.user.login },
      createdAt: c.created_at,
    })),
  }));
}

/**
 * Create an issue. The body goes as JSON on stdin, so its length is not
 * bounded by argv. `parent` attaches it as a sub-issue (which takes the new
 * issue's id, not its number).
 */
function createIssue(run, repo, { title, body, labels = [], parent }) {
  const payload = { title, body };
  if (labels.length) {
    payload.labels = labels;
  }
  return then(
    run(
      ['api', '-X', 'POST', `repos/${repo}/issues`, '--input', '-'],
      JSON.stringify(payload)
    ),
    out => {
      const made = parse(out);
      const result = { number: made.number, url: made.html_url };
      if (!parent) {
        return result;
      }
      return then(
        run([
          'api',
          '-X',
          'POST',
          `repos/${repo}/issues/${parent}/sub_issues`,
          '-F',
          `sub_issue_id=${made.id}`,
        ]),
        () => result
      );
    }
  );
}

/** Comment on an issue or a PR (the issues endpoint serves both). */
function commentIssue(run, repo, n, body) {
  return run(
    ['api', '-X', 'POST', `repos/${repo}/issues/${n}/comments`, '--input', '-'],
    JSON.stringify({ body })
  );
}

function addLabels(run, repo, n, labels) {
  return run([
    'api',
    '-X',
    'POST',
    `repos/${repo}/issues/${n}/labels`,
    ...labels.flatMap(l => ['-f', `labels[]=${l}`]),
  ]);
}

/** One DELETE per label: REST removes labels one at a time. */
function removeLabels(run, repo, n, labels) {
  return labels.reduce(
    (prev, l) =>
      then(prev, () =>
        run([
          'api',
          '-X',
          'DELETE',
          `repos/${repo}/issues/${n}/labels/${enc(l)}`,
        ])
      ),
    undefined
  );
}

/** Close with a reason ('completed' | 'not planned'), after an optional comment. */
function closeIssue(run, repo, n, { reason = 'not planned', comment } = {}) {
  const close = () =>
    run([
      'api',
      '-X',
      'PATCH',
      `repos/${repo}/issues/${n}`,
      ...fields({ state: 'closed', state_reason: reason.replace(/\s+/g, '_') }),
    ]);
  return comment ? then(commentIssue(run, repo, n, comment), close) : close();
}

/**
 * Wrap an async runner that cannot pass stdin (work-claim's `gh`, used by
 * `dtq enqueue`): a call with a payload gets it in a temp file, named in place
 * of `--input -`, and the file is removed whether the call succeeds or fails.
 * A call with no payload passes straight through.
 */
function inputViaFile(run) {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  return async (args, input) => {
    if (input === undefined) {
      return run(args);
    }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-gh-'));
    const file = path.join(dir, 'payload.json');
    fs.writeFileSync(file, input);
    try {
      return await run(
        args.map((a, i) => (a === '-' && args[i - 1] === '--input' ? file : a))
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}

/** gh's own error text off a failed call: stderr when there is one. */
const errorText = error =>
  String((error && (error.stderr || error.message)) || '').trim();

/**
 * owner/name from a git remote URL: the last two path segments, so
 * github.com, an SSH host alias (git@github-work:o/r.git) and a local git
 * proxy (…/git/o/r) all read. Null when the URL has no two segments.
 */
function repoFromRemote(url) {
  const m = String(url || '')
    .trim()
    .match(/[:/]([^/:]+\/[^/:]+?)(?:\.git)?\/?$/);
  return m ? m[1] : null;
}

/**
 * Wrap a runner that returns `{stdout, stderr, code}` (or `{ok, …}`) and never
 * throws (checks-gate, safe-merge, plugin-version) into this module's
 * contract: stdout on success, a thrown Error carrying gh's stderr on failure.
 */
function throwing(run) {
  return async (args, input) => {
    const r = await run(args, input);
    const ok = r.code === undefined ? !!r.ok : r.code === 0;
    if (!ok) {
      const error = new Error(String(r.stderr || 'gh failed').trim());
      error.stderr = r.stderr || '';
      throw error;
    }
    return r.stdout;
  };
}

module.exports = {
  inputViaFile,
  throwing,
  errorText,
  repoFromRemote,
  getIssue,
  prView,
  prFiles,
  prChecks,
  prMerge,
  closingIssueRefs,
  listLabels,
  createLabel,
  editLabel,
  deleteLabel,
  listIssues,
  listPrs,
  viewIssue,
  createIssue,
  commentIssue,
  addLabels,
  removeLabels,
  closeIssue,
};
