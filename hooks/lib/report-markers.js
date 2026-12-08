'use strict';

// The check under `standards/workflows.md` → "Summary markers". The rule was
// prose in two places (that section and ~/.claude/CLAUDE.md) and nothing read
// it back, so PR bodies shipped without a single marker (forge#212's first
// body, 2026-11-23, owner: "why don't I see emojis being used?"). This turns
// the rule into a refusal for the one place a hook can see a report before it
// is published: the body of `gh pr create` / `gh pr edit`.
//
// Pure functions only: the hook entry point (report-markers.mjs) does the IO.

const MARKERS = ['👀', '⚠️', '✅', '💡', 'ℹ️', '🟣', '🟡', '💤', '🚨', '🐛'];

// The bare symbols too: a body may carry ⚠ / ℹ without the variation
// selector, and that is the same marker to a reader.
const MARKER_PREFIX = /^(👀|⚠️?|✅|💡|ℹ️?|🟣|🟡|💤|🚨|🐛)/u;

// A REST create or edit of a PR: `gh api … repos/O/R/pulls` or `…/pulls/N`
// (not `…/pulls/N/merge`, `/files`, `/reviews`). forge#220: the standards give
// this form, since `gh pr …` goes through GraphQL and a cloud session refuses it.
const REST_PULL =
  /(^|[;&|(\n]\s*)gh\s+api\b[^\n]*?\s['"]?repos\/[^\s'"]+\/pulls(?:\/\d+)?(?=[\s'"]|$)/;
