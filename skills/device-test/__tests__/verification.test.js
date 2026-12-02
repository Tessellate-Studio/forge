const {
  UNVERIFIED_LABEL,
  deviceRefusal,
  trackedRepo,
  deviceVerification,
} = require('../scripts/verification');

// REST issue shape, as fetchLabelledIssues receives it. The body line is the
// one `dtq enqueue` writes, so the PR edge is parsed the way real tests carry it.
const test = (number, pr, over = {}) => ({
  number,
  title: `[device-test] test ${number}`,
  state: 'open',
  labels: [{ name: 'device-test' }],
  body: `- **Verifies:** #${pr} (\`8d3ce08\`)\n- **Steps:**\n  - [ ] 1. x`,
  ...over,
});

const alate = trackedRepo('Tessellate-Studio/alate');
const verdict = over =>
  deviceVerification({
    repoDef: alate,
    pr: 752,
    prLabels: [],
    issues: [],
    ...over,
  });

describe('trackedRepo', () => {
  it('knows the four queues and nothing else', () => {
    expect(trackedRepo('Tessellate-Studio/alate').key).toBe('alate');
    expect(trackedRepo('tessellate-studio/LOOM').key).toBe('loom');
    expect(trackedRepo('Tessellate-Studio/forge')).toBeNull();
  });
});

describe('deviceVerification', () => {
  it('refuses a PR an open device test verifies (forge#104 — alate#670 shape)', () => {
    const out = verdict({ issues: [test(784, 752), test(783, 738)] });
    expect(out.status).toBe('pending');
    expect(out.tests).toEqual(['alate#784']);
    expect(out.detail).toBe('alate#784 verifies #752 and is still open');
  });

  it('names every open test that verifies it', () => {
    const out = verdict({ issues: [test(781, 752), test(782, 752)] });
    expect(out.status).toBe('pending');
    expect(out.detail).toBe(
      'alate#781, alate#782 verify #752 and are still open'
    );
  });

  it('clears when the open tests verify other PRs', () => {
    expect(verdict({ issues: [test(783, 738)] }).status).toBe('clear');
  });

  it('does not let #75 match a test that verifies #752', () => {
    const out = deviceVerification({
      repoDef: alate,
      pr: 75,
      prLabels: [],
      issues: [test(784, 752)],
    });
    expect(out.status).toBe('clear');
  });

  it('ignores closed tests and pull requests wearing the label', () => {
    const out = verdict({
      issues: [
        test(780, 752, { state: 'closed', state_reason: 'completed' }),
        test(790, 752, { pull_request: { url: 'x' } }),
      ],
    });
    expect(out.status).toBe('clear');
  });

  it('clears a labelled PR, and the evidence still names what is open', () => {
    const out = verdict({
      issues: [test(784, 752)],
      prLabels: ['enhancement', UNVERIFIED_LABEL],
    });
    expect(out.status).toBe('clear');
    expect(out.detail).toContain('device-unverified');
    expect(out.detail).toContain('alate#784 still open');
  });

  it('is unknown, never clear, when the read failed', () => {
    expect(verdict({ error: 'Command failed' }).status).toBe('unknown');
    expect(verdict({ issues: undefined }).status).toBe('unknown');
    expect(verdict({ prLabels: undefined }).status).toBe('unknown');
  });

  it('clears a repo with no device-test queue without needing a read', () => {
    const out = deviceVerification({ repoDef: null, pr: 1 });
    expect(out.status).toBe('clear');
  });
});

describe('deviceRefusal — one text for every gate (the hook, forge-merge)', () => {
  const text = deviceRefusal({
    detail: 'alate#2148 is open',
    repo: 'o/r',
    pr: 7,
  });

  it('names the test, and both REST steps: create the label, then add it', () => {
    expect(text).toMatch('alate#2148 is open');
    expect(text).toMatch(
      `gh api -X POST repos/o/r/labels -f name='${UNVERIFIED_LABEL}'`
    );
    expect(text).toMatch(
      `gh api -X POST repos/o/r/issues/7/labels -f 'labels[]=${UNVERIFIED_LABEL}'`
    );
  });

  it('warns against adding the label only to get past the gate', () => {
    expect(text).toMatch('Do not add the label just to get past this gate');
  });
});

// Owner, 2026-12-02 (alate#2228 / #2175): many device tests can only run once
// the change has reached the phone, and "test right after the train" is fine.
// So a test can say when it runs, and whether the change is behind a flag.
describe('deviceVerification: when a test can run, and flagged changes', () => {
  const withBody = (number, pr, extra) =>
    test(number, pr, {
      body: `- **Verifies:** #${pr} (\`8d3ce08\`)\n${extra}\n- **Steps:**\n  - [ ] 1. x`,
    });

  it('clears a PR whose only open test runs after ship, and says why', () => {
    const out = verdict({
      issues: [withBody(784, 752, '- **Runs:** after ship')],
    });
    expect(out.status).toBe('clear');
    expect(out.detail).toMatch(/alate#784 runs after ship/);
  });

  it('clears a PR whose change is behind a flag, and names the flag', () => {
    const out = verdict({
      issues: [withBody(784, 752, '- **Behind flag:** V2')],
    });
    expect(out.status).toBe('clear');
    expect(out.detail).toMatch(/alate#784 .*behind V2/);
  });

  it('still refuses an unflagged change whose test can run before the merge', () => {
    const out = verdict({
      issues: [withBody(784, 752, '- **Runs:** before merge')],
    });
    expect(out.status).toBe('pending');
  });

  it('does not let a non-name flag ("none", a stray --flag) clear the gate', () => {
    for (const bad of ['none', '--step', '-']) {
      expect(
        verdict({ issues: [withBody(784, 752, `- **Behind flag:** ${bad}`)] })
          .status
      ).toBe('pending');
    }
  });

  it('still refuses a test with neither mark (every test written before this)', () => {
    expect(verdict({ issues: [test(784, 752)] }).status).toBe('pending');
  });

  it('refuses when any one of several tests still blocks, naming only that one', () => {
    const out = verdict({
      issues: [withBody(784, 752, '- **Runs:** after ship'), test(785, 752)],
    });
    expect(out.status).toBe('pending');
    expect(out.detail).toMatch(/alate#785/);
    expect(out.detail).not.toMatch(/alate#784/);
  });
});
