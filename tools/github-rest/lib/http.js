// `gh api <REST path>` answered in this process, without spawning gh
// (forge#255).
//
// A device-claim read spawned one gh per queue repo plus one per claimed
// test. On Windows a gh spawn costs about as much as the request itself, and
// they contend: six claimed tests read in 4.6 s on 2026-12-16, the same
// requests from one process in 1.5 s. The cost was the processes, so the fix
// is fewer processes, not fewer requests: GitHub's repo-wide comments feed,
// the other way to cut calls, returned 286 comments over 3 pages for alate
// that day and was slower still.
//
// httpExec returns an execFile-shaped runner, `(file, args, {timeout}) =>
// {stdout}`, so tools/work-claim/lib/claim.js gh() wraps it with its own
// timeout and retry rules unchanged. It answers only a plain GET, with or
// without --paginate. Anything else (a write, --jq, GraphQL, porcelain) or no
// token rejects with code UNANSWERED, and the caller runs real gh instead:
// slower, never wrong.

'use strict';

const { execFile } = require('child_process');

const API = 'https://api.github.com';
const UNANSWERED = 'GH_HTTP_UNANSWERED';

const unanswered = why =>
  Object.assign(new Error(`not answered in process: ${why}`), {
    code: UNANSWERED,
  });

/** `gh api` flags that only change the URL's paging; any other flag means gh. */
const PLAIN_FLAGS = new Set(['--paginate']);

/**
 * The token gh itself would use: GH_TOKEN, GITHUB_TOKEN, else `gh auth
 * token` (one spawn per process, not per call). null, and every call goes
 * to gh as before, when there is none, when gh points at another host, or
 * behind a proxy: a cloud session hands gh a placeholder GH_TOKEN that its
 * proxy swaps on the wire (forge#202), and fetch does not go through it.
 */
function ghToken({ env = process.env, run = execFile, timeoutMs = 5000 } = {}) {
  const proxied = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy'];
  if (
    (env.GH_HOST && env.GH_HOST !== 'github.com') ||
    proxied.some(k => env[k])
  ) {
    return Promise.resolve(null);
  }
  const fromEnv = env.GH_TOKEN || env.GITHUB_TOKEN;
  if (fromEnv) {
    return Promise.resolve(fromEnv);
  }
  return new Promise(resolve =>
    run(
      'gh',

      // --hostname: the token must be github.com's, the only host it is sent
      // to. Bare `gh auth token` answers for gh's default host, which is a
      // GitHub Enterprise host when that is the only login (review, #255).
      ['auth', 'token', '--hostname', 'github.com'],
      { encoding: 'utf8', timeout: timeoutMs, windowsHide: true },
      (error, stdout) => resolve(error ? null : String(stdout).trim() || null)
    )
  );
}

/** The `rel="next"` URL of a Link header, or null. */
function nextLink(header) {
  const m = /<([^>]+)>;\s*rel="next"/.exec(header || '');
  return m ? m[1] : null;
}

/** A gh-like error: the message says HTTP <status>, as gh's does. */
async function httpError(response, url) {
  let detail = '';
  try {
    detail = JSON.parse(await response.text()).message || '';
  } catch {
    // No JSON body: the status alone says it.
  }
  return Object.assign(
    new Error(`${detail || 'request failed'} (HTTP ${response.status}) ${url}`),
    { status: response.status }
  );
}

/**
 * One GET: its parsed page and the next page's URL. The body is read inside
 * the same catch as the request, so a connection dropped mid-body fails the
 * same way as one dropped before it. An aborted `signal` (the call's whole
 * budget) reads like a killed gh child, as gh()'s timeout path expects.
 */
async function get(fetchImpl, url, token, signal) {
  let response;
  let text;
  try {
    response = await fetchImpl(url, {
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'user-agent': 'forge-github-rest',
      },
      signal,
    });
    text = response.ok ? await response.text() : null;
  } catch (error) {
    if (signal && signal.aborted) {
      throw Object.assign(new Error(`timed out: GET ${url}`), { killed: true });
    }

    // Node's own message is a bare "fetch failed": keep the cause's code
    // (ECONNRESET, ENOTFOUND, …) so claim.js isTransient can read it.
    const cause = error && error.cause;
    const code = cause && (cause.code || cause.message);
    throw new Error(`${error.message}${code ? ` (${code})` : ''}: GET ${url}`);
  }
  if (!response.ok) {
    throw await httpError(response, url);
  }
  return {
    page: JSON.parse(text),
    next: nextLink(response.headers.get('link')),
  };
}

/**
 * An execFile-shaped runner for `gh api` GETs. `fetchImpl` and `getToken`
 * are for tests; the token is asked for once and kept for the process.
 */
function httpExec({
  fetchImpl = (...a) => globalThis.fetch(...a),
  getToken = () => ghToken(),
} = {}) {
  let token;
  return async (file, args, { timeout } = {}) => {
    const [command, path, ...flags] = args || [];
    if (
      command !== 'api' ||
      !/^repos\//.test(path || '') ||
      flags.some(f => !PLAIN_FLAGS.has(f))
    ) {
      throw unanswered(`gh ${(args || []).join(' ')}`);
    }
    token = token || getToken();
    const bearer = await token;
    if (!bearer) {
      throw unanswered('no GitHub token');
    }

    // One budget for the whole call, every page included, as gh's timeout
    // covers the whole child.
    const signal = timeout ? AbortSignal.timeout(timeout) : undefined;
    const paginate = flags.includes('--paginate');
    let url = `${API}/${path}`;
    let joined;
    while (url) {
      if (!url.startsWith(`${API}/`)) {
        throw new Error(`refusing a next link off the API host: ${url}`);
      }
      const { page, next } = await get(fetchImpl, url, bearer, signal);
      if (!paginate || !Array.isArray(page)) {
        return { stdout: JSON.stringify(page) };
      }
      joined = (joined || []).concat(page);
      url = next;
    }
    return { stdout: JSON.stringify(joined) };
  };
}

module.exports = { httpExec, ghToken, nextLink, UNANSWERED };
