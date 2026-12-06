const {
  renderTestBody,
  labelsFor,
  intentSlug,
  matchesIntent,
  priorityFrom,
  checkPriority,
} = require('../scripts/enqueue');

const FIELDS = {
  verifies: '739',
  sha: '8d3ce08',
  delivery: 'production OTA once #739 lands. Both platforms.',
  needsRuntime: '1.3.1',
  steps: [
    'Profile → Price range → clear any budget. Open a fit check.',
    'HUMAN: judge whether the ring reads as empty rather than broken.',
  ],
  expect: ['Five columns, BUDGET an empty ring with a muted em dash.'],
};

describe('the body forge generates for a new test', () => {
  it('writes Verifies, never a closing keyword', () => {
    // A test must NOT be closed by the very PR it exists to verify, and
    // GitHub closes an issue on "closes #n" in a merged PR. RFD-003 §2.
    const body = renderTestBody(FIELDS);
    expect(body).toContain('**Verifies:** #739');
    expect(body).not.toMatch(/\b(closes|fixes|resolves)\s+#739/i);
  });

  it('carries no Status line — state is the issue now', () => {
    expect(renderTestBody(FIELDS)).not.toContain('**Status:**');
  });

  it('writes Steps as a task list so "never ran" is visible', () => {
    // forge#100: a single ❌ on an item hid that steps 2-5 were never looked
    // at. An unticked box records that natively, with no prose to read.
    const body = renderTestBody(FIELDS);
    expect(body).toContain('- [ ] 1.');
    expect(body).toContain('- [ ] 2.');
  });

  it('keeps Expect numbered, because an expectation is not a checkbox', () => {
    // Steps get ticked as they are RUN; expectations are judged, not
    // performed. Making them checkboxes invites ticking one that failed.
    const body = renderTestBody(FIELDS);
    expect(body).toMatch(/- \*\*Expect:\*\*/);
    expect(body).toContain('  1. Five columns');
  });

  it('writes the Seed field before Steps, and omits it when empty', () => {
    // The drain builds the app state the steps need instead of reporting the
    // test blocked on data (forge#211).
    const seeded = renderTestBody({
      ...FIELDS,
      seed: 'deck: Great fit + Likely fit + Some concerns cards',
    });
    expect(seeded).toContain(
      '- **Seed:** deck: Great fit + Likely fit + Some concerns cards'
    );
    expect(seeded.indexOf('**Seed:**')).toBeLessThan(
      seeded.indexOf('**Steps:**')
    );
    expect(renderTestBody(FIELDS)).not.toContain('**Seed:**');
  });

  it('survives missing optional fields without printing "undefined"', () => {
    const body = renderTestBody({
      steps: ['do a thing'],
      expect: ['it works'],
    });
    expect(body).not.toMatch(/undefined|null/);
    expect(body).toContain('- [ ] 1. do a thing');
  });
});

describe('which labels a new test gets', () => {
  it('labels device-test always', () => {
    expect(labelsFor(FIELDS)).toContain('device-test');
  });

  it('derives needs-human from a HUMAN: step, as the old format did', () => {
    expect(labelsFor(FIELDS)).toContain('needs-human');
  });

  it('leaves an all-agent test unlabelled beyond device-test', () => {
    const agentOnly = { ...FIELDS, steps: ['adb shell input tap 100 200'] };
    expect(labelsFor(agentOnly)).toEqual(['device-test']);
  });

  it('does not invent needs-human from the word "human" in prose', () => {
    // The marker is the `HUMAN:` step prefix, not the word appearing in a
    // sentence — otherwise "no human needed here" would flip the label.
    const prose = { ...FIELDS, steps: ['no human needed here, adb does it'] };
    expect(labelsFor(prose)).not.toContain('needs-human');
  });
});

describe('not enqueueing the same test twice', () => {
  it('slugs an intent down to something comparable', () => {
    expect(
      intentSlug('budget-column-739 — BUDGET is always the fifth column')
    ).toBe('budget-column-739-budget-is-always-the-fifth-column');
  });

  it('matches an existing issue whatever its title decoration', () => {
    // The dedup lookup has to survive the `[device-test]` prefix and any
    // later retitling that kept the slug.
    const existing = {
      title:
        '[device-test] budget-column-739 — BUDGET is always the fifth column',
    };
    expect(
      matchesIntent(
        existing,
        'budget-column-739 — BUDGET is always the fifth column'
      )
    ).toBe(true);
  });

  it('does not match a different test that shares a few words', () => {
    const existing = {
      title: '[device-test] budget-column-739 — something else entirely',
    };
    expect(
      matchesIntent(
        existing,
        'gender-unisex-739 — the third chip stores unisex'
      )
    ).toBe(false);
  });
});

describe('which priority a new test gets', () => {
  it('copies the P label from what it verifies', () => {
    expect(priorityFrom([['bug', 'P1']])).toBe('P1');
  });

  it('takes the most urgent when a PR closes several issues', () => {
    expect(priorityFrom([['P2'], ['P0', 'bug'], []])).toBe('P0');

    // RFD 005: emoji names inherit the same priority (the key).
    expect(priorityFrom([['🐛 bug', '🔴 P1'], ['🟡 P2']])).toBe('P1');
  });

  it('falls back to P2 when nothing it verifies carries one', () => {
    expect(priorityFrom([['bug'], []])).toBe('P2');
    expect(priorityFrom([])).toBe('P2');
  });

  it('adds the priority to the labels it files with', () => {
    expect(labelsFor({ ...FIELDS, priority: 'P1' })).toContain('P1');
  });
});

describe('an explicit --priority is checked, not trusted', () => {
  it('accepts P0-P3', () => {
    expect(checkPriority('P0')).toBe('P0');
  });

  it('rejects anything else rather than minting a stray label', () => {
    expect(() => checkPriority('p1')).toThrow(/P0-P3/);
    expect(() => checkPriority('high')).toThrow(/P0-P3/);
  });
});

describe('the duplicate search reads open tests through the shared fetch', () => {
  const { listLabelledIssues } = require('../scripts/queue-lib');

  it('leaves pull requests out and refuses a silent empty answer', async () => {
    const run = jest
      .fn()
      .mockResolvedValue(
        '[{"number":7,"title":"a"},{"number":8,"title":"b","pull_request":{}}]'
      );
    await expect(listLabelledIssues('o/r', 'open', run)).resolves.toEqual([
      { number: 7, title: 'a' },
    ]);
    expect(run.mock.calls[0][0].join(' ')).toMatch(/state=open/);
    await expect(
      listLabelledIssues('o/r', 'open', jest.fn().mockResolvedValue(''))
    ).rejects.toThrow();
  });
});

// forge#218: `gh pr view` and `gh label list` go through GraphQL, which a
// cloud session refuses, so enqueue died there and alate#2148 was filed by
// hand. Every read and write is now `gh api` on a REST path.
describe('enqueue talks to GitHub through REST only (forge#218)', () => {
  const { inheritedPriority, enqueue } = require('../scripts/enqueue');

  /** Answers by REST path; records every call. */
  const fake = routes => {
    const run = jest.fn(async args => {
      expect(args[0]).toBe('api');
      const path = args.find(a => /^repos\//.test(a));
      for (const [re, answer] of routes) {
        if (re.test(path)) {
          if (answer instanceof Error) {
            throw answer;
          }
          return answer;
        }
      }
      throw new Error(`unexpected gh ${args.join(' ')}`);
    });
    return run;
  };

  // The issues endpoint serves a PR too; `pull_request` marks it.
  const pull = (labels, body = '') =>
    JSON.stringify({
      number: 12,
      state: 'open',
      labels: labels.map(name => ({ name })),
      body,
      pull_request: {},
    });

  it('takes the most urgent P from the PR and from the issues its body closes, in any repo', async () => {
    const run = fake([
      [/^repos\/o\/r\/issues\/12$/, pull([], 'Closes #3\nFixes o/loom#9')],
      [
        /^repos\/o\/r\/issues\/3$/,
        JSON.stringify({ labels: [{ name: '🟡 P2' }] }),
      ],
      [
        /^repos\/o\/loom\/issues\/9$/,
        JSON.stringify({ labels: [{ name: '🔴 P1' }] }),
      ],
    ]);
    await expect(inheritedPriority('o/r', 12, run)).resolves.toBe('P1');
  });

  it('reads an issue number as an issue, in one call', async () => {
    const run = fake([
      [
        /issues\/40$/,
        JSON.stringify({
          number: 40,
          labels: [{ name: '🚨 P0' }],
          body: 'Closes #1',
        }),
      ],
    ]);
    await expect(inheritedPriority('o/r', 40, run)).resolves.toBe('P0');
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("a closed issue that cannot be read keeps the PR's own priority", async () => {
    const run = fake([
      [/^repos\/o\/r\/issues\/12$/, pull(['🔴 P1'], 'Closes #3')],
      [/^repos\/o\/r\/issues\/3$/, new Error('HTTP 404')],
    ]);
    await expect(inheritedPriority('o/r', 12, run)).resolves.toBe('P1');
  });

  it.each([['#12'], ['https://github.com/o/r/pull/12'], [12]])(
    'reads --verifies %s as PR 12, not as a branch name',
    async verifies => {
      const run = fake([[/^repos\/o\/r\/issues\/12$/, pull(['🔴 P1'])]]);
      await expect(inheritedPriority('o/r', verifies, run)).resolves.toBe('P1');
    }
  );

  it('files at the default priority when nothing can be read', async () => {
    const run = fake([[/./, new Error('HTTP 502')]]);
    await expect(inheritedPriority('o/r', 40, run)).resolves.toBe('P2');
  });

  it("creates the test with the repo's live label names, read by REST", async () => {
    const run = fake([
      [/issues\?/, '[]'],
      [
        /labels\?per_page=100$/,
        ['device-test', 'needs-human', '🟡 P2']
          .map(name => JSON.stringify({ name, color: 'fff', description: '' }))
          .join('\n'),
      ],
      [/^repos\/o\/r\/issues$/, JSON.stringify({ number: 77, html_url: 'u' })],
    ]);
    const result = await enqueue({
      repo: 'o/r',
      intent: 'x',
      fields: { verifies: '', priority: 'P2', steps: ['s'], expect: ['e'] },
      run,
    });
    expect(result).toEqual({ action: 'create', number: 77 });
    const create = run.mock.calls.find(([args]) =>
      args.includes('repos/o/r/issues')
    );
    expect(create[0]).not.toContain('label');
  });
});

describe('when a test runs, and the flag a change sits behind', () => {
  it('writes Runs and Behind flag lines when given', () => {
    const body = renderTestBody({
      verifies: 2228,
      afterShip: true,
      behindFlag: 'V2',
      steps: ['a'],
      expect: ['b'],
    });
    expect(body).toContain('- **Runs:** after ship');
    expect(body).toContain('- **Behind flag:** V2');
  });

  it('writes neither line by default', () => {
    const body = renderTestBody({
      verifies: 2228,
      steps: ['a'],
      expect: ['b'],
    });
    expect(body).not.toContain('**Runs:**');
    expect(body).not.toContain('**Behind flag:**');
  });
});

// forge#188: a test carries the area of what it verifies, as it carries the
// priority, and a repo with area labels refuses one with no area.
describe('the area a test inherits (forge#188)', () => {
  const { enqueue } = require('../scripts/enqueue');
  const fake = routes =>
    jest.fn(async args => {
      const path = args.find(a => /^repos\//.test(a));
      for (const [re, answer] of routes) {
        if (re.test(path)) {
          return answer;
        }
      }
      throw new Error(`unexpected gh ${args.join(' ')}`);
    });
  const pr = (labels, body = '') =>
    JSON.stringify({
      number: 12,
      labels: labels.map(name => ({ name })),
      body,
      pull_request: {},
    });

  it('copies the area from the PR, else from the issue it closes', async () => {
    const run = fake([
      [/issues\?/, '[]'],
      [/^repos\/o\/alate\/issues\/12$/, pr(['🔴 P1'], 'Closes #3')],
      [
        /^repos\/o\/alate\/issues\/3$/,
        JSON.stringify({ labels: [{ name: 'mobile' }, { name: 'api' }] }),
      ],
    ]);
    const r = await enqueue({
      repo: 'o/alate',
      intent: 'x',
      fields: { verifies: '12', steps: ['s'], expect: ['e'] },
      dryRun: true,
      run,
    });

    // `api` is loom's area, not alate's: dropped, not copied.
    expect(r.labels).toEqual(['device-test', 'P1', 'mobile']);
    expect(r.missing).toEqual([]);
  });

  it('--area wins, and must be one of the repo areas', async () => {
    const run = fake([[/issues\?/, '[]']]);
    const r = await enqueue({
      repo: 'o/alate',
      intent: 'x',
      fields: { priority: 'P2', area: 'backend', steps: ['s'], expect: [] },
      dryRun: true,
      run,
    });
    expect(r.labels).toContain('backend');
    await expect(
      enqueue({
        repo: 'o/alate',
        intent: 'x',
        fields: { priority: 'P2', area: 'admin-ui', steps: [], expect: [] },
        dryRun: true,
        run,
      })
    ).rejects.toThrow(/--area for o\/alate must be one of/);
  });

  it('refuses to create a test in alate with no area, and names the fix', async () => {
    const run = fake([[/issues\?/, '[]']]);
    const dry = await enqueue({
      repo: 'o/alate',
      intent: 'x',
      fields: { priority: 'P2', steps: ['s'], expect: [] },
      dryRun: true,
      run,
    });
    expect(dry.missing[0]).toMatch(/area label, one of: mobile/);
    await expect(
      enqueue({
        repo: 'o/alate',
        intent: 'x',
        fields: { priority: 'P2', steps: ['s'], expect: [] },
        run,
      })
    ).rejects.toThrow(/cannot file in o\/alate without an area label.*--area/);
  });

  it('a repo with no area labels files without one', async () => {
    const run = fake([[/issues\?/, '[]']]);
    const r = await enqueue({
      repo: 'o/badige',
      intent: 'x',
      fields: { priority: 'P3', steps: [], expect: [] },
      dryRun: true,
      run,
    });
    expect(r.missing).toEqual([]);
  });
});
