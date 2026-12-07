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
 * does not count.
 */
function hedgeRegex(words) {
  return new RegExp(
    `(?<![\\w-])(?:${words
      .map(w => escape(w).replace(/ /g, '\\s+'))
      .join('|')})(?![\\w-])`,
    'i'
  );
}

/** A home: a #number, an owner/repo#number, or an issue / PR link. */
// `&#123;` is an HTML entity, not a reference.
const TRACKED =
  /(?<!&)#\d+\b|github\.com\/[\w.-]+\/[\w.-]+\/(?:issues|pull)\/\d+/;

/**
 * The hedge sentences in one comment that carry no home. Fenced code and
 * quoted lines (`> …`, someone else's words) are skipped. A number elsewhere
 * in a long comment does not track this sentence, so the unit is the sentence.
 */
function untrackedHedges(body, hedge) {
  let inFence = false;
  const prose = String(body || '')
    .split(/\r?\n/)
    .filter(line => {
      if (/^\s*(```|~~~)/.test(line)) {
        inFence = !inFence;
        return false;
      }
      return !inFence && !/^\s*>/.test(line);
    })
    .join('\n');
  return prose
    .split(/(?<=[.!?])\s+|\n+/)
    .map(s => s.trim())
    .filter(s => hedge.test(s) && !TRACKED.test(s));
}

/**
 * Items closed at or after `since` (ISO date) in `repo`, each with the
 * sentences that need a look. `run` follows tools/github-rest's contract.
 */
async function sweepRepo(run, repo, since, hedge) {
  const jsonLines = out =>
    String(out || '')
      .split('\n')
      .filter(l => l.trim())
      .map(l => JSON.parse(l));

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
  const readComments = () =>
    run([
      'api',
      '--paginate',
      `repos/${repo}/issues/${item.number}/comments?per_page=100`,
      '--jq',
      '.[] | {body, html_url, created_at}',
    ]);
  let item;
  for (item of closed) {
    // One flaky read must not sink a weekly run over hundreds of items: retry
    // once, then list the item as unread so it is looked at by hand, never
    // silently passed.
    let raw;
    try {
      raw = await readComments();
    } catch {
      try {
        raw = await readComments();
      } catch (e) {
        found.push({
          repo,
          number: item.number,
          title: item.title,
          isPr: item.pr,
          closedAt: item.closed_at,
          unread: String((e && (e.stderr || e.message)) || '').trim(),
          hits: [],
        });
        continue;
      }
    }
    const comments = jsonLines(raw);
    const hits = [
      { body: item.body, html_url: item.html_url, created_at: null },
      ...comments,
    ]
      .map(c => ({
        url: c.html_url,
        at: c.created_at,
        sentences: untrackedHedges(c.body, hedge),
      }))
      .filter(h => h.sentences.length);
    if (hits.length) {
      found.push({
        repo,
        number: item.number,
        title: item.title,
        isPr: item.pr,
        closedAt: item.closed_at,
        hits,
      });
    }
  }
  return found;
}

module.exports = {
  vocabulary,
  hedgeRegex,
  untrackedHedges,
  sweepRepo,
  TRACKED,
};
