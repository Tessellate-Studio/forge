const {
  areasFor,
  areasFrom,
  filingProblems,
  shortRepo,
} = require('../lib/filing');

describe('the filing rule every new issue meets (forge#188, forge#189)', () => {
  it('reads a repo by short or owner/name', () => {
    expect(shortRepo('Tessellate-Studio/alate')).toBe('alate');
    expect(shortRepo('alate.git')).toBe('alate');
    expect(areasFor('Tessellate-Studio/loom')).toContain('admin-ui');
    expect(areasFor('forge')).toEqual([]);
  });

  it('needs exactly one P0–P3 label, with or without its emoji', () => {
    expect(filingProblems('forge', ['🟡 P2', 'bug'])).toEqual([]);
    expect(filingProblems('forge', ['bug'])[0]).toMatch(/got none/);
    expect(filingProblems('forge', ['P1', 'P2'])[0]).toMatch(/got P1, P2/);
    expect(filingProblems('forge', ['P4'])[0]).toMatch(/P0–P3/);
  });

  it('needs an area only where the repo has area labels', () => {
    expect(filingProblems('alate', ['P2'])).toEqual([
      expect.stringMatching(/^an area label, one of: mobile, backend/),
    ]);
    expect(filingProblems('alate', ['P2', 'mobile'])).toEqual([]);
    expect(filingProblems('badige', ['P2'])).toEqual([]);
  });

  it("copies only the repo's own areas, first seen first, once", () => {
    expect(
      areasFrom('alate', [
        ['P1', 'backend'],
        ['api', 'mobile', 'backend'],
      ])
    ).toEqual(['backend', 'mobile']);
    expect(areasFrom('forge', [['mobile']])).toEqual([]);
  });
});
