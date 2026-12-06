// Offline: every gh call goes to a recording fake, so nothing reaches GitHub.

const { forgeGh, parseArgs } = require('../lib/forge-gh');

const LABELS = [
  { name: '🐛 bug', color: 'd73a4a', description: '' },
  { name: 'P1', color: 'ff0000', description: '' },
  { name: 'device-test', color: '000000', description: '' },
];

/** A fake runner: answers by path, records [args, input]. */
function fakeRun(answers = {}) {
  const calls = [];
  const run = (args, input) => {
    calls.push({ args, input });
    const path = args.find(a => /^repos\//.test(a)) || '';
    for (const [pattern, answer] of Object.entries(answers)) {
      if (path.includes(pattern)) {
        if (answer instanceof Error) {
          throw answer;
        }
        return typeof answer === 'function' ? answer(args, input) : answer;
      }
    }
    if (path.includes('/labels?')) {
      return LABELS.map(l => JSON.stringify(l)).join('\n');
    }
    return '{}';
  };
  run.calls = calls;
  return run;
}

async function cli(
  argv,
  { run = fakeRun(), files = {}, origin = 'Tessellate-Studio/forge' } = {}
) {
  const lines = { out: [], err: [] };
  const code = await forgeGh(argv, {
    run,
    originRepo: () => origin,
    out: s => lines.out.push(s),
    err: s => lines.err.push(s),
    io: {
      readFile: f => {
        if (!(f in files)) {
          throw new Error(`ENOENT ${f}`);
        }
        return files[f];
      },
      readStdin: () => files['-'],
    },
  });
  return { code, out: lines.out.join('\n'), err: lines.err.join('\n'), run };
}

const MARKED = '✅ Done: the thing\n\nℹ️ Context line\n';

describe('parseArgs', () => {
  test('positionals, value flags, repeatable --label, boolean --draft, -R', () => {
    expect(
      parseArgs(['12', '--label', 'a', '--label', 'b', '--draft', '-R', 'loom'])
    ).toEqual({
      pos: ['12'],
      opts: { label: ['a', 'b'], draft: true, repo: 'loom' },
    });
  });

  test('a value flag at the end is a usage error', async () => {
    const r = await cli(['issue', 'comment', '3', '--body']);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/--body needs a value/);
  });
});

describe('repo', () => {
  test('defaults to the checkout origin', async () => {
    const r = await cli(['issue', 'reopen', '5']);
    expect(r.code).toBe(0);
    expect(r.run.calls[0].args).toContain(
      'repos/Tessellate-Studio/forge/issues/5'
    );
  });

  test('a bare --repo name is under the org', async () => {
    const r = await cli(['issue', 'reopen', '5', '--repo', 'alate']);
    expect(r.run.calls[0].args).toContain(
      'repos/Tessellate-Studio/alate/issues/5'
    );
  });

  test('no --repo and no origin is a usage error, nothing sent', async () => {
    const r = await cli(['issue', 'reopen', '5'], { origin: null });
    expect(r.code).toBe(2);
    expect(r.run.calls).toHaveLength(0);
  });
});

describe('issue', () => {
  test('close defaults to completed and sends state_reason', async () => {
    const r = await cli(['issue', 'close', '9']);
    expect(r.code).toBe(0);
    expect(r.run.calls[0].args).toEqual(
      expect.arrayContaining(['state=closed', 'state_reason=completed'])
    );
  });

  test('close --reason not-planned with a comment comments first', async () => {
    const r = await cli([
      'issue',
      'close',
      '9',
      '--reason',
      'not-planned',
      '--comment',
      'dup of #3',
    ]);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.run.calls[0].input)).toEqual({ body: 'dup of #3' });
    expect(r.run.calls[1].args).toContain('state_reason=not_planned');
  });

  test('close with a junk reason is refused', async () => {
    const r = await cli(['issue', 'close', '9', '--reason', 'wontfix']);
    expect(r.code).toBe(2);
    expect(r.run.calls).toHaveLength(0);
  });

  test('comment reads --body-file', async () => {
    const r = await cli(['issue', 'comment', '4', '--body-file', 'c.md'], {
      files: { 'c.md': 'hello' },
    });
    expect(r.code).toBe(0);
    expect(JSON.parse(r.run.calls[0].input)).toEqual({ body: 'hello' });
  });

  test('comment without a body is a usage error', async () => {
    expect((await cli(['issue', 'comment', '4'])).code).toBe(2);
  });

  test('list filters by live label names and prints one row per issue', async () => {
    const run = fakeRun({
      '/issues?': [
        JSON.stringify({
          number: 7,
          title: 'Crash',
          state: 'open',
          labels: [{ name: '🐛 bug' }],
        }),
      ].join('\n'),
    });
    const r = await cli(['issue', 'list', '--label', 'bug'], { run });
    expect(r.code).toBe(0);
    const listCall = run.calls.find(c =>
      c.args.some(a => a.includes('/issues?'))
    );
    expect(listCall.args.join(' ')).toContain(
      `labels=${encodeURIComponent('🐛 bug')}`
    );
    expect(r.out).toBe('#7\tOPEN\tCrash\t🐛 bug');
  });

  test('issue create points at wi new and sends nothing', async () => {
    const r = await cli(['issue', 'create', '--title', 'x']);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/wi new/);
    expect(r.run.calls).toHaveLength(0);
  });

  test('a non-number is a usage error', async () => {
    expect((await cli(['issue', 'reopen', 'abc'])).code).toBe(2);
  });
});