const REST_BODY = /\s(?:(?:-f|-F|--field|--raw-field)\s+['"]?body=|--input\s)/;

const isRestPrBody = command =>
  REST_PULL.test(command) && REST_BODY.test(command);

/** Is this `gh` call one that publishes a PR body? */
function isPrBodyCommand(command) {
  if (typeof command !== 'string') {
    return false;
  }

  // Statement-level: `gh pr create|edit` with a body flag. Mentioning the words
  // inside a commit message is not a PR body.
  return (
    (/(^|[;&|(\n]\s*)gh\s+pr\s+(create|edit)\b/.test(command) &&
      /(\s--body(-file)?\b|\s-[bF]\s)/.test(command)) ||
    isRestPrBody(command)
  );
}

const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The heredoc text this command writes to `target`, or null if it writes none. */
function writtenInCommand(command, target) {
  const t = escapeRe(target);
  const re = new RegExp(
    `>\\s*(?:"${t}"|'${t}'|${t})\\s*<<-?\\s*['"]?(\\w+)['"]?[^\\n]*\\n([\\s\\S]*?)\\n\\s*\\1\\s*(?:\\n|$)`
  );
  const m = command.match(re);
  if (m) {
    return m[2];
  }
  const before = new RegExp(
    `<<-?\\s*['"]?(\\w+)['"]?\\s*>\\s*(?:"${t}"|'${t}'|${t})[^\\n]*\\n([\\s\\S]*?)\\n\\s*\\1\\s*(?:\\n|$)`
  );
  const n = command.match(before);
  return n ? n[2] : null;
}

/** A file argument, quoted either way or bare: the path is the first group that matched. */
const FILE_ARG = String.raw`("([^"]+)"|'([^']+)'|(\S+))`;
const fileArg = m => m[2] || m[3] || m[4];

/** The PR body in a `gh api … --input` JSON payload. */
const bodyFromJson = text => String(JSON.parse(text).body || '');

/**
 * A body read from a file. The hook runs BEFORE the command, so a file the
 * same command writes (`cat > "$TEMP/pr.md" <<'EOF' … EOF`) does not exist
 * yet, or is a stale copy another session left there: judge the text being
 * written instead.
 */
function fileBody(command, target, json = false) {
  const written = writtenInCommand(command, target);
  if (written === null) {
    return json ? { file: target, json: true } : { file: target };
  }
  if (!json) {
    return { text: written };
  }
  try {
    return { text: bodyFromJson(written) };
  } catch {
    return null;
  }
}

/** Inline body text after `lead` (a regex source): a heredoc, or a quoted string. */
function inlineBody(command, lead) {
  const heredoc = command.match(
    new RegExp(
      `${lead}"\\$\\(cat <<-?\\s*'?(\\w+)'?\\s*\\n([\\s\\S]*?)\\n\\s*\\1\\s*\\n?\\)"`
    )
  );
  if (heredoc) {
    return { text: heredoc[2] };
  }
  const dq = command.match(new RegExp(`${lead}"((?:[^"\\\\]|\\\\.)*)"`));
  if (dq) {
    return { text: dq[1].replace(/\\n/g, '\n').replace(/\\"/g, '"') };
  }
  const sq = command.match(new RegExp(`${lead}'([^']*)'`));
  return sq ? { text: sq[1] } : null;
}

/** The body a REST PR call carries: `--input` JSON, `body=@file`, or inline text. */
function extractRestBody(command) {
  const input = command.match(new RegExp(String.raw`\s--input\s+${FILE_ARG}`));
  if (input) {
    return fileBody(command, fileArg(input), true);
  }
  const atFile = command.match(
    /\s(?:-F|--field)\s+['"]?body=@("([^"]+)"|'([^']+)'|([^\s'"]+))/
  );
  if (atFile) {
    return fileBody(command, fileArg(atFile));
  }

  // `-f "body=…"` is the same argument as `-f body="…"`: read one shape.
  const normal = command.replace(
    /(\s(?:-f|-F|--field|--raw-field)\s+)(["'])body=/g,
    '$1body=$2'
  );
  return inlineBody(
    normal,
    String.raw`\s(?:-f|-F|--field|--raw-field)\s+body=`
  );
}

/** Pull the body text, or a body-file path, out of the command. */
function extractBody(command) {
  if (isRestPrBody(command)) {
    return extractRestBody(command);
  }
  const file = command.match(
    new RegExp(String.raw`\s(?:--body-file|-F)[\s=]+${FILE_ARG}`)
  );
  if (file) {
    return fileBody(command, fileArg(file));
  }
  return inlineBody(command, String.raw`\s(?:--body|-b)[\s=]+`);
}

/**
 * Lines of the body that break the rule, and whether any marker is present.
 * A top-level bullet (column 0, `-` or `*`) is a highlighted point, so it must
 * start with a marker. Task-list items, fenced code and quotes are not points.
 */
function checkBody(body) {
  const text = String(body || '');
  const unmarked = [];
  let inFence = false;
  let markerSeen = false;

  text.split(/\r?\n/).forEach(line => {
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      return;
    }
    if (inFence) {
      return;
    }
    const bullet = line.match(/^[-*]\s+(.*)$/);
    if (bullet) {
      const point = bullet[1];
      if (/^\[[ xX]\]/.test(point)) {
        return; // a task list item is state, not a highlighted point
      }
      if (MARKER_PREFIX.test(point)) {
        markerSeen = true;
      } else {
        unmarked.push(line);
      }
      return;
    }
    if (MARKER_PREFIX.test(line.trim())) {
      markerSeen = true;
    }
  });

  return { ok: markerSeen && unmarked.length === 0, markerSeen, unmarked };
}

const REFUSAL = ({ markerSeen, unmarked }) =>
  [
    'Refused: this PR body does not follow "Summary markers" (forge standards/workflows.md).',
    markerSeen ? '' : '\nIt carries no marker at all.',
    unmarked.length
      ? `\nTop-level points without a marker:\n${unmarked
          .slice(0, 8)
          .map(l => `  ${l.slice(0, 100)}`)
          .join('\n')}`
      : '',
    `\n\nStart each highlighted point with exactly one of: ${MARKERS.join(
      ' '
    )}`,
    '\n(👀 needs a human, ⚠️ against a recommendation, ✅ done, 💡 idea, ℹ️ info,',
    ' 🟣 decision, 🟡 watch, 💤 nothing to do, 🚨 urgent/failed, 🐛 bug.)',
    ' A bug fix leads with 🐛 saying what was broken for the user.',
    '\n`forge-gh pr create --body-file <f>` / `forge-gh pr edit <n> --body-file <f>` run this check before sending.',
  ].join('');

/**
 * The text of the assistant's final reply this turn, from the transcript JSONL
 * lines: every assistant text block after the last message the user typed (a
 * user entry whose content is a string or has text blocks, not a tool result).
 */
function finalReplyText(lines) {
  const entries = [];
  for (const line of lines) {
    try {
      entries.push(JSON.parse(line));
    } catch {
      // a torn last line while the file is being written; skip it
    }
  }
  let start = 0;
  entries.forEach((e, i) => {
    const c = e && e.type === 'user' && e.message && e.message.content;
    const typed =
      typeof c === 'string' ||
      (Array.isArray(c) && c.some(b => b && b.type === 'text'));
    if (typed) {
      start = i + 1;
    }
  });
  return entries
    .slice(start)
    .filter(e => e && e.type === 'assistant' && e.message)
    .flatMap(e =>
      Array.isArray(e.message.content)
        ? e.message.content.filter(b => b && b.type === 'text').map(b => b.text)
        : []
    )
    .join('\n')
    .trim();
}

/**
 * A chat reply is held to the rule only when it is a report: two or more
 * top-level points. A one-line answer or a conversational paragraph is not a
 * summary, and blocking it would only add noise.
 */
function checkReply(text) {
  const points = String(text || '')
    .split(/\r?\n/)
    .filter(l => /^[-*]\s+/.test(l) && !/^[-*]\s+\[[ xX]\]/.test(l));
  if (points.length < 2) {
    return { ok: true, report: false, unmarked: [] };
  }
  const v = checkBody(text);
  return { ok: v.unmarked.length === 0, report: true, unmarked: v.unmarked };
}

const REPLY_NUDGE = ({ unmarked }) =>
  [
    'Your final reply is a report, and these top-level points have no summary marker',
    ' (forge standards/workflows.md → "Summary markers"):\n',
    unmarked
      .slice(0, 8)
      .map(l => `  ${l.slice(0, 100)}`)
      .join('\n'),

    // The reply is already on the owner's screen when a Stop hook runs, so a
    // full restatement prints it twice and pays for it twice (owner,
    // 2026-12-08: "why are all sessions printing output twice?"). Ask for the
    // missed lines alone.
    `\n\nSend ONLY the lines listed above, each now starting with exactly one of ${MARKERS.join(
      ' '
    )}`,
    '. Do not repeat the rest of the reply, add a preamble, or redo any work.',
  ].join('');

module.exports = {
  MARKERS,
  bodyFromJson,
  isPrBodyCommand,
  extractBody,
  checkBody,
  REFUSAL,
  finalReplyText,
  checkReply,
  REPLY_NUDGE,
};
