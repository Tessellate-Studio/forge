// forge#239: a closed test reopened with no comment saying why sat open for
// eleven days (alate#1974), and every later drain read it as owner work. The
// rule is a reason comment at the reopen; dtq flags a reopen without one.

const {
  silentReopen,
  flagSilentReopens,
  STATUS,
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

  it('the same timeline without that reason comment is flagged at the reopen', () => {
    expect(silentReopen(without('reason'))).toEqual({
      reopenedAt: '2026-11-25T12:42:32.000Z',
    });
  });

  it('a comment hours after the reopen (a drain result, a new remark) is not its reason', () => {
    const late = without('reason');
    expect(late.some(e => e.created_at === '2026-11-25T18:27:59Z')).toBe(true);
    expect(silentReopen(late)).not.toBeNull();
  });

  it('a work-claim comment is not a reason', () => {
    const t = fx.timeline.filter(
      e =>
        !(e.event === 'commented' && e.id !== 'claim') ||
        e.created_at < '2026-11-25T12:42:32Z'
    );
    expect(t.some(e => e.id === 'claim')).toBe(true);
    expect(silentReopen(t)).toEqual({ reopenedAt: '2026-11-25T12:42:32.000Z' });
  });

  it('a reason posted with the reopen (just before it, "Reopen with comment") counts', () => {
    expect(
      silentReopen([
        { event: 'closed', created_at: '2026-11-25T12:40:04Z' },
        {
          event: 'commented',
          created_at: '2026-11-25T12:42:30Z',
          body: 'Reopened: x.',
        },
        { event: 'reopened', created_at: '2026-11-25T12:42:32Z' },
      ])
    ).toBeNull();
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
        { event: 'commented', created_at: '2026-11-01T01:01:00Z', body: 'why' },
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
  const item = (n, state, open = true) => ({
    testId: `alate#${n}`,
    state,
    open,
  });

  it('reads the timeline of OPEN tests only, one call each', async () => {
    const run = jest.fn(async args => {
      expect(args).toContain('--paginate');
      return JSON.stringify(
        args[1].includes('/issues/1/') ? without('reason') : fx.timeline
      );
    });
    const results = [
      repoResult([
        item(1, STATUS.OPEN),
        item(2, STATUS.FAILED),
        item(3, STATUS.DONE, false),
      ]),
    ];
    await flagSilentReopens(results, run);
    expect(run).toHaveBeenCalledTimes(2);
    run.mock.calls.forEach(([a]) =>
      expect(a[1]).toMatch(
        /^repos\/Tessellate-Studio\/alate\/issues\/[12]\/timeline\?per_page=100$/
      )
    );
    const [one, two, three] = results[0].items;
    expect(one.silentReopen).toEqual({
      reopenedAt: '2026-11-25T12:42:32.000Z',
    });
    expect(two.silentReopen).toBeNull();
    expect(three.silentReopen).toBeUndefined();
  });

  it('an unreadable timeline is reported as unknown on the repo, never as clean', async () => {
    const results = [repoResult([item(1, STATUS.OPEN)])];
    await flagSilentReopens(results, async () => '');
    expect(results[0].items[0].silentReopen).toBeUndefined();
    expect(results[0].reopenErrors).toEqual([
      expect.stringMatching(/^alate#1: /),
    ]);
  });

  it('skips a repo that could not be read at all', async () => {
    const run = jest.fn();
    await flagSilentReopens([{ key: 'alate', error: 'x' }], run);
    expect(run).not.toHaveBeenCalled();
  });
});
