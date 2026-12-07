'use strict';

// The scheduled backstop under standards/authoritative-claims.md → "Labelling
// is not tracking" (forge#94). That section is guidance: before a completion
// marker, every hedge must be resolved or carry an issue / queue number. It
// failed again on alate#1589 (a drain noted "unverified and not filed … re-check
// on the next drain"; the issue closed two weeks later and the re-check went
// nowhere), so the rule moved down a layer, as the section said it would.
//
// This finds candidates; it does not decide. An item closed since the last run
// whose thread holds a hedge sentence with no #number or issue link is listed,
// and roadmap-pulse's honesty pass reads each one: resolved later in the
// thread, or file it.

const fs = require('fs');
const path = require('path');

const STANDARD = path.join(
  __dirname,
  '..',
  '..',
  '..',
  'standards',
  'authoritative-claims.md'
);

/**
 * The hedge vocabulary, read from the standard's own fenced block under
 * "### The gate", so the words the sweep greps for and the words the standard
 * tells a writer to re-read for are one list.
 */
function vocabulary(standardText = fs.readFileSync(STANDARD, 'utf8')) {
  const gate = standardText.indexOf('### The gate');
  if (gate < 0) {
    throw new Error('authoritative-claims.md has no "### The gate" section');
  }
  const fence = standardText.slice(gate).match(/```\n([\s\S]*?)```/);
  if (!fence) {
    throw new Error('"### The gate" has no fenced vocabulary block');
  }
  const words = fence[1]
    .split(/·|\n/)
    .map(w => w.trim().toLowerCase())
    .filter(Boolean);
  if (!words.length) {
    throw new Error('the vocabulary block is empty');
  }
  return words;
}

const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * One regex for the vocabulary. A word inside a name is not a hedge:
 * `device-unverified` is a label, so a word joined by a hyphen or a letter
 * does not count. A word's own endings do: caveats, re-checked, re-checking.
 */
function hedgeRegex(words) {
  return new RegExp(
    `(?<![\\w-])(?:${words
      .map(w => escape(w).replace(/ /g, '\\s+'))
      .join('|')})(?:s|ed|ing)?(?![\\w-])`,
    'i'
  );
}

// A reference: `#12`, `alate#12`, `Tessellate-Studio/alate#12`, or an issue /
// PR link. Not `&#123;` (an HTML entity), not `#abc123` or `#123456` after
// "colour" (a hex colour), not "step #2" (a step).
const REF =
  /(?:github\.com\/([\w.-]+\/[\w.-]+)\/(?:issues|pull)\/(\d+))|(?:(?<![\w&/#-])(?:([\w.-]+(?:\/[\w.-]+)?))?#(\d+)(?![\w-]))/g;
const NOT_A_REF = /(?:steps?|colou?r|item)\s*$/i;

/**
 * Does `sentence` name a home other than the item it sits on? "Re-check in
 * #1589", written on #1589, points back at the thread that is closing: that is
 * the miss itself, not a home.
 */
function tracked(sentence, { repo, number } = {}) {
  const name = repo ? repo.split('/')[1] : null;
  for (const m of sentence.matchAll(REF)) {
    const refRepo = m[1] || m[3] || null;
    const n = Number(m[2] || m[4]);
    if (!m[1] && NOT_A_REF.test(sentence.slice(0, m.index))) {
      continue;
    }
    const sameRepo = !refRepo || refRepo === repo || refRepo === name;
    if (number && sameRepo && n === number) {
      continue;
    }
    return true;
  }
  return false;
}

/**
 * The hedge sentences in one comment that carry no home. Fenced code and
 * quoted lines (`> …`, someone else's words) are skipped. A number elsewhere
 * in a long comment does not track this sentence, so the unit is the sentence.
 * `self` ({repo, number}) is the item the comment sits on.
 */
function untrackedHedges(body, hedge, self) {
  let inFence = false;
  const prose = String(body || '')
    .split(/\r?\n/)
    .filter(line => {
      if (/^\s*(```|~~~)/.test(line)) {
        inFence = !inFence;
        return false;
      }

      // Quoted lines are someone else's words; a task-list item is state.
      return !inFence && !/^\s*(?:>|[-*]\s+\[[ xX]\])/.test(line);
    })
    .join('\n');
  return prose
    .split(/(?<=[.!?])\s+|\n+/)
    .map(s => s.trim())
    .filter(s => hedge.test(s) && !tracked(s, self));
}

const jsonLines = out =>
  String(out || '')
    .split('\n')
    .filter(l => l.trim())
    .map(l => JSON.parse(l));

/**
 * Every text in an item's thread: its comments and, for a PR, its review
 * bodies and inline review comments (a hedge in a review is a hedge too).
 */
async function readThread(run, repo, item) {
  const paths = [`repos/${repo}/issues/${item.number}/comments?per_page=100`];
  if (item.pr) {
    paths.push(
      `repos/${repo}/pulls/${item.number}/reviews?per_page=100`,
      `repos/${repo}/pulls/${item.number}/comments?per_page=100`
    );
  }
  const texts = [];
  for (const p of paths) {
    texts.push(
      ...jsonLines(
        await run([
          'api',
          '--paginate',
          p,
          '--jq',
          '.[] | {body, html_url, created_at: (.created_at // .submitted_at)}',
        ])
      )
    );
  }
  return texts;
}

/**
 * Items closed at or after `since` (ISO date) in `repo`, each with the
 * sentences that need a look. `run` follows tools/github-rest's contract.
 */
async function sweepRepo(run, repo, since, hedge) {
  // `since` on this endpoint filters by update time, which a close is; the
  // closed_at check then drops items only touched since.
  const closed = jsonLines(
    await run([
      'api',
      '--paginate',
      `repos/${repo}/issues?state=closed&since=${since}T00:00:00Z&per_page=100`,
      '--jq',
      '.[] | {number, title, body, closed_at, html_url, pr: (.pull_request != null)}',
    ])
  ).filter(i => i.closed_at && i.closed_at >= since);

  const found = [];
  for (const item of closed) {
    const head = {
      repo,
      number: item.number,
      title: item.title,
      isPr: item.pr,
      closedAt: item.closed_at,
    };

    // One flaky read must not sink a weekly run over hundreds of items: retry
    // once, then list the item as unread so it is looked at by hand, never
    // silently passed.
    let texts;
    try {
      texts = await readThread(run, repo, item);
    } catch {
      try {
        texts = await readThread(run, repo, item);
      } catch (e) {
        found.push({
          ...head,
          unread: String((e && (e.stderr || e.message)) || '').trim(),
          hits: [],
        });
        continue;
      }
    }
    const self = { repo, number: item.number };
    const hits = [
      { body: item.body, html_url: item.html_url, created_at: null },
      ...texts,
    ]
      .map(c => ({
        url: c.html_url,
        at: c.created_at,
        sentences: untrackedHedges(c.body, hedge, self),
      }))
      .filter(h => h.sentences.length);
    if (hits.length) {
      found.push({ ...head, hits });
    }
  }
  return found;
}

module.exports = {
  vocabulary,
  hedgeRegex,
  untrackedHedges,
  sweepRepo,
  tracked,
};