describe('label', () => {
  test('add sends the live name for a key (emoji-safe)', async () => {
    const r = await cli(['label', 'add', '12', 'bug', 'needs-build']);
    expect(r.code).toBe(0);
    const write = r.run.calls.find(c => c.args.includes('POST'));
    expect(write.args).toEqual(
      expect.arrayContaining(['labels[]=🐛 bug', 'labels[]=needs-build'])
    );
  });

  test('remove deletes each live name', async () => {
    const r = await cli(['label', 'remove', '12', 'bug']);
    expect(r.code).toBe(0);
    const del = r.run.calls.find(c => c.args.includes('DELETE'));
    expect(del.args).toContain(
      `repos/Tessellate-Studio/forge/issues/12/labels/${encodeURIComponent(
        '🐛 bug'
      )}`
    );
  });
});

describe('pr', () => {
  const pull = {
    number: 21,
    state: 'closed',
    merged_at: '2026-12-01',
    draft: false,
    title: 'feat: x',
    body: '',
    labels: [],
    head: { sha: 'abc', ref: 'feat/x' },
    base: { sha: 'def', ref: 'master' },
    html_url: 'https://github.com/Tessellate-Studio/forge/pull/21',
  };

  test('view --field prints one value', async () => {
    const run = fakeRun({ '/pulls/21': JSON.stringify(pull) });
    const r = await cli(['pr', 'view', '21', '--field', 'state'], { run });
    expect(r.out).toBe('MERGED');
  });

  test('view --field with an unknown field lists the fields', async () => {
    const run = fakeRun({ '/pulls/21': JSON.stringify(pull) });
    const r = await cli(['pr', 'view', '21', '--field', 'nope'], { run });
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/headRefName/);
  });

  test('view by branch with no PR fails', async () => {
    const run = fakeRun({ '/pulls?head=': '[]' });
    const r = await cli(['pr', 'view', 'feat/none'], { run });
    expect(r.code).toBe(1);
  });

  test('create refuses an unmarked body and sends nothing (exit 4)', async () => {
    const r = await cli(
      [
        'pr',
        'create',
        '--head',
        'feat/x',
        '--title',
        't',
        '--body-file',
        'b.md',
      ],
      { files: { 'b.md': '## Summary\n- did a thing\n' } }
    );
    expect(r.code).toBe(4);
    expect(r.err).toMatch(/Summary markers/);
    expect(r.run.calls).toHaveLength(0);
  });

  test('create posts a marked body as JSON and prints the URL', async () => {
    const run = fakeRun({
      '/pulls': JSON.stringify({ html_url: 'https://x/pull/30' }),
    });
    const r = await cli(
      [
        'pr',
        'create',
        '--head',
        'feat/x',
        '--title',
        't',
        '--body-file',
        'b.md',
        '--draft',
        '--base',
        'master',
      ],
      { run, files: { 'b.md': MARKED } }
    );
    expect(r.code).toBe(0);
    expect(r.out).toBe('https://x/pull/30');
    expect(JSON.parse(run.calls[0].input)).toEqual({
      base: 'master',
      head: 'feat/x',
      title: 't',
      body: MARKED,
      draft: true,
    });
  });

  test('create needs --head, --title and a body', async () => {
    const r = await cli(['pr', 'create', '--title', 't']);
    expect(r.code).toBe(2);
  });

  test('edit refuses an unmarked body', async () => {
    const r = await cli(['pr', 'edit', '30', '--body', 'just text']);
    expect(r.code).toBe(4);
    expect(r.run.calls).toHaveLength(0);
  });

  test('edit of the title alone is not marker-checked', async () => {
    const r = await cli(['pr', 'edit', '30', '--title', 'new']);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.run.calls[0].input)).toEqual({ title: 'new' });
  });

  test('close comments, then closes', async () => {
    const r = await cli([
      'pr',
      'close',
      '30',
      '--comment',
      'superseded by #31',
    ]);
    expect(r.code).toBe(0);
    expect(r.run.calls[0].args).toContain(
      'repos/Tessellate-Studio/forge/issues/30/comments'
    );
    expect(r.run.calls[1].args).toEqual(
      expect.arrayContaining(['state=closed'])
    );
  });

  test('list --match filters titles', async () => {
    const run = fakeRun({
      '/pulls?': [
        JSON.stringify({
          number: 1,
          title: 'chore(deps): bump x',
          state: 'open',
          draft: false,
          labels: [],
        }),
        JSON.stringify({
          number: 2,
          title: 'feat: y',
          state: 'open',
          draft: true,
          labels: [],
        }),
      ].join('\n'),
    });
    const r = await cli(['pr', 'list', '--match', 'deps'], { run });
    expect(r.out).toBe('#1\tOPEN\tchore(deps): bump x\t');
  });
});

