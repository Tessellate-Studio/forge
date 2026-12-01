// No skill or standard tells an agent to run gh porcelain (forge#220).
//
// forge#218 moved forge's CODE to REST. The TEXT agents follow still named
// `gh pr …`, `gh issue …`, `gh label …` and `gh repo …` commands: they go
// through GitHub's GraphQL API, which a Claude Code cloud session refuses
// (HTTP 403), so a session that followed a skill literally stopped there.
//
// What this reads, in skills/, standards/, references/ and templates/:
//   - every line of a fenced code block, and
//   - every inline code span that starts with `gh <porcelain group>`.
// A line may keep a porcelain mention on purpose (a prohibition such as
// "never `gh pr merge --auto`", a dated incident, the porcelain column of the
// porcelain → REST table) by carrying `porcelain-ok`, or by sitting between
// `<!-- porcelain-ok-start: <why> -->` and `<!-- porcelain-ok-end -->`.

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..', '..');
const DIRS = ['skills', 'standards', 'references', 'templates'];
// `gh api graphql` is refused in a cloud session as well.
const PORCELAIN =
  /\bgh\s+(?:(?:pr|issue|label|repo|search|release)\s+[a-z-]+|api\s+graphql\b)/;
const SPAN_PORCELAIN =
  /`gh\s+(?:(?:pr|issue|label|repo|search|release)\s+[a-z-]+|api\s+graphql\b)[^`]*`/g;

function markdownFiles(dir) {
  if (!fs.existsSync(dir)) {
    return [];
  }
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return ['node_modules', '__tests__', '__fixtures__'].includes(entry.name)
        ? []
        : markdownFiles(full);
    }
    return entry.name.endsWith('.md') ? [full] : [];
  });
}

/** Every porcelain command a markdown text tells someone to run. */
function offenders(text, where = 'text') {
  const found = [];
  let fenced = false;
  let allowed = false;
  let openedAt = 0;
  text.split('\n').forEach((line, i) => {
    if (/<!--\s*porcelain-ok-start\b/.test(line)) {
      allowed = true;
      openedAt = i + 1;
      return;
    }
    if (/<!--\s*porcelain-ok-end\s*-->/.test(line)) {
      allowed = false;
      return;
    }
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
      return;
    }
    if (allowed || /porcelain-ok/.test(line)) {
      return;
    }
    const hits = fenced
      ? PORCELAIN.test(line)
        ? [line.trim()]
        : []
      : line.match(SPAN_PORCELAIN) || [];
    hits.forEach(hit => found.push(`${where}:${i + 1}  ${hit.slice(0, 90)}`));
  });
  // A block never closed would silence the rest of the file.
  return allowed
    ? [`${where}:${openedAt}  porcelain-ok-start with no porcelain-ok-end`]
    : found;
}

describe('no gh porcelain in the text agents follow (forge#220)', () => {
  const files = DIRS.flatMap(d => markdownFiles(path.join(ROOT, d)));

  it('reads a real amount of text (a guard over nothing passes vacuously)', () => {
    expect(files.length).toBeGreaterThan(20);
  });

  it('every command a skill or standard gives is REST (or marked porcelain-ok)', () => {
    const found = files.flatMap(f =>
      offenders(fs.readFileSync(f, 'utf8'), path.relative(ROOT, f))
    );
    expect(found).toEqual([]);
  });

  it.each([
    ['```bash\ngh issue list -R o/r --state open\n```'],
    ['Run `gh pr view 3 --json state` first.'],
    ['~~~\n  gh label list -R o/r\n~~~'],
    ['Then `gh repo create o/x --private`.'],
    ["```bash\ngh api graphql -f query='{viewer{login}}'\n```"],
  ])('catches %j', text => {
    expect(offenders(text)).toHaveLength(1);
  });

  it('an allowed block left open is itself an offence (it would silence the rest of the file)', () => {
    const text =
      '<!-- porcelain-ok-start: table -->\n| `gh pr view N` |\nLater: `gh issue list -R o/r`';
    expect(offenders(text)).toEqual([
      'text:1  porcelain-ok-start with no porcelain-ok-end',
    ]);
  });

  it.each([
    ['Never `gh pr merge --auto` here. <!-- porcelain-ok: a prohibition -->'],
    [
      '<!-- porcelain-ok-start: the porcelain column of the table -->\n| `gh pr view N` | `gh api repos/R/pulls/N` |\n<!-- porcelain-ok-end -->',
    ],
    ['```bash\ngh api repos/o/r/pulls/3 --jq .state\n```'],
    [
      'The `gh` CLI, or `gh api`, is fine; so is prose about gh pr merge outside code.',
    ],
  ])('leaves %j alone', text => {
    expect(offenders(text)).toEqual([]);
  });
});

module.exports = { offenders };
