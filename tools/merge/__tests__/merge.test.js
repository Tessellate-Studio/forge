// forge-merge: one merge command for every repo (forge#222).
//
// Wait for checks (checks-gate), ask the device-test queue, run the repo's
// own pre-merge checks, merge by REST pinned to the head that was checked,
// then confirm from the PR's STATE, never an exit code. Every dependency is
// injected, so nothing here reaches GitHub.

const {
  mergePr,
  readStart,
  pinnedMerge,
  RESULT,
  EXIT,
  parsePreMerge,
} = require('../lib/merge');

const pull = (over = {}) => ({
  number: 7,
  state: 'OPEN',
  headRefOid: 'abc123',
  baseRefName: 'master',
  mergeable: true,
  ...over,
});

/** A world where every step passes; each test changes one thing. */
function world(over = {}) {
  const calls = [];
  const views = over.views || [
    pull(),
    pull(),
    pull({ state: 'MERGED', mergeCommit: 'def456' }),
  ];
  let viewAt = 0;
  const deps = {
    prView: async () => {
      calls.push('view');
      const v = views[Math.min(viewAt, views.length - 1)];
      viewAt += 1;
      if (v instanceof Error) {
        throw v;
      }
      return v;
    },
    gate: async sha => {
      calls.push(`gate:${sha}`);
      return over.gate || { code: 0, line: 'RESULT: GREEN — 3/3 passed' };
    },
    device: async () => {
      calls.push('device');
      return over.device || { status: 'clear', detail: 'no open device test' };
    },
    loadPreMerge: async start => {
      calls.push(`load:${start.baseRefName}`);
      if (over.loadFails) {
        throw new Error(over.loadFails);
      }
      return over.preMerge || [];
    },
    runCheck: async check => {
      calls.push(`check:${check.name}`);
      return over.runCheck ? over.runCheck(check) : { code: 0, output: '' };
    },
    merge: async sha => {
      calls.push(`merge:${sha}`);
      if (over.mergeFails) {
        throw Object.assign(new Error(over.mergeFails), {
          stderr: over.mergeFails,
        });
      }
      return { merged: true };
    },
    sleep: async () => {
      calls.push('sleep');
    },
    log: () => {},
  };
  return { deps, calls };
}

const run = async over => {
  const { deps, calls } = world(over);
  const out = await mergePr({ repo: 'o/r', pr: '7', ...deps });
  return { ...out, calls };
};

describe('the happy path', () => {
  it('gates, checks the device queue, runs the repo checks, merges pinned to the checked head, confirms by state', async () => {
    const out = await run({
      preMerge: [{ name: 'log keys', run: ['node', 'x.mjs', '{pr}'] }],
    });
    expect(out).toMatchObject({ result: RESULT.MERGED, code: EXIT.MERGED });
    expect(out.line).toBe('RESULT: MERGED — def456');
    expect(out.calls).toEqual([
      'view',
      'load:master',
      'gate:abc123',
      'device',
      'check:log keys',
      'view',
      'merge:abc123',
      'view',
    ]);
  });
});