describe('flags a command does not read are refused, nothing sent', () => {
  test.each([
    [['issue', 'close', '12', '--body', 'Shipped in #40']],
    [['issue', 'list', '--labels', 'P1']],
    [
      [
        'pr',
        'create',
        '--head',
        'x',
        '--title',
        't',
        '--body',
        MARKED,
        '--assignee',
        'me',
      ],
    ],
    [['label', 'add', '3', 'bug', '--label', 'P1']],
  ])('%j', async argv => {
    const r = await cli(argv);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/does not take/);
    expect(r.run.calls).toHaveLength(0);
  });
});

describe('pr create base and pr list state', () => {
  test('no --base reads the repo default branch', async () => {
    const run = fakeRun({
      '/pulls': JSON.stringify({ html_url: 'u' }),
      'repos/Tessellate-Studio/litmus': 'main\n',
    });
    const r = await cli(
      [
        'pr',
        'create',
        '--repo',
        'litmus',
        '--head',
        'x',
        '--title',
        't',
        '--body',
        MARKED,
      ],
      { run }
    );
    expect(r.code).toBe(0);
    expect(JSON.parse(run.calls[1].input).base).toBe('main');
  });

  test('a merged PR lists as MERGED, as pr view says', async () => {
    const run = fakeRun({
      '/pulls?': JSON.stringify({
        number: 5,
        title: 'feat: z',
        state: 'closed',
        merged_at: '2026-12-01',
        draft: false,
        labels: [],
      }),
    });
    const r = await cli(['pr', 'list', '--state', 'closed'], { run });
    expect(r.out).toBe('#5\tMERGED\tfeat: z\t');
  });
});

describe('the porcelain guard', () => {
  const { PORCELAIN_COMMAND } = require('../../github-rest/lib/porcelain');
  const docs = new RegExp(String.raw`\b${PORCELAIN_COMMAND}`);

  test('does not read forge-gh as the porcelain it replaces', () => {
    expect(docs.test('forge-gh issue close 3')).toBe(false);
    expect(docs.test('`forge-gh pr create --head x`')).toBe(false);
  });

  test('still catches raw gh porcelain', () => {
    expect(docs.test('gh issue close 3')).toBe(true);
    expect(docs.test('run `gh pr view 3`')).toBe(true);
    expect(docs.test('gh api graphql -f query=x')).toBe(true);
  });
});

describe('failures', () => {
  test('gh failing is exit 1 with its stderr', async () => {
    const e = new Error('x');
    e.stderr = 'HTTP 404: Not Found';
    const r = await cli(['issue', 'reopen', '5'], {
      run: fakeRun({ '/issues/5': e }),
    });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/HTTP 404/);
  });

  test('an unknown command is a usage error', async () => {
    const r = await cli(['pr', 'merge', '5']);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/forge-merge|unknown command/);
  });
});
