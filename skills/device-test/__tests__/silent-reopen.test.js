// forge#239: a closed test reopened with no comment saying why sat open for
// eleven days (alate#1974), and every later drain read it as owner work. The
// rule is a `Reopened: <why>` comment; dtq flags a reopen without one.

const {
  silentReopen,
  flagSilentReopens,
  itemFromIssue,
} = require('../scripts/queue-lib');

const fx = require('./fixtures/forge-239-reopen-timeline.json');

const without = id => fx.timeline.filter(e => e.id !== id);

describe('silentReopen (forge#239)', () => {
  it('a test never reopened is not flagged', () => {
    expect(
      silentReopen([{ event: 'commented', created_at: '2026-11-01T00:00:00Z' }])
    ).toBeNull();
    expect(silentReopen([])).toBeNull();
    expect(silentReopen(undefined)).toBeNull();
  });

  it('alate#1974 as it was: the reopen had a reason comment, so it is not flagged', () => {
    expect(silentReopen(fx.timeline)).toBeNull();
  });

  it('without that reason it is flagged: the work claim, drain result and later remark after it are not reasons', () => {
    expect(silentReopen(without('reason'))).toEqual({
      reopenedAt: '2026-11-25T12:42:32.000Z',
    });
  });

  it('a reason posted later, in answer to the flag, clears it', () => {
    const t = [
      ...without('reason'),
      {
        event: 'commented',
        created_at: '2026-12-06T10:00:00Z',
        body: 'Reopened: the deck state step was never run.',
      },
    ];
    expect(silentReopen(t)).toBeNull();
  });

  it('a comment sharing the close second, listed after it, is not the reason', () => {
    expect(
      silentReopen([
        { event: 'closed', created_at: '2026-11-25T12:40:04Z' },
        {
          event: 'commented',
          created_at: '2026-11-25T12:40:04Z',
          body: 'Reopened later if the build moves.',
        },
        { event: 'reopened', created_at: '2026-11-25T12:41:00Z' },
      ])
    ).toEqual({ reopenedAt: '2026-11-25T12:41:00.000Z' });
  });

  it('a reason posted after the close but before the reopen counts', () => {
    expect(
      silentReopen([
        { event: 'closed', created_at: '2026-11-25T12:40:04Z' },
        {
          event: 'commented',
          created_at: '2026-11-25T12:41:00Z',
          body: 'Reopened: x.',
        },
        { event: 'reopened', created_at: '2026-11-25T12:47:00Z' },
      ])
    ).toBeNull();
  });

  it('a comment asking why, or quoting the flag, is not a reason', () => {
    [
      'Reopened with no reason given. Why?',
      'REOPENED? on dtq',
      'Reopened:',
    ].forEach(body =>
      expect(
        silentReopen([
          { event: 'closed', created_at: '2026-11-25T12:40:04Z' },
          { event: 'reopened', created_at: '2026-11-25T12:41:00Z' },
          { event: 'commented', created_at: '2026-11-25T13:00:00Z', body },
        ])
      ).not.toBeNull()
    );
  });

  it('the closing comment is never read as the reason for the reopen after it', () => {
    expect(
      silentReopen([
        {
          event: 'commented',
          created_at: '2026-11-25T12:40:00Z',
          body: 'Closing.',
        },
        { event: 'closed', created_at: '2026-11-25T12:40:04Z' },
        { event: 'reopened', created_at: '2026-11-25T12:40:30Z' },
      ])
    ).toEqual({ reopenedAt: '2026-11-25T12:40:30.000Z' });
  });

  it('only the LAST reopen counts: an explained old reopen does not excuse a new one', () => {
    expect(
      silentReopen([
        { event: 'closed', created_at: '2026-11-01T00:00:00Z' },
        { event: 'reopened', created_at: '2026-11-01T01:00:00Z' },
        {
          event: 'commented',
          created_at: '2026-11-01T01:01:00Z',
          body: 'Reopened: why',
        },
        { event: 'closed', created_at: '2026-11-02T00:00:00Z' },
        { event: 'reopened', created_at: '2026-11-02T01:00:00Z' },
      ])
    ).toEqual({ reopenedAt: '2026-11-02T01:00:00.000Z' });
  });
});

describe('flagSilentReopens — the board read (forge#239)', () => {
  const repoResult = items => ({
    key: 'alate',
    repo: 'Tessellate-Studio/alate',
    items,
  });
  const issue = (number, state, stateReason, labels = []) =>
    itemFromIssue(
      {
        number,
        state,
        state_reason: stateReason,
        title: 't',
        html_url: `https://github.com/Tessellate-Studio/alate/issues/${number}`,
        created_at: '2026-11-19T00:00:00Z',
        labels: ['device-test', ...labels].map(name => ({ name })),
        body: '',
      },
      'alate'
    );

  it('reads a timeline only for open tests GitHub marks reopened', async () => {
    const run = jest.fn(async args =>
      JSON.stringify(
        args[1].includes('/issues/1/') ? without('reason') : fx.timeline
      )
    );
    const results = [
      repoResult([
        issue(1, 'open', 'reopened'),
        issue(2, 'open', 'reopened', ['failed']),
        issue(3, 'open', null),
        issue(4, 'closed', 'completed'),
      ]),
    ];
    await flagSilentReopens(results, run);
    expect(run.mock.calls.map(([a]) => a)).toEqual([
      [
        'api',
        'repos/Tessellate-Studio/alate/issues/1/timeline?per_page=100',
        '--paginate',
      ],
      [
        'api',
        'repos/Tessellate-Studio/alate/issues/2/timeline?per_page=100',
        '--paginate',
      ],
    ]);
    const [one, two, three, four] = results[0].items;
    expect(one.silentReopen).toEqual({
      reopenedAt: '2026-11-25T12:42:32.000Z',
    });
    expect(two.silentReopen).toBeNull();
    expect(three.silentReopen).toBeUndefined();
    expect(four.silentReopen).toBeUndefined();
    expect(results[0].reopenErrors).toBeUndefined();
  });

  it('an unreadable timeline is reported on the repo, never as clean', async () => {
    const results = [repoResult([issue(1, 'open', 'reopened')])];
    await flagSilentReopens(results, async () => '');
    expect(results[0].items[0].silentReopen).toBeUndefined();
    expect(results[0].reopenErrors).toEqual([
      expect.stringMatching(/^alate#1: /),
    ]);
  });

  it('keeps at most four timeline reads in flight', async () => {
    let inFlight = 0;
    let peak = 0;
    const run = async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise(resolve => setTimeout(resolve, 5));
      inFlight -= 1;
      return '[]';
    };
    const items = Array.from({ length: 10 }, (_, k) =>
      issue(k, 'open', 'reopened')
    );
    await flagSilentReopens([repoResult(items)], run);
    expect(peak).toBe(4);
  });

  it('skips a repo that could not be read at all', async () => {
    const run = jest.fn();
    await flagSilentReopens([{ key: 'alate', error: 'x' }], run);
    expect(run).not.toHaveBeenCalled();
  });
});