describe('stops before merging', () => {
  it.each([
    [
      { views: [pull({ state: 'MERGED', mergeCommit: 'm' })] },
      RESULT.MERGED,
      'already merged before this run',
    ],
    [
      { views: [pull({ state: 'CLOSED' })] },
      RESULT.CLOSED,
      'closed without merging',
    ],
    [{ views: [new Error('HTTP 404')] }, RESULT.UNKNOWN, 'could not read'],
    // Promoting a draft is the owner's call: stop now, not after a 2 h wait.
    [{ views: [pull({ isDraft: true })] }, RESULT.REFUSED, 'draft'],
  ])('on the PR state %#', async (over, result, words) => {
    const out = await run(over);
    expect(out.result).toBe(result);
    expect(out.line).toMatch(words);
    expect(out.calls.some(c => c.startsWith('merge'))).toBe(false);
  });

  it.each([
    [10, RESULT.CHECKS_RED],
    [11, RESULT.NO_CHECKS],
    [12, RESULT.TIMED_OUT],
    [1, RESULT.UNKNOWN],
  ])('on checks-gate exit %i', async (code, result) => {
    const out = await run({ gate: { code, line: 'RESULT: something' } });
    expect(out.result).toBe(result);
    // forge-merge's own words on the RESULT line; checks-gate's line is detail.
    expect(out.line).toMatch(`RESULT: ${result} — `);
    expect(out.detail).toBe('RESULT: something');
    expect(out.calls).not.toContain('device');
  });

  it('when an open device test still verifies the PR (the merge-gate hook rule, forge#104)', async () => {
    const out = await run({
      device: {
        status: 'pending',
        detail: 'alate#2148 is open',
        refusal: 'the shared refusal text',
      },
    });
    expect(out).toMatchObject({ result: RESULT.REFUSED, code: EXIT.REFUSED });
    expect(out.line).toMatch('alate#2148 is open');
    // The same text the merge-gate hook shows (verification.deviceRefusal).
    expect(out.detail).toBe('the shared refusal text');
  });

  it('when the device queue cannot be read: unknown is not clear', async () => {
    const out = await run({
      device: { status: 'unknown', detail: 'HTTP 502' },
    });
    expect(out.result).toBe(RESULT.UNKNOWN);
  });

  it('when the checks cannot be loaded from the base branch: unknown, not none', async () => {
    const out = await run({
      loadFails: '.forge/merge.json: preMerge must be …',
    });
    expect(out.result).toBe(RESULT.UNKNOWN);
    // Before the CI wait, not two hours after it.
    expect(out.calls.some(c => c.startsWith('gate'))).toBe(false);
    expect(out.line).toMatch('.forge/merge.json');
    expect(out.calls.some(c => c.startsWith('merge'))).toBe(false);
  });

  it('when a repo check refuses (non-zero exit), with its output', async () => {
    const out = await run({
      preMerge: [{ name: 'log keys', run: ['node', 'x.mjs', '{pr}'] }],
      runCheck: () => ({ code: 1, output: 'key 2026-11-30c taken on master' }),
    });
    expect(out.result).toBe(RESULT.REFUSED);
    expect(out.line).toMatch('log keys');
    expect(out.detail).toMatch('taken on master');
  });

  it('any non-zero exit refuses (a crash exits 1 too), with the output to tell them apart', async () => {
    const out = await run({
      preMerge: [{ name: 'log keys', run: ['node', 'x.mjs'] }],
      runCheck: () => ({ code: 3, output: 'gh failed' }),
    });
    expect(out.result).toBe(RESULT.REFUSED);
    expect(out.line).toMatch('exit 3');
    expect(out.detail).toBe('gh failed');
  });

  it('a check that could not start or finish (no exit code) is unknown', async () => {
    const out = await run({
      preMerge: [{ name: 'log keys', run: ['nope'] }],
      runCheck: () => ({ code: null, output: 'spawn nope ENOENT' }),
    });
    expect(out.result).toBe(RESULT.UNKNOWN);
  });
});

describe('after the merge call, the state decides', () => {
  it('reads the state at once and does not wait when it is already MERGED', async () => {
    const out = await run({});
    expect(out.result).toBe(RESULT.MERGED);
    expect(out.calls).not.toContain('sleep');
  });

  it('a PR still OPEN after the call gets one pause and one more read', async () => {
    const out = await run({
      views: [
        pull(),
        pull(),
        pull(),
        pull({ state: 'MERGED', mergeCommit: 'late1' }),
      ],
    });
    expect(out.line).toBe('RESULT: MERGED — late1');
    expect(out.calls.slice(-3)).toEqual(['view', 'sleep', 'view']);
  });

  it('a refused merge with a conflict says CONFLICTING', async () => {
    const out = await run({
      views: [
        pull(),
        pull(),
        pull({ mergeable: false, mergeableState: 'dirty' }),
      ],
      mergeFails: 'HTTP 405: Pull Request is not mergeable',
    });
    expect(out.result).toBe(RESULT.REFUSED);
    expect(out.line).toBe(
      'RESULT: REFUSED — PR still OPEN (mergeable: CONFLICTING)'
    );
    expect(out.detail).toMatch('HTTP 405');
  });

  it('a merge call that errored but merged is MERGED (the state, not the exit code)', async () => {
    const out = await run({ mergeFails: 'local branch delete failed' });
    expect(out.result).toBe(RESULT.MERGED);
  });

  it('the head moved after the checks: the pinned merge refuses and says so', async () => {
    const out = await run({
      views: [pull(), pull({ headRefOid: 'new999' }), pull()],
    });
    expect(out.result).toBe(RESULT.REFUSED);
    expect(out.line).toMatch('head moved');
    expect(out.calls.some(c => c.startsWith('merge'))).toBe(false);
  });

  it.each([
    ['CLOSED', RESULT.CLOSED],
    ['MERGED', RESULT.MERGED],
  ])(
    'closed or merged by someone else during the wait (%s): no merge call',
    async (state, result) => {
      const out = await run({ views: [pull(), pull({ state })] });
      expect(out.result).toBe(result);
      expect(out.line).toMatch('during this run');
      expect(out.calls.some(c => c.startsWith('merge'))).toBe(false);
    }
  );
});

