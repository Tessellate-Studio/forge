'use strict';

// forge-gh: the GitHub operations forge's skills repeat, as short commands
// over tools/github-rest (REST only, so they work in a cloud session too).
// Skills used to spell each one as a raw `gh api` call, and every copy was a
// place for a path, a flag or a jq filter to drift (forge#223).
//
// Two rules are enforced here, where the write happens, not only in hooks:
//   - `pr create` / `pr edit` refuse a body without summary markers
//     (hooks/lib/report-markers.js checkBody, the same check the hook runs).
//   - there is no `issue create`: filing goes through `wi new`, which owns
//     the one-P-label and duplicate rules.

const fs = require('fs');
const rest = require('../../github-rest/lib/rest');
const { checkBody, REFUSAL } = require('../../../hooks/lib/report-markers');
const { resolveLabels } = require('../../labels/lib/labels');

const OWNER = 'Tessellate-Studio';

class UsageError extends Error {}

const USAGE = `usage: forge-gh <group> <command> [args] [--repo <owner/name|name>]

  issue list [--state open|closed|all] [--label <l>]…   number, state, title, labels
  issue view <n> [--comments]                           JSON
  issue comment <n> (--body <text> | --body-file <f>)
  issue close <n> [--reason completed|not-planned] [--comment <text> | --comment-file <f>]
  issue reopen <n>
  issue create                                          → use \`wi new\` (filing rule)
  label add <n> <label>…                                live names resolved (emoji-safe)
  label remove <n> <label>…
  pr list [--state open|closed|all] [--match <text>]
  pr view <n|branch> [--field <name>]                   JSON, or one field's value
  pr create --head <branch> --title <t> --body-file <f> [--base <default branch>] [--draft]
  pr edit <n> [--title <t>] [--body-file <f>]
  pr close <n> [--comment <text>]

--repo defaults to the checkout's origin. A bare name means ${OWNER}/<name>.
pr create / pr edit refuse a body without summary markers (standards/workflows.md).
Merging is forge-merge's job: forge-gh has no merge.`;

const REPEATABLE = new Set(['label']);
const FLAGS = new Set(['draft', 'comments']);

/** Positionals and --flags; a value flag takes the next word. */
function parseArgs(argv) {
  const pos = [];
  const opts = { label: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-R') {
      opts.repo = argv[++i];
      continue;
    }
    if (!a.startsWith('--')) {
      pos.push(a);
      continue;
    }
    const k = a.slice(2);
    if (FLAGS.has(k)) {
      opts[k] = true;
      continue;
    }
    const v = argv[i + 1];
    if (v === undefined) {
      throw new UsageError(`--${k} needs a value`);
    }
    i++;
    if (REPEATABLE.has(k)) {
      opts[k].push(v);
    } else {
      opts[k] = v;
    }
  }
  return { pos, opts };
}

const slug = repo => (repo.includes('/') ? repo : `${OWNER}/${repo}`);

function number(v, what = 'number') {
  if (!/^\d+$/.test(String(v || ''))) {
    throw new UsageError(`expected an issue or PR ${what}, got ${v}`);
  }
  return Number(v);
}

/** --body / --body-file (or --comment / --comment-file); '-' reads stdin. */
function text(opts, name, { readFile, readStdin }) {
  if (opts[`${name}-file`] !== undefined) {
    const f = opts[`${name}-file`];
    return f === '-' ? readStdin() : readFile(f);
  }
  return opts[name];
}

const STATES = new Set(['open', 'closed', 'all']);
function state(opts, fallback) {
  const s = opts.state || fallback;
  if (!STATES.has(s)) {
    throw new UsageError(`--state must be open, closed or all (got ${s})`);
  }
  return s;
}

const names = labels => labels.map(l => l.name).join(', ');

/** The body check, or a thrown refusal that sends nothing. */
function requireMarkers(body) {
  const verdict = checkBody(body);
  if (!verdict.ok) {
    const e = new Error(REFUSAL(verdict));
    e.refused = true;
    throw e;
  }
}

async function liveNames(run, repo, keys) {
  return resolveLabels(keys, await rest.listLabels(run, repo));
}

