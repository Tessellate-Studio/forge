// Offline: GitHub is a fake runner. Sentences are taken from real comments the
// forge#94 check turned up (alate, loom, 2026-09 … 2026-12).

const {
  vocabulary,
  hedgeRegex,
  untrackedHedges,
  sweepRepo,
} = require('../lib/caveats');
const { main } = require('../cli');

const hedge = hedgeRegex(vocabulary());

describe('vocabulary', () => {
  test('is read from the standard, including the words the real miss used', () => {
    const words = vocabulary();
    expect(words).toEqual(
      expect.arrayContaining([
        'unproven',
        'unverified',
        'not filed',
        're-check on the next',
        'does not cover',
      ])
    );
  });

  test('a standard without the gate block is an error, not an empty sweep', () => {
    expect(() => vocabulary('# nothing here')).toThrow(/The gate/);
    expect(() => vocabulary('### The gate\nno fence')).toThrow(/fenced/);
  });
});

describe('untrackedHedges', () => {
  test('catches the alate#1589 miss', () => {
    const body =
      'Expect 3 is the owner\'s to judge.\n\nNote, unverified and not filed: tapping the inbox "Did it arrive?" row once opened a fit check for an unrelated link instead of My wardrobe. Re-check on the next drain.';
    const s = untrackedHedges(body, hedge);
    expect(s).toHaveLength(2);
    expect(s[0]).toMatch(/^Note, unverified and not filed/);
    expect(s[1]).toBe('Re-check on the next drain.');
  });

  test('a sentence that names its home is tracked', () => {
    expect(
      untrackedHedges(
        'The extra Brown swatch is unverified and tracked as its own bug: https://github.com/Tessellate-Studio/alate/issues/1106.',
        hedge
      )
    ).toEqual([]);
    expect(
      untrackedHedges('Crop-step still unverified, see #1256.', hedge)
    ).toEqual([]);
    expect(untrackedHedges('Unverified: re-run in alate#2223.', hedge)).toEqual(
      []
    );
  });

  test('a number elsewhere in the comment does not track this sentence', () => {
    expect(
      untrackedHedges('Fixed by #40.\n\nThe spinner is unverified.', hedge)
    ).toEqual(['The spinner is unverified.']);
  });

  test('a label name is not a hedge', () => {
    expect(
      untrackedHedges('Labelled `device-unverified` deliberately.', hedge)
    ).toEqual([]);
  });

  test("quoted lines and code are someone else's words", () => {
    expect(
      untrackedHedges(
        '> whether the org setting alone suppresses geo is unverified\n```\nunproven\n```\nAgreed.',
        hedge
      )
    ).toEqual([]);
  });

  test('a multi-word term spans a line break', () => {
    expect(
      untrackedHedges('The path has never\nbeen run on iOS', hedge)
    ).toHaveLength(0); // split on the newline: each line alone is not the term
    expect(
      untrackedHedges('The path has never been run on iOS', hedge)
    ).toHaveLength(1);
  });
});

/** A fake gh: answers by path, records calls. */
function fakeRun(byPath) {
  const run = args => {
    const p = args.find(a => a.startsWith('repos/'));
    const hit = Object.keys(byPath).find(k => p.includes(k));
    if (!hit) {
      throw Object.assign(new Error('nope'), { stderr: `HTTP 404 ${p}` });
    }
    return byPath[hit].map(o => JSON.stringify(o)).join('\n');
  };
  return run;
}

const ISSUES = [
  {
    number: 1589,
    title: 'device-test: It arrived',
    body: 'Steps 1-7.',
    closed_at: '2026-12-02T10:00:00Z',
    html_url: 'u/1589',
    pr: false,
  },
  {
    number: 50,
    title: 'old, only touched since',
    body: 'Still unverified.',
    closed_at: '2026-10-01T00:00:00Z',
    html_url: 'u/50',
    pr: false,
  },
  {
    number: 77,
    title: 'clean close',
    body: 'Done.',
    closed_at: '2026-12-03T00:00:00Z',
    html_url: 'u/77',
    pr: true,
  },
];

const byPath = {
  'issues?state=closed': ISSUES,
  'issues/1589/comments': [
    {
      body: 'Note, unverified and not filed: the inbox row opened the wrong screen.',
      html_url: 'u/1589#c1',
      created_at: '2026-11-18T15:32:20Z',
    },
    {
      body: "Closing on the owner's yes.",
      html_url: 'u/1589#c2',
      created_at: '2026-12-02T10:00:00Z',
    },
  ],
  'pulls/77/reviews': [],
  'pulls/77/comments': [],
  'issues/77/comments': [
    {
      body: 'Unverified on iOS, tracked in #80.',
      html_url: 'u/77#c1',
      created_at: '2026-12-03T00:00:00Z',
    },
  ],
};

describe('sweepRepo', () => {
  test('lists only items closed since the date, with only their untracked sentences', async () => {
    const found = await sweepRepo(
      fakeRun(byPath),
      'Tessellate-Studio/alate',
      '2026-11-30',
      hedge
    );
    expect(found).toEqual([
      {
        repo: 'Tessellate-Studio/alate',
        number: 1589,
        title: 'device-test: It arrived',
        isPr: false,
        closedAt: '2026-12-02T10:00:00Z',
        hits: [
          {
            url: 'u/1589#c1',
            at: '2026-11-18T15:32:20Z',
            sentences: [
              'Note, unverified and not filed: the inbox row opened the wrong screen.',
            ],
          },
        ],
      },
    ]);
  });
});