describe('GitHub must say the PR can merge before any merge call (forge#229)', () => {
  // alate#2233: a dry run said WOULD MERGE on a PR GitHub flagged as
  // conflicting, because mergeability was read only after the merge call.
  it.each([[false], [true]])(
    'a conflict refuses with no merge call (dry run: %s)',
    async dryRun => {
      const { deps, calls } = world({
        views: [pull(), pull({ mergeable: false, mergeableState: 'dirty' })],
      });
      const out = await mergePr({ repo: 'o/r', pr: '7', ...deps, dryRun });
      expect(out.result).toBe(RESULT.REFUSED);
      expect(out.line).toBe(
        'RESULT: REFUSED — o/r#7 conflicts with master; merge master into it, then run again'
      );
      expect(calls.some(c => c.startsWith('merge'))).toBe(false);
    }
  );

  it('waits while GitHub is still working it out, then goes on', async () => {
    const out = await run({
      views: [
        pull(),
        pull({ mergeable: null }),
        pull(),
        pull({ state: 'MERGED', mergeCommit: 'def456' }),
      ],
    });
    expect(out.result).toBe(RESULT.MERGED);
    expect(out.calls.slice(-5)).toEqual([
      'view',
      'sleep',
      'view',
      'merge:abc123',
      'view',
    ]);
  });

  it('a mergeability GitHub never works out is unknown, not mergeable', async () => {
    const out = await run({ views: [pull(), pull({ mergeable: null })] });
    expect(out.result).toBe(RESULT.UNKNOWN);
    expect(out.line).toMatch('could not tell whether o/r#7 can merge');
    expect(out.calls.some(c => c.startsWith('merge'))).toBe(false);
    expect(out.calls.filter(c => c === 'sleep').length).toBeGreaterThan(0);
  });
});

describe('parsePreMerge — the repo declares its own checks (.forge/merge.json)', () => {
  it('no file is no checks', () => {
    expect(parsePreMerge(null)).toEqual([]);
  });

  it('reads named argument lists', () => {
    const checks = [
      { name: 'log keys', run: ['node', 'scripts/log-key-clash.mjs', '{pr}'] },
    ];
    expect(parsePreMerge(JSON.stringify({ preMerge: checks }))).toEqual(checks);
  });

  it.each([
    ['{not json'],
    ['null'],
    ['[]'],
    [JSON.stringify({ preMerge: [{ name: 'x', run: 'node a.mjs' }] })],
    [JSON.stringify({ preMerge: [{ run: ['node'] }] })],
    // A misspelt key would otherwise read as "no checks": a silent pass.
    [JSON.stringify({ premerge: [{ name: 'x', run: ['node'] }] })],
    [JSON.stringify({})],
  ])('refuses a malformed file rather than skipping its checks: %s', text => {
    expect(() => parsePreMerge(text)).toThrow(/\.forge\/merge\.json/);
  });
});

