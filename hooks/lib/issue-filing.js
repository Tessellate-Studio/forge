/**
 * PreToolUse gate on filing an issue by hand (forge#189). Rule and reasons:
 * standards/workflows.md → "Filing an issue".
 *
 * `wi new` and `dtq enqueue` check the labels a new issue must carry
 * (tools/labels/lib/filing.js). A raw `gh issue create`, or a REST POST to
 * `repos/<o>/<r>/issues`, checked nothing: in alate 54 of 87 open issues had
 * no area label. This reads the repo and labels off such a command and
 * refuses it when the same rule says something is missing, with the `wi new`
 * command to run instead. A command that already carries the labels passes.
 *
 * Failure policy: it guards labels, not shipped code. Anything it cannot read
 * (no repo, labels passed through a file) is allowed.
 */

const { filingProblems, shortRepo } = require('../../tools/labels/lib/filing');

// The org whose labels the rule describes; a repo elsewhere is not checked.
const ORG = /^Tessellate-Studio$/i;

const ARG = String.raw`(?:"([^"]*)"|'([^']*)'|(\S+))`;

/** Every value of a flag, in order: `-l a -l "b,c"` → ['a', 'b,c']. */
function flagValues(command, flags) {
  const re = new RegExp(String.raw`(?:^|\s)(?:${flags})(?:=|\s+)${ARG}`, 'g');
  return [...command.matchAll(re)].map(m => m[1] ?? m[2] ?? m[3]);
}

const GH_ISSUE_CREATE = /(?:^|[\s;&|(])gh\s+issue\s+create\b/;

// `gh api repos/o/r/issues` with a write: an issue number after `issues`
// (a comment, a label edit) is not a new issue.
const REST_ISSUES =
  /(?:^|\s)gh\s+api\s.*?\/?repos\/([\w.-]+\/[\w.-]+)\/issues(?=["'\s]|$)/;
const REST_WRITE =
  /\s(?:-X\s*POST|--method\s+POST|-f\s|-F\s|--field\s|--raw-field\s|--input\s)/;

/**
 * What the command files, or null when it files no issue.
 * @returns {{repo: string|null, labels: string[], readable: boolean}|null}
 */
function readFiling(command) {
  const cmd = String(command || '');
  if (GH_ISSUE_CREATE.test(cmd)) {
    const after = cmd.slice(cmd.search(GH_ISSUE_CREATE));
    const repo = flagValues(after, '-R|--repo')[0] || null;
    const labels = flagValues(after, '-l|--label').flatMap(v => v.split(','));

    // `--web` hands filing to the browser form; `--template` bodies still
    // need labels. Labels from a recover file are not readable here.
    const readable = !/\s--recover\b/.test(after);
    return {
      repo,
      labels: labels.map(l => l.trim()).filter(Boolean),
      readable,
    };
  }
  const rest = cmd.match(REST_ISSUES);
  if (rest && REST_WRITE.test(cmd)) {
    const labels = flagValues(cmd, String.raw`-f|-F|--field|--raw-field`)
      .filter(v => /^labels(\[\])?=/.test(v))
      .map(v => v.replace(/^labels(\[\])?=/, ''));
    return { repo: rest[1], labels, readable: !/\s--input\s/.test(cmd) };
  }
  return null;
}

const quote = s => (/[\s"'$`]/.test(s) ? `"${s.replace(/"/g, '\\"')}"` : s);

/** The refusal, with the command to run instead. */
function refusal(repo, problems) {
  return [
    `Filing an issue in ${shortRepo(repo)} needs ${problems.join(' and ')}.`,
    'File it with `wi new`, which checks this and writes the sections the pulse reads:',
    `  wi new --repo ${quote(
      shortRepo(repo)
    )} --title "…" --priority P0..P3 --type bug|feature|chore|refactor${
      /area/.test(problems.join()) ? ' --area <one of the areas above>' : ''
    } --what "…" --why "…" --done-when "…"`,
    '(`wi` not found → `node "<forge root>/tools/work-item/cli.js" new …`.) A device test goes through `dtq enqueue`.',
    'Rule: standards/workflows.md → "Filing an issue".',
  ].join('\n');
}

/**
 * The verdict on one shell command.
 * @param {string} command
 * @param {(cwd?: string) => string|null} repoOfCwd the checkout's origin repo
 * @returns {{allow: true}|{allow: false, reason: string}}
 */
function judge(command, repoOfCwd = () => null) {
  const filing = readFiling(command);
  if (!filing || !filing.readable) {
    return { allow: true };
  }

  // A bare name (`-R alate`) is the checkout's owner's, as gh reads it.
  const origin = repoOfCwd();
  const repo =
    filing.repo && filing.repo.includes('/')
      ? filing.repo
      : filing.repo && origin
      ? `${origin.split('/')[0]}/${filing.repo}`
      : origin;
  if (!repo || !ORG.test(repo.split('/')[0])) {
    return { allow: true };
  }
  const problems = filingProblems(repo, filing.labels);
  return problems.length
    ? { allow: false, reason: refusal(repo, problems) }
    : { allow: true };
}

module.exports = { readFiling, judge, refusal };
