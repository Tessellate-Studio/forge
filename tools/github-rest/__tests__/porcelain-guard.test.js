// No forge code runs a gh porcelain command (forge#218).
//
// `gh pr`, `gh issue`, `gh label`, `gh repo`, `gh search` and `gh release`
// go through GitHub's GraphQL API, which a Claude Code cloud session refuses
// (HTTP 403). Each tool that ran one worked on the laptop and failed in the
// cloud. `gh auth status` fails there too (forge#202). Code reaches GitHub
// through tools/github-rest/lib/rest.js, which uses `gh api` on REST paths.
//
// What this reads: a gh argument list passed to a runner (`gh([…])`,
// `run([…])`, `spawn('gh', […])`, `execFileSync('gh', […])`), an argument list
// built ahead of the call (`args = ['pr', …]`), and a shell string handed to
// exec (`execSync('gh pr …')`). Help text and comments that NAME a porcelain
// command are not calls, and are not read.

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..', '..');
const DIRS = [
  'hooks',
  'tools',
  'skills',
  'standards-cli/lib',
  'standards-cli/cli',
  'references',
  'rubric',
];
const PORCELAIN = '(?:pr|issue|label|repo|search|release)';
const VERB =
  '(?:view|list|checks|merge|create|edit|delete|comment|close|reopen|status|diff|ready|clone)';

const PATTERNS = [
  // gh api graphql — refused in a cloud session too (forge#220). A call that
  // has no REST form and may fail harmlessly says `porcelain-ok: <why>` on
  // the line before it.
  /\[\s*['"]api['"]\s*,\s*['"]graphql['"]/g,
  // gh([...]) / run([...]) / spawn('gh', [...]) / execFile*('gh', [...]) — first arg a porcelain group
  new RegExp(
    `(?:\\bgh|\\brun|\\bspawn\\w*|\\bexecFile\\w*)\\(\\s*(?:['"]gh['"]\\s*,\\s*)?\\[\\s*['"]${PORCELAIN}['"]`,
    'g'
  ),
  // an argument list built ahead of the call: = ['pr', 'view' …] / ? ['pr', 'view' …]
  // (the verb is named, so a flag list like ['repo', 'pr', …] is not a call)
  new RegExp(
    `[=?:]\\s*\\[\\s*['"]${PORCELAIN}['"]\\s*,\\s*['"]${VERB}['"]`,
    'g'
  ),
  // a shell string handed to exec: execSync('gh pr …') / exec(`gh issue …`)
  new RegExp(
    `\\bexec\\w*\\(\\s*[\`'"]gh\\s+(?:${PORCELAIN}\\s|auth\\s+status)`,
    'g'
  ),
  // gh auth status as an argument list
  /\[\s*['"]auth['"]\s*,\s*['"]status['"]/g,
];

function sourceFiles(dir) {
  if (!fs.existsSync(dir)) {
    return [];
  }
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return [
        'node_modules',
        '__tests__',
        '__fixtures__',
        'test-support',
        'tests',
      ].includes(entry.name)
        ? []
        : sourceFiles(full);
    }
    return /\.(c|m)?js$/.test(entry.name) ? [full] : [];
  });
}

/**
 * Code with its comments blanked, line numbers kept. A scanner, not a regex:
 * `//` or `/*` inside a string ('x//y', 'src/**' + '/*.js') is not a comment
 * and must not hide the code after it.
 */
function withoutComments(text) {
  let out = '';
  let quote = null; // ', " or ` while inside a string
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quote) {
      out += c;
      if (c === '\\') {
        out += text[i + 1] || '';
        i += 1;
      } else if (c === quote) {
        quote = null;
      }
    } else if (c === '/' && text[i + 1] === '/') {
      const end = text.indexOf('\n', i);
      const stop = end < 0 ? text.length : end;
      out += ' '.repeat(stop - i);
      i = stop - 1;
    } else if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      const stop = end < 0 ? text.length : end + 2;
      out += text.slice(i, stop).replace(/[^\n]/g, ' ');
      i = stop - 1;
    } else {
      if (c === "'" || c === '"' || c === '`') {
        quote = c;
      }
      out += c;
    }
  }
  return out;
}

function offenders(files) {
  const found = [];
  for (const file of files) {
    const source = fs.readFileSync(file, 'utf8');
    const lines = source.split('\n');
    const code = withoutComments(source);
    for (const re of PATTERNS) {
      for (const m of code.matchAll(re)) {
        const line = code.slice(0, m.index).split('\n').length;
        // A deliberate exception names itself on its line or the one before.
        if (
          /porcelain-ok/.test(
            `${lines[line - 2] || ''}\n${lines[line - 1] || ''}`
          )
        ) {
          continue;
        }
        found.push(`${path.relative(ROOT, file)}:${line}  ${m[0].trim()}`);
      }
    }
  }
  return found;
}

describe('no gh porcelain in forge code (forge#218)', () => {
  const files = DIRS.flatMap(d => sourceFiles(path.join(ROOT, d)));

  it('reads a real amount of code (a guard over nothing passes vacuously)', () => {
    expect(files.length).toBeGreaterThan(100);
  });

  it('every GitHub call is `gh api` on a REST path', () => {
    expect(offenders(files)).toEqual([]);
  });

  it.each([
    ["await gh(['pr', 'checks', pr, '-R', repo])"],
    ["run('gh', ['label', 'list', '-R', slug])"],
    ["spawn('gh', ['issue', 'create'])"],
    ["const args = selector ? ['pr', 'view', selector] : ['pr', 'view'];"],
    ['execSync(`gh pr comment ${n} --body "${b}"`)'],
    ["execSync('gh auth status')"],
    ["gh(['auth', 'status'])"],
    ["await gh(['api', 'graphql', '-f', 'query=…'])"],
    ["await gh([\n  'api',\n  'graphql',\n])"],
    // A `//` or `/*` inside a string is not a comment, and hides nothing.
    ["const u = 'x//y'; await gh(['pr', 'merge', n]);"],
    ["const g = 'src/**/*.js'; await gh(['pr', 'view', n]); const h = 'a*/b';"],
  ])('would catch %s', snippet => {
    const tmp = path.join(require('os').tmpdir(), `guard-${process.pid}.js`);
    fs.writeFileSync(tmp, snippet);
    try {
      expect(offenders([tmp]).length).toBeGreaterThan(0);
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  });

  it.each([
    ['// `gh pr merge` used to run here'],
    ["const USAGE = 'then: gh pr merge <n> --squash';"],
    ["await gh(['api', `repos/${repo}/pulls/${n}`])"],
  ])('leaves %s alone (it names porcelain, it does not run it)', snippet => {
    const tmp = path.join(require('os').tmpdir(), `guard-ok-${process.pid}.js`);
    fs.writeFileSync(tmp, snippet);
    try {
      expect(offenders([tmp])).toEqual([]);
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  });
});