const COMMANDS = {
  issue: {
    async list({ run, repo, opts, out }) {
      const issues = await rest.listIssues(run, repo, {
        state: state(opts, 'open'),
        labels: opts.label.length ? await liveNames(run, repo, opts.label) : [],
      });
      issues.forEach(i =>
        out(`#${i.number}\t${i.state}\t${i.title}\t${names(i.labels)}`)
      );
    },
    async view({ run, repo, pos, opts, out }) {
      const n = number(pos[0]);
      const issue = opts.comments
        ? await rest.viewIssue(run, repo, n)
        : await rest.getIssue(run, repo, n);
      out(JSON.stringify(issue, null, 2));
    },
    async comment({ run, repo, pos, opts, out, io }) {
      const n = number(pos[0]);
      const body = text(opts, 'body', io);
      if (!body) {
        throw new UsageError('issue comment needs --body or --body-file');
      }
      await rest.commentIssue(run, repo, n, body);
      out(`commented on ${repo}#${n}`);
    },
    async close({ run, repo, pos, opts, out, io }) {
      const n = number(pos[0]);
      const reason = String(opts.reason || 'completed').replace(/[-_]/g, ' ');
      if (!['completed', 'not planned'].includes(reason)) {
        throw new UsageError('--reason must be completed or not-planned');
      }
      const comment = text(opts, 'comment', io);
      await rest.closeIssue(run, repo, n, { reason, comment });
      out(`closed ${repo}#${n} (${reason})`);
    },
    async reopen({ run, repo, pos, out }) {
      const n = number(pos[0]);
      await run([
        'api',
        '-X',
        'PATCH',
        `repos/${repo}/issues/${n}`,
        '-f',
        'state=open',
      ]);
      out(`reopened ${repo}#${n}`);
    },
    create() {
      throw new UsageError(
        'forge-gh does not file issues: use `wi new --repo <r> --title … --priority P0..P3 --what … --why … --done-when …` (it applies the filing rule and refuses duplicates).'
      );
    },
  },

  label: {
    async add({ run, repo, pos, out }) {
      const [n, ...keys] = pos;
      if (!keys.length) {
        throw new UsageError('label add needs <n> <label>…');
      }
      const live = await liveNames(run, repo, keys);
      await rest.addLabels(run, repo, number(n), live);
      out(`labelled ${repo}#${n}: ${live.join(', ')}`);
    },
    async remove({ run, repo, pos, out }) {
      const [n, ...keys] = pos;
      if (!keys.length) {
        throw new UsageError('label remove needs <n> <label>…');
      }
      const live = await liveNames(run, repo, keys);
      await rest.removeLabels(run, repo, number(n), live);
      out(`unlabelled ${repo}#${n}: ${live.join(', ')}`);
    },
  },

  pr: {
    async list({ run, repo, opts, out }) {
      const match = String(opts.match || '').toLowerCase();
      const prs = await rest.listPrs(run, repo, {
        state: state(opts, 'open'),
      });
      prs
        .filter(p => !match || p.title.toLowerCase().includes(match))
        .forEach(p =>
          out(
            `#${p.number}\t${p.isDraft ? 'DRAFT' : p.state}\t${
              p.title
            }\t${names(p.labels)}`
          )
        );
    },
    async view({ run, repo, pos, opts, out }) {
      if (!pos[0]) {
        throw new UsageError('pr view needs a number or a branch');
      }
      const pr = await rest.prView(run, repo, pos[0]);
      if (!pr) {
        throw new Error(`no PR for branch ${pos[0]} in ${repo}`);
      }
      if (opts.field) {
        if (!(opts.field in pr)) {
          throw new UsageError(
            `--field is one of: ${Object.keys(pr).join(', ')}`
          );
        }
        const v = pr[opts.field];
        out(typeof v === 'object' ? JSON.stringify(v) : String(v));
        return;
      }
      out(JSON.stringify(pr, null, 2));
    },
    async create({ run, repo, opts, out, io }) {
      const body = text(opts, 'body', io);
      if (!opts.head || !opts.title || !body) {
        throw new UsageError(
          'pr create needs --head, --title and --body-file (or --body)'
        );
      }
      requireMarkers(body);
      const payload = {
        // The repo's own default branch: litmus's is `main`, not `master`.
        base:
          opts.base ||
          (
            await run(['api', `repos/${repo}`, '--jq', '.default_branch'])
          ).trim(),
        head: opts.head,
        title: opts.title,
        body,
      };
      if (opts.draft) {
        payload.draft = true;
      }
      const made = JSON.parse(
        await run(
          ['api', '-X', 'POST', `repos/${repo}/pulls`, '--input', '-'],
          JSON.stringify(payload)
        )
      );
      out(made.html_url);
    },
    async edit({ run, repo, pos, opts, out, io }) {
      const n = number(pos[0]);
      const body = text(opts, 'body', io);
      if (!opts.title && body === undefined) {
        throw new UsageError('pr edit needs --title and/or --body-file');
      }
      const payload = {};
      if (opts.title) {
        payload.title = opts.title;
      }
      if (body !== undefined) {
        requireMarkers(body);
        payload.body = body;
      }
      await run(
        ['api', '-X', 'PATCH', `repos/${repo}/pulls/${n}`, '--input', '-'],
        JSON.stringify(payload)
      );
      out(`edited ${repo}#${n}`);
    },
    merge() {
      throw new UsageError(
        'forge-gh does not merge: use `forge-merge --repo <owner/name> --pr <n>` (the one gated merge route).'
      );
    },
    async close({ run, repo, pos, opts, out, io }) {
      const n = number(pos[0]);
      const comment = text(opts, 'comment', io);
      if (comment) {
        await rest.commentIssue(run, repo, n, comment);
      }
      await run([
        'api',
        '-X',
        'PATCH',
        `repos/${repo}/pulls/${n}`,
        '-f',
        'state=closed',
      ]);
      out(`closed ${repo}#${n}`);
    },
  },
};

