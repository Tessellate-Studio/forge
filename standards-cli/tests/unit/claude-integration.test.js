// forge#218: the PR comments went out as `execSync(`gh pr comment N --body
// "${text}"`)`. That is GraphQL (refused in a cloud session) and a shell
// string: a review suggestion holding `"` or `$(…)` broke out of the quotes
// and ran (OWASP A03). Comments now go by REST, the body as JSON on stdin,
// with no shell anywhere.

const ClaudeIntegration = require('../../lib/integrations/claude-integration');

function fakeRun({
  origin = 'git@github.com:Tessellate-Studio/alate.git',
  fail,
} = {}) {
  const calls = [];
  const run = (cmd, args, opts = {}) => {
    calls.push({ cmd, args, input: opts.input, shell: opts.shell });
    if (cmd === 'git') {
      return `${origin}\n`;
    }
    if (fail) {
      throw new Error(fail);
    }
    return '{}';
  };
  run.calls = calls;
  return run;
}

describe('ClaudeIntegration comments by REST, with no shell (forge#218)', () => {
  it("posts to the issues endpoint of the checkout's repo, the body on stdin", async () => {
    const run = fakeRun();
    const claude = new ClaudeIntegration({ run });
    await claude.requestReview(12, '/repo');
    const ghCall = run.calls.find(c => c.cmd === 'gh');
    expect(ghCall.args).toEqual([
      'api',
      '-X',
      'POST',
      'repos/Tessellate-Studio/alate/issues/12/comments',
      '--input',
      '-',
    ]);
    expect(JSON.parse(ghCall.input).body).toMatch(/Please review this PR/);
    expect(ghCall.shell).toBeFalsy();
  });

  it('a suggestion that looks like shell reaches GitHub as text, never runs', async () => {
    const run = fakeRun();
    const claude = new ClaudeIntegration({ run });
    const evil = '"; $(touch /tmp/pwned) `id` "';
    await claude.createReviewComment(
      5,
      [{ priority: 'low', line: 1, suggestion: evil }],
      '/repo'
    );
    const ghCall = run.calls.find(c => c.cmd === 'gh');
    expect(JSON.parse(ghCall.input).body).toContain(evil);
    expect(ghCall.args.join(' ')).not.toContain('touch');
  });

  it('reads an https origin too', async () => {
    const run = fakeRun({ origin: 'https://github.com/o/r.git' });
    await new ClaudeIntegration({ run }).requestReview(3, '/repo');
    expect(run.calls.find(c => c.cmd === 'gh').args[3]).toBe(
      'repos/o/r/issues/3/comments'
    );
  });

  it.each([
    ['git@github-work:o/r.git'],
    ['http://proxy@127.0.0.1:8080/git/o/r'],
    ['https://github.com/o/r/'],
  ])(
    'reads owner/name from an origin without github.com in it: %s',
    async origin => {
      const run = fakeRun({ origin });
      await new ClaudeIntegration({ run }).requestReview(3, '/repo');
      expect(run.calls.find(c => c.cmd === 'gh').args[3]).toBe(
        'repos/o/r/issues/3/comments'
      );
    }
  );

  it('a failed post is reported, not thrown', async () => {
    const result = await new ClaudeIntegration({
      run: fakeRun({ fail: 'HTTP 403' }),
    }).requestReview(3, '/repo');
    expect(result.success).toBe(false);
  });

  it('checks readiness with a real call, not `gh auth status` (forge#202)', async () => {
    const run = fakeRun();
    const status = await new ClaudeIntegration({ run }).checkIntegration();
    expect(status).toMatchObject({ available: true, authenticated: true });
    expect(run.calls.map(c => c.args.join(' '))).toEqual([
      '--version',
      'api rate_limit',
    ]);
  });
});
