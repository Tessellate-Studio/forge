// The REST client every forge tool reads GitHub through (forge#218).
//
// `gh pr …`, `gh issue …` and `gh label …` go through GitHub's GraphQL API,
// which a Claude Code cloud session refuses (HTTP 403). `gh api <REST path>`
// works on the laptop and in the cloud, so the tools use only that.
//
// Every test is offline: `run` is a fake that answers by the REST path.

const rest = require('../lib/rest');

/** A fake runner: answers each call from `routes` by its REST path. */
function fakeRun(routes) {
  const calls = [];
  const run = (args, input) => {
    calls.push({ args, input });
    const path = args.find(a => /^repos\//.test(a));
    for (const [pattern, answer] of routes) {
      if (pattern.test(path)) {
        return typeof answer === 'function' ? answer(args, input) : answer;
      }
    }
    throw new Error(`unexpected call: gh ${args.join(' ')}`);
  };
  run.calls = calls;
  return run;
}

/** The same runner, answering with promises: every op works with both. */
const asAsync = run => {
  const wrapped = (...a) => Promise.resolve().then(() => run(...a));
  wrapped.calls = run.calls;
  return wrapped;
};

const lines = rows => rows.map(r => JSON.stringify(r)).join('\n');

describe('no call goes through GraphQL', () => {
  it('every call the client makes is `gh api` on a REST path', async () => {
    const run = fakeRun([
      [
        /\/pulls\/7$/,
        JSON.stringify({
          number: 7,
          state: 'open',
          labels: [],
          head: {},
          base: {},
        }),
      ],
      [/check-runs/, ''],
      [/\/status$/, JSON.stringify({ statuses: [] })],
      [/\/labels/, ''],
    ]);
    rest.prView(run, 'o/r', 7);
    rest.prChecks(run, 'o/r', 7);
    rest.listLabels(run, 'o/r');
    for (const { args } of run.calls) {
      expect(args[0]).toBe('api');
      expect(args).not.toContain('graphql');
    }
  });
});

describe('prView', () => {
  const pull = {
    number: 12,
    state: 'closed',
    merged: true,
    draft: false,
    title: 'Fix it',
    body: 'Closes #3',
    labels: [{ name: 'bug' }],
    head: { sha: 'abc123', ref: 'fix/it' },
    base: { ref: 'master' },
    mergeable: true,
    mergeable_state: 'clean',
    merge_commit_sha: 'm99',
    html_url: 'https://github.com/o/r/pull/12',
  };

  it('reads a PR by number in the shape `gh pr view --json` gave', () => {
    const run = fakeRun([[/^repos\/o\/r\/pulls\/12$/, JSON.stringify(pull)]]);
    expect(rest.prView(run, 'o/r', 12)).toEqual({
      number: 12,
      state: 'MERGED',
      isDraft: false,
      title: 'Fix it',
      body: 'Closes #3',
      labels: [{ name: 'bug' }],
      headRefOid: 'abc123',
      headRefName: 'fix/it',
      baseRefName: 'master',
      mergeable: true,
      mergeableState: 'clean',
      mergeCommit: 'm99',
      url: 'https://github.com/o/r/pull/12',
    });
  });

  it('reads the newest PR for a branch name', () => {
    const run = fakeRun([
      [
        /^repos\/o\/r\/pulls\?/,
        JSON.stringify([{ ...pull, number: 30, state: 'open', merged: false }]),
      ],
    ]);
    const view = rest.prView(run, 'o/r', 'fix/it');
    expect(view.number).toBe(30);
    expect(view.state).toBe('OPEN');
    expect(run.calls[0].args.join(' ')).toMatch(
      /pulls\?head=o%3Afix%2Fit&state=all/
    );
  });

  it('a branch with no PR is null, not an error', () => {
    const run = fakeRun([[/^repos\/o\/r\/pulls\?/, '[]']]);
    expect(rest.prView(run, 'o/r', 'nothing-here')).toBeNull();
  });

  it('works the same with an async runner', async () => {
    const run = asAsync(fakeRun([[/pulls\/12$/, JSON.stringify(pull)]]));
    await expect(rest.prView(run, 'o/r', 12)).resolves.toMatchObject({
      number: 12,
    });
  });
});

describe('prChecks gives the rows `gh pr checks --json name,bucket` gave', () => {
  const run = (checkRuns, statuses = []) =>
    fakeRun([
      [/check-runs/, lines(checkRuns)],
      [/\/status$/, JSON.stringify({ statuses })],
    ]);

  it('reads check runs off the pull ref, so no extra head read is needed', () => {
    const r = run([]);
    rest.prChecks(r, 'o/r', 9);
    expect(r.calls[0].args).toEqual(
      expect.arrayContaining([
        '--paginate',
        'repos/o/r/commits/refs/pull/9/head/check-runs?per_page=100',
      ])
    );
  });

  it('with a sha, reads that commit instead: the pull ref lags a push (forge-merge pins it)', () => {
    const sha = 'a'.repeat(40);
    const r = run([]);
    rest.prChecks(r, 'o/r', 9, sha);
    const paths = r.calls.map(call =>
      call.args.find(arg => arg.startsWith('repos/'))
    );
    expect(paths).toEqual([
      `repos/o/r/commits/${sha}/check-runs?per_page=100`,
      `repos/o/r/commits/${sha}/status`,
    ]);
  });

  it.each([
    ['completed', 'success', 'pass'],
    ['completed', 'neutral', 'pass'],
    ['completed', 'skipped', 'skipping'],
    ['completed', 'cancelled', 'cancel'],
    ['completed', 'failure', 'fail'],
    ['completed', 'timed_out', 'fail'],
    ['completed', 'action_required', 'fail'],
    ['completed', 'startup_failure', 'fail'],
    ['completed', 'stale', 'fail'],
    ['in_progress', null, 'pending'],
    ['queued', null, 'pending'],
  ])('a %s / %s run is %s', (status, conclusion, bucket) => {
    expect(
      rest.prChecks(
        run([{ name: 'ci', status, conclusion, started_at: 't', id: 1 }]),
        'o/r',
        1
      )
    ).toEqual([{ name: 'ci', bucket }]);
  });

  it('an unknown conclusion is pending, never pass (an unknown state is not green)', () => {
    expect(
      rest.prChecks(
        run([
          {
            name: 'ci',
            status: 'completed',
            conclusion: 'something_new',
            id: 1,
          },
        ]),
        'o/r',
        1
      )
    ).toEqual([{ name: 'ci', bucket: 'pending' }]);
  });

  it('keeps only the newest run of a re-run check, as gh did', () => {
    const rows = rest.prChecks(
      run([
        {
          name: 'ci',
          status: 'completed',
          conclusion: 'failure',
          started_at: '2026-01-01T00:00:00Z',
          id: 1,
        },
        {
          name: 'ci',
          status: 'completed',
          conclusion: 'success',
          started_at: '2026-01-01T01:00:00Z',
          id: 2,
        },
      ]),
      'o/r',
      1
    );
    expect(rows).toEqual([{ name: 'ci', bucket: 'pass' }]);
  });

  it('a queued re-run (no start time yet) is still the newest, by id', () => {
    const rows = rest.prChecks(
      run([
        {
          name: 'ci',
          status: 'completed',
          conclusion: 'failure',
          started_at: '2026-01-01T00:00:00Z',
          id: 10,
        },
        {
          name: 'ci',
          status: 'queued',
          conclusion: null,
          started_at: null,
          id: 11,
        },
      ]),
      'o/r',
      1
    );
    expect(rows).toEqual([{ name: 'ci', bucket: 'pending' }]);
  });

  it('adds commit statuses (an app that posts a status, not a check run)', () => {
    const rows = rest.prChecks(
      run(
        [{ name: 'ci', status: 'completed', conclusion: 'success', id: 1 }],
        [
          { context: 'vercel', state: 'pending' },
          { context: 'old', state: 'failure' },
          { context: 'ok', state: 'success' },
          { context: 'err', state: 'error' },
        ]
      ),
      'o/r',
      1
    );
    expect(rows).toEqual([
      { name: 'ci', bucket: 'pass' },
      { name: 'vercel', bucket: 'pending' },
      { name: 'old', bucket: 'fail' },
      { name: 'ok', bucket: 'pass' },
      { name: 'err', bucket: 'fail' },
    ]);
  });

  it('no checks at all is an empty list, as gh gave', () => {
    expect(rest.prChecks(run([]), 'o/r', 1)).toEqual([]);
  });

  it('a failed read throws (the caller decides what unknown means)', () => {
    const r = () => {
      throw new Error('HTTP 502');
    };
    expect(() => rest.prChecks(r, 'o/r', 1)).toThrow('HTTP 502');
  });
});

describe('prFiles', () => {
  it('gives path, additions and deletions for every page', () => {
    const run = fakeRun([
      // What gh prints after the --jq that renames filename to path.
      [
        /pulls\/4\/files/,
        lines([
          { path: 'a.js', additions: 3, deletions: 1 },
          { path: 'b.md', additions: 0, deletions: 2 },
        ]),
      ],
    ]);
    expect(rest.prFiles(run, 'o/r', 4)).toEqual([
      { path: 'a.js', additions: 3, deletions: 1 },
      { path: 'b.md', additions: 0, deletions: 2 },
    ]);
    expect(run.calls[0].args).toContain('--paginate');
  });
});

describe('prMerge', () => {
  it('squash-merges through the REST merge endpoint', () => {
    const run = fakeRun([
      [/pulls\/5\/merge$/, JSON.stringify({ merged: true, sha: 'def' })],
    ]);
    expect(rest.prMerge(run, 'o/r', 5)).toEqual({ merged: true, sha: 'def' });
    expect(run.calls[0].args).toEqual([
      'api',
      '-X',
      'PUT',
      'repos/o/r/pulls/5/merge',
      '-f',
      'merge_method=squash',
    ]);
  });

  it('pins the head it was checked against when given one', () => {
    const run = fakeRun([[/merge$/, JSON.stringify({ merged: true })]]);
    rest.prMerge(run, 'o/r', 5, { sha: 'abc' });
    expect(run.calls[0].args).toEqual(
      expect.arrayContaining(['-f', 'sha=abc'])
    );
  });
});

describe('closingIssueRefs (REST has no closingIssuesReferences: read the body as GitHub does)', () => {
  it.each([
    ['Closes #12', [{ repo: 'o/r', number: 12 }]],
    [
      'fixes #3 and Resolves #4',
      [
        { repo: 'o/r', number: 3 },
        { repo: 'o/r', number: 4 },
      ],
    ],
    [
      'Closes Tessellate-Studio/loom#77',
      [{ repo: 'Tessellate-Studio/loom', number: 77 }],
    ],
    ['Fixed https://github.com/a/b/issues/9', [{ repo: 'a/b', number: 9 }]],
    ['closed: #8', [{ repo: 'o/r', number: 8 }]],
    ['Refs #5', []],
    ['see #5, which closes nothing', []],
    ['Closes #2\nCloses #2', [{ repo: 'o/r', number: 2 }]],
    ['', []],
    [null, []],
  ])('%j', (body, refs) => {
    expect(rest.closingIssueRefs(body, 'o/r')).toEqual(refs);
  });
});

describe('labels', () => {
  it('lists every label over every page, in the shape `gh label list --json` gave', () => {
    const run = fakeRun([
      [
        /labels\?per_page=100$/,
        lines([
          { name: 'a', color: 'fff', description: 'x' },
          { name: 'b', color: '000', description: null },
        ]),
      ],
    ]);
    expect(rest.listLabels(run, 'o/r')).toEqual([
      { name: 'a', color: 'fff', description: 'x' },
      { name: 'b', color: '000', description: '' },
    ]);
    expect(run.calls[0].args).toContain('--paginate');
  });

  it('creates, edits (with a rename) and deletes by REST', () => {
    const run = fakeRun([[/labels/, '{}']]);
    rest.createLabel(run, 'o/r', {
      name: 'P1',
      color: 'ff0000',
      description: 'urgent',
    });
    rest.editLabel(run, 'o/r', {
      name: 'p1',
      newName: 'P1',
      color: 'ff0000',
      description: 'urgent',
    });
    rest.deleteLabel(run, 'o/r', 'old label');
    expect(run.calls.map(c => c.args)).toEqual([
      [
        'api',
        '-X',
        'POST',
        'repos/o/r/labels',
        '-f',
        'name=P1',
        '-f',
        'color=ff0000',
        '-f',
        'description=urgent',
      ],
      [
        'api',
        '-X',
        'PATCH',
        'repos/o/r/labels/p1',
        '-f',
        'new_name=P1',
        '-f',
        'color=ff0000',
        '-f',
        'description=urgent',
      ],
      ['api', '-X', 'DELETE', 'repos/o/r/labels/old%20label'],
    ]);
  });

  it('a label name with an emoji or a slash is escaped in the path', () => {
    const run = fakeRun([[/labels/, '{}']]);
    rest.deleteLabel(run, 'o/r', '🔴 P1/x');
    expect(run.calls[0].args[3]).toBe(
      `repos/o/r/labels/${encodeURIComponent('🔴 P1/x')}`
    );
  });
});

describe('issues', () => {
  const issue = {
    number: 3,
    title: 'T',
    body: 'B',
    state: 'open',
    state_reason: null,
    labels: [{ name: 'bug' }],
    html_url: 'https://github.com/o/r/issues/3',
  };

  it('lists issues over every page; the jq drops pull requests and unused fields', () => {
    const run = fakeRun([[/^repos\/o\/r\/issues\?/, lines([issue])]]);
    expect(rest.listIssues(run, 'o/r', { state: 'open' })).toEqual([
      {
        number: 3,
        title: 'T',
        body: 'B',
        state: 'OPEN',
        labels: [{ name: 'bug' }],
        url: issue.html_url,
      },
    ]);
    const args = run.calls[0].args;
    expect(args.join(' ')).toMatch(/issues\?state=open&per_page=100/);
    expect(args[args.indexOf('--jq') + 1]).toMatch(
      /select\(\.pull_request \| not\)/
    );
  });

  it('getIssue reads an issue or a PR in one call and says which', () => {
    const run = fakeRun([
      [/issues\/3$/, JSON.stringify({ ...issue, pull_request: { url: 'x' } })],
    ]);
    expect(rest.getIssue(run, 'o/r', 3)).toMatchObject({
      number: 3,
      body: 'B',
      isPr: true,
    });
    expect(run.calls).toHaveLength(1);
  });

  it('filters by label when asked', () => {
    const run = fakeRun([[/issues\?/, '']]);
    rest.listIssues(run, 'o/r', { state: 'all', labels: ['device-test'] });
    expect(run.calls[0].args.join(' ')).toMatch(/labels=device-test/);
  });

  it('lists pull requests with isDraft, from the pulls endpoint', () => {
    const run = fakeRun([
      [
        /^repos\/o\/r\/pulls\?/,
        lines([
          { number: 8, title: 'P', state: 'open', draft: true, labels: [] },
        ]),
      ],
    ]);
    expect(rest.listPrs(run, 'o/r', { state: 'open' })).toEqual([
      { number: 8, title: 'P', state: 'OPEN', isDraft: true, labels: [] },
    ]);
  });

  it('views an issue with its comments', () => {
    const run = fakeRun([
      [/issues\/3$/, JSON.stringify(issue)],
      [
        /issues\/3\/comments/,
        lines([{ body: 'hi', user: { login: 'u' }, created_at: 't' }]),
      ],
    ]);
    expect(rest.viewIssue(run, 'o/r', 3)).toEqual({
      number: 3,
      title: 'T',
      body: 'B',
      state: 'OPEN',
      labels: [{ name: 'bug' }],
      url: issue.html_url,
      comments: [{ body: 'hi', author: { login: 'u' }, createdAt: 't' }],
    });
  });

  it('creates an issue from a JSON body on stdin (no argv length limit)', () => {
    const run = fakeRun([
      [
        /^repos\/o\/r\/issues$/,
        JSON.stringify({ ...issue, number: 40, id: 900 }),
      ],
    ]);
    expect(
      rest.createIssue(run, 'o/r', { title: 'T', body: 'B', labels: ['bug'] })
    ).toEqual({
      number: 40,
      url: issue.html_url,
    });
    expect(run.calls[0].args).toEqual([
      'api',
      '-X',
      'POST',
      'repos/o/r/issues',
      '--input',
      '-',
    ]);
    expect(JSON.parse(run.calls[0].input)).toEqual({
      title: 'T',
      body: 'B',
      labels: ['bug'],
    });
  });

  it('attaches a new issue to its parent as a sub-issue', () => {
    const run = fakeRun([
      [
        /^repos\/o\/r\/issues$/,
        JSON.stringify({ number: 41, id: 901, html_url: 'u' }),
      ],
      [/issues\/10\/sub_issues$/, '{}'],
    ]);
    rest.createIssue(run, 'o/r', { title: 'T', body: 'B', parent: 10 });
    expect(run.calls[1].args).toEqual([
      'api',
      '-X',
      'POST',
      'repos/o/r/issues/10/sub_issues',
      '-F',
      'sub_issue_id=901',
    ]);
  });

  it('comments, adds and removes labels, and closes with a reason', () => {
    const run = fakeRun([[/issues/, '{}']]);
    rest.commentIssue(run, 'o/r', 3, 'a long body');
    rest.addLabels(run, 'o/r', 3, ['a', 'b']);
    rest.removeLabels(run, 'o/r', 3, ['c d']);
    rest.closeIssue(run, 'o/r', 3, { reason: 'not planned', comment: 'bye' });
    expect(run.calls.map(c => c.args)).toEqual([
      ['api', '-X', 'POST', 'repos/o/r/issues/3/comments', '--input', '-'],
      [
        'api',
        '-X',
        'POST',
        'repos/o/r/issues/3/labels',
        '-f',
        'labels[]=a',
        '-f',
        'labels[]=b',
      ],
      ['api', '-X', 'DELETE', 'repos/o/r/issues/3/labels/c%20d'],
      ['api', '-X', 'POST', 'repos/o/r/issues/3/comments', '--input', '-'],
      [
        'api',
        '-X',
        'PATCH',
        'repos/o/r/issues/3',
        '-f',
        'state=closed',
        '-f',
        'state_reason=not_planned',
      ],
    ]);
    expect(JSON.parse(run.calls[0].input)).toEqual({ body: 'a long body' });
  });
});

describe('inputViaFile, for a runner that cannot pass stdin', () => {
  const fs = require('fs');

  it('swaps `--input -` for a temp file holding the payload, then removes it', async () => {
    let seen;
    const run = jest.fn(async args => {
      const at = args.indexOf('--input');
      seen = {
        path: args[at + 1],
        text: fs.readFileSync(args[at + 1], 'utf8'),
      };
      return '{"number":1,"html_url":"u"}';
    });
    await expect(
      rest.createIssue(rest.inputViaFile(run), 'o/r', { title: 'T', body: 'B' })
    ).resolves.toEqual({
      number: 1,
      url: 'u',
    });
    expect(seen.path).not.toBe('-');
    expect(JSON.parse(seen.text)).toEqual({ title: 'T', body: 'B' });
    expect(fs.existsSync(seen.path)).toBe(false);
  });

  it('removes the file when the call fails too', async () => {
    let path;
    const run = async args => {
      path = args[args.indexOf('--input') + 1];
      throw new Error('HTTP 500');
    };
    await expect(
      rest.commentIssue(rest.inputViaFile(run), 'o/r', 1, 'x')
    ).rejects.toThrow('HTTP 500');
    expect(fs.existsSync(path)).toBe(false);
  });

  it('passes a call with no payload straight through', async () => {
    const run = jest.fn(async () => '');
    await rest.addLabels(rest.inputViaFile(run), 'o/r', 1, ['a']);
    expect(run).toHaveBeenCalledWith([
      'api',
      '-X',
      'POST',
      'repos/o/r/issues/1/labels',
      '-f',
      'labels[]=a',
    ]);
  });
});

describe('throwing, for a runner that returns {stdout, stderr, code|ok} and never throws', () => {
  it('returns stdout on success, by code or by ok', async () => {
    await expect(
      rest.throwing(async () => ({ stdout: 'x', stderr: '', code: 0 }))(['api'])
    ).resolves.toBe('x');
    await expect(
      rest.throwing(async () => ({ ok: true, stdout: 'y', stderr: '' }))([
        'api',
      ])
    ).resolves.toBe('y');
  });

  it("throws with gh's stderr on failure, so `HTTP 404` stays readable", async () => {
    const run = rest.throwing(async () => ({
      stdout: '',
      stderr: 'gh: Not Found (HTTP 404)',
      code: 1,
    }));
    await expect(run(['api'])).rejects.toMatchObject({
      message: 'gh: Not Found (HTTP 404)',
      stderr: 'gh: Not Found (HTTP 404)',
    });
    const byOk = rest.throwing(async () => ({
      ok: false,
      stdout: '',
      stderr: 'boom',
    }));
    await expect(byOk(['api'])).rejects.toThrow('boom');
  });

  it('passes stdin input through', async () => {
    const inner = jest.fn(async () => ({ stdout: '', code: 0 }));
    await rest.throwing(inner)(['api'], 'payload');
    expect(inner).toHaveBeenCalledWith(['api'], 'payload');
  });
});

describe('small helpers', () => {
  it.each([
    ['https://github.com/o/r.git', 'o/r'],
    ['git@github.com:o/r.git', 'o/r'],
    ['git@github-work:o/r.git', 'o/r'],
    ['http://proxy@127.0.0.1:8080/git/o/r', 'o/r'],
    ['https://github.com/o/r/', 'o/r'],
    ['not a url', null],
    ['', null],
  ])('repoFromRemote(%j) is %j', (url, slug) => {
    expect(rest.repoFromRemote(url)).toBe(slug);
  });

  it("errorText prefers gh's stderr", () => {
    expect(
      rest.errorText(Object.assign(new Error('x'), { stderr: ' HTTP 404 \n' }))
    ).toBe('HTTP 404');
    expect(rest.errorText(new Error('boom'))).toBe('boom');
    expect(rest.errorText(null)).toBe('');
  });

  it('prChecks starts both reads before awaiting either (they overlap)', async () => {
    let inFlight = 0;
    let most = 0;
    const run = async args => {
      inFlight += 1;
      most = Math.max(most, inFlight);
      await new Promise(r => setTimeout(r, 5));
      inFlight -= 1;
      return args.some(a => /check-runs/.test(a)) ? '' : '{"statuses":[]}';
    };
    await rest.prChecks(run, 'o/r', 1);
    expect(most).toBe(2);
  });
});

describe('two reads that both fail', () => {
  it('reject once, with no unhandled rejection left behind', async () => {
    const unhandled = jest.fn();
    process.on('unhandledRejection', unhandled);
    const run = async () => {
      throw new Error('HTTP 502');
    };
    await expect(rest.prChecks(run, 'o/r', 1)).rejects.toThrow('HTTP 502');
    await expect(rest.viewIssue(run, 'o/r', 1)).rejects.toThrow('HTTP 502');
    await new Promise(r => setImmediate(r));
    process.off('unhandledRejection', unhandled);
    expect(unhandled).not.toHaveBeenCalled();
  });
});
