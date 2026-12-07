#!/usr/bin/env node

// forge-caveats [--repo <owner/name|name>]… [--since YYYY-MM-DD | --days N] [--json]
//
// Lists issues and PRs closed since the date whose threads hold a hedge
// sentence (standards/authoritative-claims.md → "The gate") with no issue or
// queue number. Candidates, not verdicts: roadmap-pulse's honesty pass reads
// each and either finds it resolved in the thread or files it (forge#94).
// Read-only. Exit 0 with or without candidates; 2 on usage; 1 when GitHub
// could not be read.

'use strict';

const { run, originRepo } = require('../forge-gh/cli');
const { errorText } = require('../github-rest/lib/rest');
const { vocabulary, hedgeRegex, sweepRepo } = require('./lib/caveats');

const OWNER = 'Tessellate-Studio';
const slug = r => (r.includes('/') ? r : `${OWNER}/${r}`);

function parse(argv) {
  const opts = { repo: [], days: 8, json: false };
  const value = (i, flag) => {
    const v = argv[i];
    if (v === undefined || v.startsWith('--')) {
      throw new Error(`${flag} needs a value`);
    }
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') {
      opts.json = true;
    } else if (a === '--repo') {
      opts.repo.push(value(++i, a));
    } else if (a === '--since') {
      opts.since = value(++i, a);
    } else if (a === '--days') {
      opts.days = Number(value(++i, a));
    } else {
      throw new Error(`unknown argument ${a}`);
    }
  }
  if (opts.since && !/^\d{4}-\d{2}-\d{2}$/.test(opts.since)) {
    throw new Error('--since is a date, YYYY-MM-DD');
  }
  if (!opts.since && !(opts.days > 0)) {
    throw new Error('--days is a positive number');
  }
  return opts;
}

async function main(
  argv,
  {
    gh = run,
    origin = originRepo,
    out = console.log,
    err = console.error,
    today = new Date(),
  } = {}
) {
  let opts;
  try {
    opts = parse(argv);
  } catch (e) {
    err(`forge-caveats: ${e.message}`);
    return 2;
  }
  const since =
    opts.since ||
    new Date(today.getTime() - opts.days * 86400000).toISOString().slice(0, 10);
  const repos = opts.repo.length
    ? opts.repo.map(slug)
    : [origin()].filter(Boolean);
  if (!repos.length) {
    err('forge-caveats: no --repo, and the checkout has no GitHub origin');
    return 2;
  }
  const hedge = hedgeRegex(vocabulary());
  const found = [];
  try {
    for (const repo of repos) {
      found.push(...(await sweepRepo(gh, repo, since, hedge)));
    }
  } catch (e) {
    err(`forge-caveats: ${errorText(e) || e.message}`);
    return 1;
  }
  if (opts.json) {
    out(JSON.stringify({ since, repos, found }, null, 2));
    return 0;
  }
  if (!found.length) {
    out(
      `No untracked caveats on items closed since ${since} (${repos.join(
        ', '
      )}).`
    );
    return 0;
  }
  out(
    `${found.length} closed item(s) since ${since} with a hedge and no issue number:\n`
  );
  for (const f of found) {
    out(
      `${f.repo}#${f.number} ${
        f.isPr ? 'PR' : 'issue'
      } closed ${f.closedAt.slice(0, 10)} — ${f.title}`
    );
    if (f.unread) {
      out(
        `  COULD NOT READ the thread (${f.unread.slice(
          0,
          120
        )}): check it by hand`
      );
    }
    for (const h of f.hits) {
      out(`  ${h.url}`);
      h.sentences.forEach(s => out(`    · ${s.slice(0, 240)}`));
    }
  }
  return 0;
}

if (require.main === module) {
  main(process.argv.slice(2)).then(code => {
    process.exitCode = code;
  });
}

module.exports = { main, parse };