// forge#227: safe-merge merges through this same step, so it is tested on
// its own: given the commit the checks passed on, merge exactly that commit
// and let the PR's state decide.
describe('pinnedMerge — the step both merge routes share', () => {
  const step = async (views, { mergeFails } = {}) => {
    const calls = [];
    let at = 0;
    const out = await pinnedMerge({
      repo: 'o/r',
      pr: '7',
      sha: 'abc123',
      prView: async () => {
        calls.push('view');
        const v = views[Math.min(at, views.length - 1)];
        at += 1;
        return v;
      },
      merge: async sha => {
        calls.push(`merge:${sha}`);
        if (mergeFails) {
          throw Object.assign(new Error(mergeFails), { stderr: mergeFails });
        }
      },
      sleep: async () => calls.push('sleep'),
    });
    return { ...out, calls };
  };

  it('merges the checked commit and reports the merge commit', async () => {
    const out = await step([
      pull(),
      pull({ state: 'MERGED', mergeCommit: 'm1' }),
    ]);
    expect(out.line).toBe('RESULT: MERGED — m1');
    expect(out.calls).toEqual(['view', 'merge:abc123', 'view']);
  });

  it('refuses without a merge call when the head moved past the checked commit', async () => {
    const out = await step([pull({ headRefOid: 'pushed1' })]);
    expect(out.result).toBe(RESULT.REFUSED);
    expect(out.line).toMatch('head moved from abc123 to pushed1');
    expect(out.calls).toEqual(['view']);
  });

  it("a merge call that errors while the PR merged is MERGED, but not this run's merge", async () => {
    const out = await step(
      [pull(), pull({ state: 'MERGED', mergeCommit: 'm2' })],
      {
        mergeFails: 'socket hang up',
      }
    );
    expect(out.result).toBe(RESULT.MERGED);
    expect(out.mergedHere).toBe(false);
  });

  it('marks whose merge it was: this run, or someone else meanwhile (no ledger row for that)', async () => {
    const mine = await step([
      pull(),
      pull({ state: 'MERGED', mergeCommit: 'm3' }),
    ]);
    expect(mine.mergedHere).toBe(true);
    const theirs = await step([pull({ state: 'MERGED' })]);
    expect(theirs.result).toBe(RESULT.MERGED);
    expect(theirs.mergedHere).toBe(false);
    expect(theirs.calls).toEqual(['view']);
  });

  it('a push that lands between the re-read and the merge call says the head moved', async () => {
    const out = await step([pull(), pull({ headRefOid: 'late2' })], {
      mergeFails:
        'HTTP 409: Head branch was modified. Review and try the merge again.',
    });
    expect(out.result).toBe(RESULT.REFUSED);
    expect(out.line).toMatch('the head moved during the merge call');
  });

  it('a merge call that succeeds while the PR stays open is REFUSED, with why', async () => {
    const out = await step([pull(), pull({ mergeableState: 'blocked' })]);
    expect(out.result).toBe(RESULT.REFUSED);
    expect(out.line).toMatch('PR still OPEN (mergeable: BLOCKED)');
    expect(out.calls).toContain('sleep');
  });
});

describe('readStart — the first step both merge routes share', () => {
  const start = view => readStart(async () => view, 'o/r#7');

  it('gives the PR to merge when it is open and not a draft', async () => {
    await expect(start(pull())).resolves.toEqual({ start: pull() });
  });

  it.each([
    [pull({ state: 'MERGED' }), RESULT.MERGED, 'already merged'],
    [pull({ state: 'CLOSED' }), RESULT.CLOSED, 'closed without merging'],
    [pull({ isDraft: true }), RESULT.REFUSED, 'draft'],
  ])('stops on %#', async (view, result, words) => {
    const { fail } = await start(view);
    expect(fail.result).toBe(result);
    expect(fail.line).toMatch(words);
    expect(fail.mergedHere).toBe(false);
  });
});

describe('--dry-run: every gate, then stop (a shadow next to another route)', () => {
  it('runs every gate and the head re-read, then stops before the merge call', async () => {
    const { deps, calls } = world({
      preMerge: [{ name: 'log keys', run: ['node', 'x.mjs', '{pr}'] }],
    });
    const out = await mergePr({ repo: 'o/r', pr: '7', ...deps, dryRun: true });
    expect(out.line).toBe('RESULT: WOULD MERGE — abc123');
    expect(out.code).toBe(0);
    expect(out.mergedHere).toBe(false);
    expect(calls).toEqual([
      'view',
      'load:master',
      'gate:abc123',
      'device',
      'check:log keys',
      'view',
    ]);
  });

  it('still refuses what a real run would refuse', async () => {
    const { deps } = world({
      runCheck: () => ({ code: 1, output: 'clash' }),
      preMerge: [{ name: 'k', run: ['x'] }],
    });
    const out = await mergePr({ repo: 'o/r', pr: '7', ...deps, dryRun: true });
    expect(out.result).toBe(RESULT.REFUSED);
  });
});