describe('review findings (forge#94 PR)', () => {
  const self = { repo: 'Tessellate-Studio/alate', number: 1589 };

  test('pointing at the closing item itself is not a home', () => {
    expect(
      untrackedHedges('Re-check on the next drain, in #1589.', hedge, self)
    ).toHaveLength(1);
    expect(
      untrackedHedges('Re-check on the next drain, in alate#1589.', hedge, self)
    ).toHaveLength(1);
    expect(
      untrackedHedges(
        'Unverified, see https://github.com/Tessellate-Studio/alate/issues/1589#issuecomment-1.',
        hedge,
        self
      )
    ).toHaveLength(1);
    expect(
      untrackedHedges('Re-check on the next drain, in #2343.', hedge, self)
    ).toEqual([]);
    expect(
      untrackedHedges('Re-check on the next drain, in loom#1589.', hedge, self)
    ).toEqual([]);
  });

  test("alate's Re-check feature and a ticked task are not hedges (live-run noise)", () => {
    expect(
      untrackedHedges(
        'Fixed: the Re-check path wrote `checkedAt` through `updateEntry`.',
        hedge,
        self
      )
    ).toEqual([]);
    expect(
      untrackedHedges(
        '- [x] `api.ts`: like the stale re-check and sold-out purge, unverified before.',
        hedge,
        self
      )
    ).toEqual([]);
  });

  test('a step number or a colour is not a home', () => {
    expect(untrackedHedges('Unverified on step #2.', hedge, self)).toHaveLength(
      1
    );
    expect(
      untrackedHedges('Colour #123456 unverified.', hedge, self)
    ).toHaveLength(1);
    expect(
      untrackedHedges('Colour #abc123 unverified.', hedge, self)
    ).toHaveLength(1);
  });

  test('word endings and "not yet filed" count', () => {
    ['Two caveats remain.', 'Not yet filed: the crash.'].forEach(s =>
      expect(untrackedHedges(s, hedge, self)).toEqual([s])
    );
  });

  test("a PR's review bodies and inline review comments are read", async () => {
    const run = args => {
      const p = args.find(a => a.startsWith('repos/'));
      if (p.includes('issues?state=closed')) {
        return JSON.stringify({
          number: 9,
          title: 'pr',
          body: '',
          closed_at: '2026-12-03T00:00:00Z',
          html_url: 'u/9',
          pr: true,
        });
      }
      if (p.includes('/reviews')) {
        return JSON.stringify({
          body: 'Approve; the iOS path is unverified.',
          html_url: 'u/9#r',
          created_at: '2026-12-02T00:00:00Z',
        });
      }
      if (p.includes('pulls/9/comments')) {
        return JSON.stringify({
          body: 'This branch is never been run? Never been run on Android.',
          html_url: 'u/9#rc',
          created_at: '2026-12-02T00:00:00Z',
        });
      }
      return '';
    };
    const found = await sweepRepo(
      run,
      'Tessellate-Studio/forge',
      '2026-11-30',
      hedge
    );
    expect(found[0].hits.map(h => h.url)).toEqual(['u/9#r', 'u/9#rc']);
  });

  test.each([['--repo'], ['--since'], ['--days'], ['--repo', '--json']])(
    '%j with no value is a usage error',
    async (...argv) => {
      const errs = [];
      const code = await main(argv, { err: s => errs.push(s), out: () => {} });
      expect(code).toBe(2);
      expect(errs.join()).toMatch(/needs a value/);
    }
  );
});

describe('a thread that cannot be read', () => {
  test('is retried once, then listed as unread, and the sweep goes on', async () => {
    let tries = 0;
    const base = fakeRun(byPath);
    const run = args => {
      if (args.some(a => a.includes('issues/1589/comments'))) {
        tries++;
        throw Object.assign(new Error('x'), {
          stderr: 'TLS handshake timeout',
        });
      }
      return base(args);
    };
    const found = await sweepRepo(
      run,
      'Tessellate-Studio/alate',
      '2026-11-30',
      hedge
    );
    expect(tries).toBe(2);
    expect(found).toEqual([
      expect.objectContaining({
        number: 1589,
        unread: 'TLS handshake timeout',
        hits: [],
      }),
    ]);
  });
});

describe('cli', () => {
  async function cli(argv, run = fakeRun(byPath)) {
    const lines = [];
    const errs = [];
    const code = await main(argv, {
      gh: run,
      origin: () => 'Tessellate-Studio/forge',
      out: s => lines.push(s),
      err: s => errs.push(s),
      today: new Date('2026-12-07T00:00:00Z'),
    });
    return { code, out: lines.join('\n'), err: errs.join('\n') };
  }

  test('--days counts back from today and prints each candidate with its link', async () => {
    const r = await cli(['--repo', 'alate', '--days', '8']);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/since 2026-11-29/);
    expect(r.out).toMatch(
      /Tessellate-Studio\/alate#1589 issue closed 2026-12-02/
    );
    expect(r.out).toMatch(/u\/1589#c1/);
  });

  test('nothing found says so', async () => {
    const r = await cli(['--repo', 'alate', '--since', '2026-12-05']);
    expect(r.out).toMatch(/No untracked caveats/);
  });

  test('a failed read is exit 1, not an empty sweep', async () => {
    const r = await cli(['--repo', 'alate'], () => {
      throw Object.assign(new Error('x'), { stderr: 'HTTP 502' });
    });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/HTTP 502/);
  });

  test('a bad --since is a usage error', async () => {
    expect((await cli(['--since', 'last week'])).code).toBe(2);
  });
});
