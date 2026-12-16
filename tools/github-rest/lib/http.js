// `gh api <REST path>` answered in this process, without spawning gh
// (forge#255).
//
// A device-claim read spawned one gh per queue repo plus one per claimed
// test. On Windows a gh spawn costs about as much as the request itself, and
// they contend: on 2026-12-16, with 15 claimed tests, the same 19 reads took
// 8.5-19 s through gh and 2.9-5.8 s from one process. The cost was the
// processes, so the fix is fewer processes, not fewer requests: GitHub's
// repo-wide comments feed, the other way to cut calls, returned 286 comments
// over 3 pages for alate that day and was slower still.
//
// httpExec returns an execFile-shaped runner, `(file, args, {timeout}) =>
// {stdout}`, which tools/work-claim/lib/claim.js gh() tries first, with its
// own timeout and retry rules unchanged. It answers only a plain GET on a
// `repos/` path, with or without --paginate. Anything else (a write, --jq,
// GraphQL, porcelain) or no token rejects with code UNANSWERED, and gh()
// runs real gh instead: slower, never wrong.

'use strict';

const { execFile } = require('child_process');

const API = 'https://api.github.com';
const UNANSWERED = 'GH_HTTP_UNANSWERED';
const TOKEN_TIMEOUT_MS = 5000;

const unanswered = why =>
  Object.assign(new Error(`not answered in process: ${why}`), {
    code: UNANSWERED,
  });

/**
 * The token gh itself would use: GH_TOKEN, GITHUB_TOKEN, else `gh auth
 * token` (one spawn per process, not per call). null, and every call goes
 * to gh as before, when there is none, when gh points at another host, or
 * behind a proxy: a cloud session hands gh a placeholder GH_TOKEN that its
 * proxy swaps on the wire (forge#202), and fetch does not go through it.
 */
function ghToken({ env = process.env, run = execFile } = {}) {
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
      { encoding: 'utf8', timeout: TOKEN_TIMEOUT_MS, windowsHide: true },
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

/** The call's budget ran out: reads like a killed gh child, as gh()'s
 *  timeout path expects. */
const timedOut = what =>
  Object.assign(new Error(`timed out: ${what}`), { killed: true });

/**
 * One GET: its parsed page and the next page's URL. The body is read inside
 * the same catch as the request, so a connection dropped mid-body fails the
 * same way as one dropped before it.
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
      throw timedOut(`GET ${url}`);
    }

    // Node's own message is a bare "fetch failed": keep the cause's code
    // (ECONNRESET, UND_ERR_SOCKET, …) so claim.js isTransient can read it.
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

/** `promise`, or a timeout rejection once `signal` aborts. */
const within = (promise, signal, what) =>
  signal
    ? Promise.race([
        promise,
        new Promise((_, reject) =>
          signal.addEventListener('abort', () => reject(timedOut(what)), {
            once: true,
          })
        ),
      ])
    : promise;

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
    const [command, path = '', ...flags] = args;
    const paginate = flags.includes('--paginate');
    if (
      command !== 'api' ||
      !path.startsWith('repos/') ||
      flags.length !== (paginate ? 1 : 0)
    ) {
      throw unanswered(`gh ${args.join(' ')}`);
    }

    // One budget for the whole call, the token lookup and every page
    // included, as gh's timeout covers the whole child.
    const signal = timeout ? AbortSignal.timeout(timeout) : undefined;
    token = token || getToken();
    const bearer = await within(token, signal, 'gh auth token');
    if (!bearer) {
      throw unanswered('no GitHub token');
    }

    let url = `${API}/${path}`;
    const joined = [];
    while (url) {
      if (!url.startsWith(`${API}/`)) {
        throw new Error(`refusing a next link off the API host: ${url}`);
      }
      const { page, next } = await get(fetchImpl, url, bearer, signal);
      if (!paginate || !Array.isArray(page)) {
        return { stdout: JSON.stringify(page) };
      }
      joined.push(...page);
      url = next;
    }
    return { stdout: JSON.stringify(joined) };
  };
}

module.exports = { httpExec, ghToken, UNANSWERED };
