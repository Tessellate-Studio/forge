'use strict';

const { mergeTarget } = require('../lib/merge-gate.js');

// The sanctioned manual route, exactly as standards/workflows.md spells it.
const gated = merge =>
  `gh pr checks 752 -R Tessellate-Studio/alate --watch >/dev/null && ${merge}`;

describe('mergeTarget — which PR a merge names (forge#104)', () => {
  it('reads the number and repo from the documented form', () => {
    expect(
      mergeTarget(gated('gh pr merge 752 -R Tessellate-Studio/alate --squash'))
    ).toEqual({ repo: 'Tessellate-Studio/alate', pr: '752', selector: null });
  });

  it('takes the PR from the merge, not from the checks before it', () => {
    const cmd =
      'gh pr checks 1 -R o/r --watch >/dev/null && gh pr merge 2 -R o/r --squash';
    expect(mergeTarget(cmd).pr).toBe('2');
  });

  it('reads --repo=, #N and flags in any order', () => {
    expect(mergeTarget('gh pr merge --squash --repo=o/r #41')).toEqual({
      repo: 'o/r',
      pr: '41',
      selector: null,
    });
  });

  it('does not mistake a quoted subject for the PR selector', () => {
    const cmd = 'gh pr merge --subject "fix 99 things" 752 -R o/r --squash';
    expect(mergeTarget(cmd)).toEqual({
      repo: 'o/r',
      pr: '752',
      selector: null,
    });
  });

  it('never reads a redirection as the PR', () => {
    expect(mergeTarget('gh pr merge --squash >/dev/null')).toEqual({
      repo: null,
      pr: null,
      selector: null,
    });
    expect(mergeTarget('gh pr merge --squash 2>&1')).toEqual({
      repo: null,
      pr: null,
      selector: null,
    });
  });

  it('reads a PR URL', () => {
    expect(
      mergeTarget(
        'gh pr merge https://github.com/Tessellate-Studio/loom/pull/131 --squash'
      )
    ).toEqual({ repo: 'Tessellate-Studio/loom', pr: '131', selector: null });
  });

  it('leaves repo and number unstated when the command does not state them', () => {
    expect(mergeTarget('gh pr merge --squash')).toEqual({
      repo: null,
      pr: null,
      selector: null,
    });
    expect(mergeTarget('gh pr merge fix/some-branch --squash')).toEqual({
      repo: null,
      pr: null,
      selector: 'fix/some-branch',
    });
  });

  it('reads the REST merge path', () => {
    expect(
      mergeTarget(
        "gh api -X PUT 'repos/Tessellate-Studio/alate/pulls/752/merge'"
      )
    ).toEqual({ repo: 'Tessellate-Studio/alate', pr: '752', selector: null });
  });

  it('returns null for what it cannot read — never a guess', () => {
    expect(mergeTarget('ls -la')).toBeNull();
    expect(
      mergeTarget(
        "gh api graphql -f query='mutation { mergePullRequest(input: {}) { clientMutationId } }'"
      )
    ).toBeNull();
  });
});

// forge#218: the lookup was `gh pr view <selector>`, which goes through
// GraphQL and fails in a cloud session, so the device-test check read every
// cloud merge as "could not tell which PR". It reads REST now.
describe('prNumberFor — the PR a selector or the current branch names (forge#218)', () => {
  const { prNumberFor } = require('../lib/merge-gate.js');
  const pulls = rows =>
    jest.fn(async args => {
      expect(args[0]).toBe('api');
      expect(args.join(' ')).toMatch(/^api repos\/o\/r\/pulls\?head=o%3A/);
      return JSON.stringify(rows);
    });
  const noBranch = async () => null;

  it('a number is the number, with no call', async () => {
    const run = jest.fn();
    await expect(
      prNumberFor('752', 'o/r', { run, currentBranch: noBranch })
    ).resolves.toBe('752');
    expect(run).not.toHaveBeenCalled();
  });

  it('a PR URL gives its number, with no call', async () => {
    const run = jest.fn();
    await expect(
      prNumberFor('https://github.com/o/r/pull/31', 'o/r', {
        run,
        currentBranch: noBranch,
      })
    ).resolves.toBe('31');
    expect(run).not.toHaveBeenCalled();
  });

  it('a branch name is read by REST', async () => {
    const run = pulls([{ number: 9, state: 'open', head: {}, base: {} }]);
    await expect(
      prNumberFor('fix/x', 'o/r', { run, currentBranch: noBranch })
    ).resolves.toBe('9');
  });

  it('no selector reads the current branch', async () => {
    const run = pulls([{ number: 4, state: 'open', head: {}, base: {} }]);
    await expect(
      prNumberFor(null, 'o/r', { run, currentBranch: async () => 'feat/y' })
    ).resolves.toBe('4');
    expect(run.mock.calls[0][0].join(' ')).toMatch(/head=o%3Afeat%2Fy/);
  });

  it('a branch with no PR, or a failed read, is null (the caller reads that as unknown)', async () => {
    await expect(
      prNumberFor('none', 'o/r', { run: pulls([]), currentBranch: noBranch })
    ).resolves.toBeNull();
    const failing = jest.fn(async () => {
      throw new Error('HTTP 502');
    });
    await expect(
      prNumberFor('x', 'o/r', { run: failing, currentBranch: noBranch })
    ).resolves.toBeNull();
    await expect(
      prNumberFor(null, 'o/r', { run: failing, currentBranch: noBranch })
    ).resolves.toBeNull();
  });
});