// The flags each command reads (besides --repo). Anything else is refused, not
// ignored: `issue close --body …` used to close with exit 0 and post nothing,
// and `issue list --labels P1` listed every issue (review finding, forge#223).
const ALLOWED = {
  issue: {
    list: ['state', 'label'],
    view: ['comments'],
    comment: ['body', 'body-file'],
    close: ['reason', 'comment', 'comment-file'],
    reopen: [],
    create: null, // refused whatever the flags
  },
  label: { add: [], remove: [] },
  pr: {
    list: ['state', 'match'],
    view: ['field'],
    create: ['head', 'title', 'body', 'body-file', 'base', 'draft'],
    edit: ['title', 'body', 'body-file'],
    close: ['comment', 'comment-file'],
    merge: null,
  },
};

function checkFlags(group, cmd, opts) {
  const allowed = ALLOWED[group][cmd];
  if (!allowed) {
    return;
  }
  const given = Object.keys(opts).filter(
    k => k !== 'repo' && (k !== 'label' || opts.label.length)
  );
  const unknown = given.filter(k => !allowed.includes(k));
  if (unknown.length) {
    const takes = allowed.length
      ? allowed.map(k => `--${k}`).join(', ')
      : 'no flags but --repo';
    throw new UsageError(
      `${group} ${cmd} does not take ${unknown
        .map(k => `--${k}`)
        .join(', ')} (it takes ${takes})`
    );
  }
}

const defaultIo = {
  readFile: f => fs.readFileSync(f, 'utf8'),
  readStdin: () => fs.readFileSync(0, 'utf8'),
};

/**
 * Run one command. `run` follows tools/github-rest's contract (stdout, or a
 * throw carrying gh's stderr). `originRepo` answers the default --repo.
 * Exit codes: 0 ok, 1 GitHub failed, 2 usage, 4 refused by a rule.
 */
async function forgeGh(argv, { run, out, err, originRepo, io = defaultIo }) {
  const [group, cmd, ...rest_] = argv;
  if (!group || group === 'help' || group === '--help' || group === '-h') {
    out(USAGE);
    return group ? 0 : 2;
  }
  const handler = COMMANDS[group] && COMMANDS[group][cmd];
  if (!handler) {
    err(
      `forge-gh: unknown command "${[group, cmd]
        .filter(Boolean)
        .join(' ')}"\n\n${USAGE}`
    );
    return 2;
  }
  try {
    const { pos, opts } = parseArgs(rest_);
    checkFlags(group, cmd, opts);
    const repoName = opts.repo || originRepo();
    if (!repoName) {
      throw new UsageError('no --repo, and the checkout has no GitHub origin');
    }
    await handler({ run, repo: slug(repoName), pos, opts, out, io });
    return 0;
  } catch (e) {
    if (e instanceof UsageError) {
      err(`forge-gh: ${e.message}`);
      return 2;
    }
    if (e.refused) {
      err(e.message);
      return 4;
    }
    err(`forge-gh: ${rest.errorText(e) || e.message}`);
    return 1;
  }
}

module.exports = { forgeGh, parseArgs, USAGE, UsageError };
