// The only module that talks to GitHub — through the `gh` CLI, like
// tools/work-claim. Every command takes an injectable `run`, so tests swap in
// a fake and no test can reach the network.
//
// Writes go through a Pacer (RFD 004 §5.6): serial, ≥3 s apart, a hard
// 400-per-rolling-hour budget under GitHub's 500/h secondary limit, and on a
// rate-limit error honour retry-after, else back off 60 → 120 → 240 s and
// stop. Stopping is safe because the ledger is flushed after every write.

const { execFileSync } = require('child_process');
const rest = require('../../github-rest/lib/rest');

const OWNER = 'Tessellate-Studio';

// The floor once guarded porcelain flags (--parent, --blocked-by) this client
// no longer uses (forge#218: it is REST now). Kept as the gh version the
// migration was verified with.
const MIN_GH = [2, 94, 0];

const slug = repo => (repo.includes('/') ? repo : `${OWNER}/${repo}`);

function defaultRun(args, input) {
  return execFileSync('gh', args, {
    encoding: 'utf8',
    input,
    maxBuffer: 1 << 28,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

function parseVersion(out) {
  const m = String(out).match(/gh version (\d+)\.(\d+)\.(\d+)/);
  return m ? m.slice(1, 4).map(Number) : null;
}

function versionAtLeast(v, min = MIN_GH) {
  for (let i = 0; i < 3; i++) {
    if (v[i] > min[i]) {
      return true;
    }
    if (v[i] < min[i]) {
      return false;
    }
  }
  return true;
}

function errText(e) {
  return `${e && e.message} ${e && e.stderr ? e.stderr : ''}`;
}
const isRateLimit = e =>
  /rate limit|secondary rate|HTTP 429|abuse detection/i.test(errText(e));
function retryAfterMs(e) {
  const m = errText(e).match(/retry[- ]after:?\s*(\d+)/i);
  return m ? Number(m[1]) * 1000 : null;
}

class BudgetExceeded extends Error {}

class Pacer {
  constructor({
    minIntervalMs = 3000,
    hourlyBudget = 400,
    backoffMs = [60000, 120000, 240000],
    sleep = ms => new Promise(r => setTimeout(r, ms)),
    now = () => Date.now(),
  } = {}) {
    Object.assign(this, { minIntervalMs, hourlyBudget, backoffMs, sleep, now });
    this.stamps = [];
    this.last = null;
    this.writes = 0;
  }

  async write(fn) {
    for (let attempt = 0; ; attempt++) {
      if (this.last !== null) {
        const gap = this.now() - this.last;
        if (gap < this.minIntervalMs) {
          await this.sleep(this.minIntervalMs - gap);
        }
      }
      const hourAgo = this.now() - 3600000;
      this.stamps = this.stamps.filter(t => t > hourAgo);
      if (this.stamps.length >= this.hourlyBudget) {
        throw new BudgetExceeded(
          `write budget of ${this.hourlyBudget}/hour reached — stopping; re-run later, the ledger resumes`
        );
      }
      this.stamps.push(this.now());
      this.last = this.now();
      try {
        const out = await fn();
        this.writes++;
        return out;
      } catch (e) {
        if (!isRateLimit(e) || attempt >= this.backoffMs.length) {
          throw e;
        }
        await this.sleep(retryAfterMs(e) ?? this.backoffMs[attempt]);
      }
    }
  }
}

/**
 * The sync client the migration, `wi new` and label bootstrap use. Every call
 * is `gh api` on a REST path, through tools/github-rest: `gh issue …` and
 * `gh label …` go through GraphQL, which a cloud session refuses (forge#218).
 * REST lists read every page, so there is no truncated list to dedupe on.
 */
function makeGithub({ run = defaultRun } = {}) {
  const r = (fn, ...a) => fn(run, ...a);
  return {
    version: () => parseVersion(run(['--version'])),
    listIssues: (repo, { state = 'all' } = {}) =>
      r(rest.listIssues, slug(repo), { state }),
    listPrs: (repo, { state = 'open' } = {}) =>
      r(rest.listPrs, slug(repo), { state }),
    listLabels: repo => r(rest.listLabels, slug(repo)),
    createLabel: (repo, l) => r(rest.createLabel, slug(repo), l),

    // `l.name` is the label as it exists; `l.newName` renames (case fixes).
    editLabel: (repo, l) => r(rest.editLabel, slug(repo), l),
    viewIssue: (repo, n) => r(rest.viewIssue, slug(repo), n),
    createIssue: (repo, issue) => r(rest.createIssue, slug(repo), issue),
    comment: (repo, n, body) => r(rest.commentIssue, slug(repo), n, body),
    addLabels: (repo, n, labels) => r(rest.addLabels, slug(repo), n, labels),
    removeLabels: (repo, n, labels) =>
      r(rest.removeLabels, slug(repo), n, labels),

    // Close, never delete: deletion is irreversible and not an agent action
    // (RFD 004 §7). There is deliberately no delete method in this module.
    closeIssue: (repo, n, o = {}) => r(rest.closeIssue, slug(repo), n, o),
  };
}

module.exports = {
  makeGithub,
  Pacer,
  BudgetExceeded,
  parseVersion,
  versionAtLeast,
  isRateLimit,
  retryAfterMs,
  slug,
  MIN_GH,
};
