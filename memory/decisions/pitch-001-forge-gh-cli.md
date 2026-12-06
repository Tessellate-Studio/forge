# Pitch 001: forge-gh, short GitHub commands over tools/github-rest

- **Status:** accepted (2026-12-06)
- **Issue:** Tessellate-Studio/forge#223

## Problem

After forge#220 moved the skills and standards off `gh` porcelain (GraphQL,
refused in a cloud session), the text agents follow spells raw `gh api` REST
calls: about 100 lines across 15 markdown files, some over 300 characters, and
the same few operations repeat (comment on an issue, close it, add a label,
list open issues, read a PR, open a PR). Each copy is a place for a path, a
flag or a `--jq` filter to drift, and the next GitHub API change means another
sweep. `tools/github-rest/lib/rest.js` already implements those operations,
but no CLI exposes them.

Separately, `hooks/report-markers.mjs` has to parse a PR body out of shell
quoting (inline, heredoc, `@file`, `--input`) to check its summary markers,
which is fragile.

## Appetite

One session (about a day of work). Small batch: a thin CLI over code that
exists, plus a doc sweep of the repeated shapes.

## Solution

A `forge-gh` bin (same pattern as `wi`, `wip`, `forge-label`):

| Command | REST |
|---|---|
| `forge-gh issue list [--state] [--label]…` | `listIssues` |
| `forge-gh issue view <n>` | `getIssue` |
| `forge-gh issue comment <n> --body/--body-file` | `commentIssue` |
| `forge-gh issue close <n> [--reason] [--comment]` | `closeIssue` |
| `forge-gh issue reopen <n>` | PATCH state=open |
| `forge-gh label add/remove <n> <label>…` | `addLabels` / `removeLabels`, live names via the label registry |
| `forge-gh pr list [--state] [--match <text>]` | `listPrs` |
| `forge-gh pr view <n>` | `prView` |
| `forge-gh pr create --head --title --body-file [--base] [--draft]` | POST pulls |
| `forge-gh pr edit <n> [--title] [--body-file]` | PATCH pulls |
| `forge-gh pr close <n>` | PATCH state=closed |

Every command takes `--repo <owner/name|name>` and defaults to the checkout's
origin. **`pr create` and `pr edit` check the body's summary markers** with
the same `checkBody` the hook uses and refuse before sending, so the rule is
enforced where the PR is written. **`issue create` is not a command:** it
prints the `wi new` route, which owns the filing rule (forge#188/#189).

The doc sweep replaces the repeated shapes in skills and standards with
`forge-gh`, and leaves the one-off REST calls (search, dependabot alerts,
actions runs, compare, sub-issues, dependencies) as `gh api`.

## Prior Art

No research conducted: the operations, their REST paths and the runner
contract already exist in `tools/github-rest/lib/rest.js`; this exposes them.

### Checked and refuted

None.

## Rabbit Holes

- **`gh pr ready` has no REST endpoint** (draft → ready is GraphQL only; the
  cloud uses a proxy path). Out of scope; the docs keep their current form.
- **Merging** stays `forge-merge`; `forge-gh` gets no merge command, so there
  is still one gated route.
- **The porcelain guard matches `forge-gh issue …`** (`\bgh` sees a word
  boundary after the hyphen). The shared matcher gets a lookbehind.

## No-gos

- Not a general `gh` replacement; only the operations the skills repeat.
- No change to the hook's behaviour for raw `gh` / REST PR writes; it stays as
  the backstop.

## Conventions

Bin registered in `package.json`; code in `tools/forge-gh/`, tested offline
with an injected runner like `tools/work-item`.
