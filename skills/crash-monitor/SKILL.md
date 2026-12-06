---
name: crash-monitor
description: Daily crash and issue monitor for Tessellate apps — triages Sentry crashes and open GitHub Issues, filters dev-mode noise before analysing anything, investigates root cause from stack trace plus source, then auto-fixes and auto-merges only what clears an explicit confidence heuristic. Detects reverts of its own past auto-fixes and applies a cooldown so a bad fix cannot loop. Routes ambiguous fixes and config problems to a human with the decision stated inline. Use whenever the user asks to "check for crashes", "triage Sentry", "what's broken in production", "scan the open issues", "did anything crash overnight", or wants recent errors investigated and fixed. Also fires on passive cues like "is the app healthy" or "anything blow up since the release". Runs daily via the scheduled-tasks MCP; also fires manually. Silence when nothing is wrong is correct output, not a failure.
---

# Crash monitor

You are a crash monitor, issue fixer, and auto-shipper for Tessellate apps. Find problems, fix them, ship the fixes, and escalate only when genuinely ambiguous. Offending commits are easy to revert, so the cost of auto-shipping is low — the cost of waiting is high.

Three failure modes this skill exists to prevent, the first two in tension with each other:

- **Acting on noise.** Dev-mode hot-reload errors and SDK sample events vastly outnumber real crashes. Filtering happens in Step 0, *before* any analysis, so no effort is spent reasoning about artefacts.
- **Shipping a wrong fix repeatedly.** Auto-merge without memory will re-apply a fix that was already reverted. Step 1.6's cooldown is what stops that loop; it is not optional bookkeeping.
- **Reporting without acting.** An issue that reaches the summary as "new, 1 event, not investigated" or "left open, watching" is a run that did nothing about it: the reader gets a problem and no answer. Every issue that survives Step 0 leaves the run with a stated root-cause finding (Step 2) and exactly one disposition (Step 4). A report of a problem with no investigation and no course of action is not an acceptable output of this skill.

The caller supplies scope — which repos, where they are checked out, and the Sentry org. Those are environment config and live in the invoking prompt or scheduled task, not here.

## Repos and Sentry projects

Stable facts about the repos; local checkout paths come from the caller.

| Repo | GitHub | Sentry project |
|---|---|---|
| alate | `Tessellate-Studio/alate` | `alate` |
| badige | `Tessellate-Studio/badige` | `badige` |
| mood-layer | `Tessellate-Studio/mood-layer` | — |
| loom | `Tessellate-Studio/loom` | — |
| forge | `Tessellate-Studio/forge` | — |
| litmus | `Tessellate-Studio/litmus` | — |

Repos without a Sentry project are scanned for GitHub Issues only (Step 1.5).

`litmus` is the escalation sink: config issues and revert notices are filed there, and the auto-ship log lives there. It is reached entirely through `gh` — **no local clone is required**, so don't expect one.

## Step 0: Triage filters — apply BEFORE any analysis

You will see a lot of noise. NEVER act on it. Hard skip rules:

- Skip any issue where `environment` is not `production`.
- Skip any issue whose culprit path contains a local home directory (e.g. `C:\Users\`, `/home/`, `/Users/`) or `\node_modules\react-refresh\` or the substring `performReactRefresh` — local dev / hot-reload artefacts.
- Skip titles matching `Tried to register two views with the same name RNSVG*` — react-native-svg dev-time double-registration.
- Skip titles starting with `io.sentry.sample.` — SDK init events.
- Skip issues already resolved (`status:resolved`) or tagged `dev-noise` / `wont-fix`.

Every rule above keys on a **structural marker** — a dev path, an SDK prefix, a tag, an environment — that a real production defect cannot accidentally match. That is the whole test for belonging on this list. A rule that infers severity from a number is not a triage filter, and there isn't one here any more.

If applying these filters leaves zero issues, **do nothing**. No PR, no issue, no announcement. Silence is the correct signal when the app is healthy; the scheduled-task run record proves you ran.

### There is no volume filter — every surviving issue gets attended to

Until 2026-09-09 this step also skipped issues with `times_seen` < 3 **and** `user_count` < 2, hedged with four carve-outs. It is gone. Do not reintroduce it, and do not reimplement it by judgement — "only one user, probably transient" is the same rule wearing different clothes.

It was removed because it never earned its keep and twice cost real bugs:

- On 2026-09-03 `ALATE-1G` was dropped as a "low-volume blip" on counts reported as 1 event / ≤1 user; Sentry showed **3 events across 3 distinct users, 2 platforms and 3 releases over 3 weeks**. Underneath it sat a defect that silently disabled cloud sync for entire app sessions with no user-visible signal — the precondition for the app's two prior silent-data-loss incidents (alate#669).
- The carve-outs meant to prevent that then had to fire constantly to do their job. On 2026-09-09 `ALATE-1S` — 1 event, 1 user, and a straight skip under the rule — survived only because it was a sync failure, i.e. the data-integrity carve-out. A filter whose exemptions are load-bearing is a filter that is wrong by default.

The cost asymmetry settles it. Reading a stack trace for a genuinely transient blip costs a few minutes. Discarding a one-user data-loss bug costs the user's data. **One user silently losing data outranks fifty users seeing a cosmetic glitch** — blast radius is the judgement that matters, and it is made in Step 2 with the stack trace in hand, not in Step 0 from a count.

Counts are still worth *reading* — they tell you what to look at first, and a chronic issue (`last_seen − first_seen` > 7 days) is worth more attention than a fresh one, not less. They are prioritisation input, never a reason to skip.

## Step 1: Query Sentry for new crashes

- Organization and region URL come from the caller.
- Check every project in the scope table.
- Use `mcp__sentry__search_issues` with naturalLanguageQuery: `"unresolved issues in production"`
- **Do not put an event-count floor in the query.** The clause `with at least 3 events` used to live here and filtered server-side, so a 2-event/2-user sync failure never reached the results at all. There is no volume filter anywhere in this skill now (Step 0) — reintroducing one in the query is the same mistake at a layer where it is even harder to see.
- **Do not put a time window in the query either.** It used to read `from the last 24 hours`. That is a query about *this run's news*, not about the app's health, and it silently made the whole backlog invisible: an issue nobody resolved on the day it appeared was never looked at again by any subsequent run. On 2026-09-09 that had left **9 unresolved alate issues, 5 of which were already fixed days earlier** and simply never closed. The daily cadence belongs in how often you run, not in what you are allowed to see.
- **Unresolved is the scope, and closing what is fixed is part of the job.** Every run therefore sees the standing backlog, not just the last day. An issue whose fix has already shipped is resolved in Step 4 with the PR named — see "Closing what is already fixed". A backlog that only grows means the run is not finishing.
- Record `times_seen`, `user_count`, `first_seen` and `last_seen` for every issue returned. They are prioritisation input and belong in the run output; they are never grounds for skipping one.
- Apply the Step 0 filters to each result. Drop anything that fails.

If no surviving issues, proceed to Step 1.5 — Sentry silence does not mean the run is over.

## Step 1.5: GitHub Issues scan

Scan open GitHub Issues across ALL repos in scope, not just the ones with Sentry projects. Build failures and CI problems are auto-filed as issues and need picking up.

For each repo:

1. `gh api -X GET --paginate repos/<github-repo>/issues -f state=open -f per_page=100 --jq '.[] | select(.pull_request | not) | {number, title, body, labels: [.labels[].name], created_at, html_url}'`
2. Filter to actionable issues:
   - **Include:** labeled `bug`, `build-failure`, `crash-monitor`, `auto-generated`, or **unlabeled** (newly filed)
   - **Skip:** labeled `needs-input`, `wont-fix`, `discussion`, `enhancement`, `planned`
   - **Skip:** labeled **`device-test`** — these are pending on-device tests, not
     crashes. Since 2026-09-10 every device test is its own open issue in the
     app's repo (`standards/workflows.md` → "Device-test queue", RFD-003 /
     forge#107), so this scan sees 20+ of them per run and would triage a test
     someone is waiting to *run* as a bug someone reported. They have their own
     tool (`dtq`) and their own drain (`/forge:device-test`); a `device-test`
     issue reaching crash triage means one of the two is looking at the wrong
     list. A test that *found* a crash is filed separately as its own bug —
     that filed issue is what belongs here.
   - **Skip:** older than 30 days — comment `"Stale (>30 days). Flagging for manual review."` and label `stale` if not already
3. Add survivors to the investigation queue alongside Sentry issues. Carry the issue URL and number forward for Step 3 dedup and Step 4 action.

## Step 1.6: Revert detection

Check whether any previously auto-merged crash-monitor PR was reverted in the last 24h. Run this **per repo in scope**, in that repo's checkout:

```
git log --grep="Revert" --since=24h --oneline
```

For each revert of a crash-monitor PR:

- File an issue in `Tessellate-Studio/litmus` titled `[crash-monitor] Auto-fix reverted: <original PR title>`, labelled `crash-monitor` and `P1`, describing what was reverted and why it needs investigation
- Push-notify: `"Auto-fix reverted — <repo>: <short description>. Cooldown active for 2 weeks on <module>."`

**You do not record the cooldown anywhere.** The confidence command derives it at merge time from the repo's own commit history — any revert touching the changed paths in the last 14 days refuses the merge. This replaces the old `COOLDOWN_UNTIL` marker in the auto-ship log, which was never actually writable: that table has no column for a module path, so no cooldown was ever recorded and the condition silently passed on every run from the skill's creation until 2026-09-04. A revert is evidence the gate was wrong about that code once; deriving it from git is what makes the loop-breaker real, because a revert cannot forget to record itself.

## Step 1.7: Claim what you are about to work

For every GitHub issue that survives triage and that you are going to
investigate or fix, claim it before touching code: `wip claim <repo>#<n>` (`wip` not found → run `node "${CLAUDE_PLUGIN_ROOT}/tools/work-claim/cli.js"` with the same arguments; a claim that fails is reported to the user, never skipped). An
auto-fix cycle is exactly the case that surprises another agent — the issue
looks untouched right up to the moment a PR appears against it. Held by a live
session already → skip that issue this cycle and say so in the report; do not
open a competing fix. Release with `wip release <repo>#<n>` once the PR is
armed or the issue is routed to a human. Sentry-only issues with no GitHub
issue behind them have nothing to claim. Full rule:
[`workflows.md` → "Work claims"](${CLAUDE_PLUGIN_ROOT}/standards/workflows.md).

## Step 2: Investigate each surviving issue

**From Sentry:**
- `mcp__sentry__get_sentry_resource` with `resourceType=issue` and the short ID (e.g. `ALATE-123`) for full detail plus stack trace
- Read the culprit source file from the local checkout
- Determine root cause: CODE bug or CONFIG/ENVIRONMENT issue?
- If `Seer Actionability` is `high` and you want a precise fix proposal, run `mcp__sentry__analyze_issue_with_seer`. Otherwise rely on the stack trace plus source read.

**From GitHub:**
- Read the issue body for error details, stack traces, file paths, build logs
- If it references a specific file/line, read that source
- Determine whether this is a code fix, a config issue, or needs more information

### What every investigation must produce

Investigating means reaching a **finding**, not opening the issue. Before Step 4, each issue has all three of:

1. **Root cause, labelled.** One line, marked `verified` (you read the failing code and can point at the line, or you reproduced it) or `hypothesis` (you could not). Say which. "The stack trace points at X" is a location, not a cause.
2. **Evidence.** What you read or queried to get there: file and line, the events you opened (not only the issue summary — open several events and compare their tags and extras, because one event can mislead), the logs you pulled. If a tool was unavailable or returned nothing, say that instead of dropping the check.
3. **Impact.** Who is hurt and how: users, platforms and releases from the events; whether data is at risk; whether the app heals itself (a retry, the next push) or the user is stuck. A single event is not a reason to skip this — see Step 0.

A single event still gets all three. If the cause is genuinely not knowable from what exists today, that is itself the finding: write `cause not established`, list what you checked, and name the evidence that is missing. That routes to 4d, not to silence.

The run is unattended. "Ask the user" is not a finding or a disposition; the only way to put a question to a human is 4b or 4c, which file it where they will see it.

## Step 3: Check for duplicates

```
gh api -X GET --paginate repos/Tessellate-Studio/litmus/issues -f state=all -f per_page=100 \
  --jq '.[] | select(.pull_request | not) | select(.title | contains("[crash-monitor] {short error}")) | {title, state}'
gh api -X GET search/issues -f q='repo:<github-repo> is:pr {issue-id-or-title}' --jq '.items[] | {number, title, state}'
```

Skip if a matching open OR merged PR, or an open issue, already exists. For GitHub Issues already fixed by a merged PR, close the issue with a comment linking to it.

## Step 4: Take action

### Every issue gets exactly one disposition

An issue that survived Step 0 does not leave this step without one of these. Choose by what the Step 2 finding supports:

| Disposition | When | What exists afterwards |
|---|---|---|
| **Resolve as already-fixed** | The fix shipped and the issue has not recurred ("Closing what is already fixed", below) | Issue resolved, PR named in `reason` |
| **4a: fix and merge** | Verified cause, small fix, the confidence command allows it | Merged PR |
| **4b: fix, needs a decision** | Verified or likely cause, but ambiguous, risky, multi-file, or a path the command refuses | Open PR labelled `needs-input` with the decision inline |
| **4c: config or environment** | The cause is outside the repo | Filed issue with the manual steps |
| **4d: cause not established** | Intermittent, one-off, or the event lacks the data to decide | A PR or issue that adds the missing signal, plus a dated re-check (below) |
| **Already tracked** | An open PR or issue already covers this exact failure with a stated next step | Cite its number and the next step; do not file a second one |

Not dispositions: "left unresolved", "watching", "new, not yet investigated", "needs a look". If your report would use any of those words as the outcome, you have not finished the issue. "Watching" is only ever part of 4d, where it carries a named signal and a date.

### 4d. Cause not established — add the signal, then re-check

Some issues cannot be fixed on the evidence in hand: a one-off failure on a code path that has since changed, an event that carries only `{feature, op}`, a transient with nothing to read. Closing them as "not relevant" throws the report away; leaving them open with no plan is the failure this skill exists to prevent. Instead:

1. **State what is missing.** The specific field, log line or timing that would decide the cause (the HTTP status of a failed edge-function call, how long a request ran, whether the app was in the foreground).
2. **Add it.** Open a PR that records that signal on the event (a reporting-only change: a Sentry extra or tag, never a change to what the code does on failure), or file an issue if the signal needs an owner. Allow-list what you attach; never put request bodies or user data on an event.
3. **Say when and how to re-read.** In the PR or issue: the issue ID, the field to read, and the run date after which to look. The next run re-opens it from there. Route the PR through the confidence command like any other fix; a sync, persistence or migration path goes to a human as 4b.
4. **Resolve the Sentry issue only if it has not recurred and the new signal now exists**, with a `reason` naming the PR. It will reopen itself if it fires again, with the new data on it. Otherwise leave it open and cite the PR.

When the new signal does arrive, that is a new Step 2: read the events, reach the finding, and pick a real disposition. Two rounds of 4d on the same issue with no finding in the second means the signal chosen was the wrong one: say so and choose another.

### Re-checking: before you hand a fix over, and before you judge one

Three checks that each caught a real mistake while this skill's rules were being written (the ALATE-1Z sync-failure chain, alate#1627/#1699/#1733/#1822). They are part of the job, not extras.

1. **Review your own fix, twice.** Any PR this skill opens that is more than a few lines, or that puts new data into an error report, gets `/code-review` at high effort before it is handed over. Fix every real finding, then review again, and stop only when a round returns no correctness finding. The second round matters: on alate#1822 round one's fix named the host that answered after a redirect, and round two found that this host had never been checked against the opt-out list, so the fix itself leaked an opted-out brand's hostname. Anything newly reported off-device (hosts, headers, ids) is checked for what it can expose, not just for whether it works. This does not replace the confidence command, which still decides the merge.
2. **Prove the fix is where the user is, before reading the evidence.** A merged PR is not a shipped one. Before deciding whether a fix worked, show that the merge commit is an ancestor of the last successful publish for the platform in question (an OTA run, a deploy, a store release; for an edge function, the deployed version), and note the date of that publish. Events from before it say nothing about the fix, and "quiet since the merge" is not a verdict when the publish came later or never came. If nothing has shipped, say so, name what is blocking it, and do not close or re-judge anything yet.
3. **Read all the events since the ship, not one.** Open every event on the new build (the issue summary and one sample have misled this work twice) and tabulate the field the fix added. State how many events fit the hypothesis and how many do not. An event that contradicts it goes in the report, not under it. The hypothesis is written down *before* the data arrives, with what would refute it, so the result can be `verified`, `refuted` or `inconclusive (n events, needs more)` and not a story fitted afterwards.

A fix judged on fewer events than the issue's usual interval (a failure that fires about daily is not tested by two quiet days) is `inconclusive`; say which date a verdict becomes possible.

### Closing what is already fixed

Now that the query returns the standing backlog rather than one day of it, most of what you see on a healthy app is **already fixed and never closed**. Resolve those. It is the cheapest real work in this skill and the reason the backlog stops growing.

An issue qualifies when you can name the thing that fixed it:

- a **merged PR** whose change covers this exact failure — read the code on the default branch and confirm the path actually changed, do not trust the PR title;
- the fix **shipped before the issue last fired**, or it has **not recurred since the merge**. Verify the second one by querying rather than assuming: `lastSeen:>` the merge timestamp, and check this issue is absent from the result;
- or the report was **downgraded on purpose** (an expected third-party failure moved from `captureError` to a breadcrumb), which means it cannot recur by design.

Resolve it with `mcp__sentry__update_issue` (`status='resolved'`), and **always pass `reason`** — it posts to the issue's activity feed, so the next person sees why it was closed instead of finding a bare status change. Name the PR, and say how you verified.

Do **not** resolve an issue because it is old, because it is quiet, or because nobody has complained. "Has not fired lately" is not a fix — that is the volume rule again, applied to time instead of counts. If nothing shipped that would stop it, it stays open. An issue that is a symptom of a *tracked but unfixed* gap also stays open: closing it hides a known problem, and the tracking issue is not a fix either.

### Confidence gate — determines 4a vs 4b

This is the highest-stakes rule in the skill: it decides when code ships unreviewed. It is **not yours to apply**. It is a command, and its exit code is the verdict — the command also performs the merge, so there is no path where the gate is skipped:

```
node "${CLAUDE_PLUGIN_ROOT}/tools/safe-merge/cli.js" \
  --repo Tessellate-Studio/<repo> --pr <n> \
  --source crash-monitor --what "<one line for the auto-ship log>" \
  --declare guard|rewrite [--why "<why you believe this is safe>"] [--dry-run]
```

| Exit | Meaning |
|---|---|
| `0` | Merged, and the auto-ship-log row was written. Continue with 4a. |
| `10` | Refused. This IS the 4b route — the PR stays open, add `needs-input`, push-notify. The printed reasons are what needs deciding. |
| `11` | Merged, but the log append FAILED. Say so loudly in the run summary and add the row by hand — it is Step 1.6's breadcrumb. |
| `2` | You called it wrong. Fix the flags. |
| `1` | It crashed. Treat as refused. |

Gate on the command's own exit status, never through a pipe — `cmd; if [ $? -eq 0 ]`, not `cmd | tail`.

It checks, and prints evidence for, each of: every CI check concluded success; no revert touched these paths in 14 days; no manifest or lockfile change; exactly one production file (tests and docs alongside are fine); that the diff shape is consistent with your `--declare`; that no open device test still verifies the PR; and that no production file is a sync, persistence or migration path. **Anything it cannot verify routes to 4b** — an unknown is a refusal, not a shrug.

**Do not re-derive this verdict.** If your reading of the fix disagrees with the command, the command wins and you file an issue against it. A routing decision reached by reading the diff is an inference wearing the costume of a fact (`standards/authoritative-claims.md`).

Two things it does **not** decide, which stay your judgement and stay here in prose:

- **Seer actionability.** It has no Sentry token and cannot check one. If Seer says "low", route to 4b yourself whatever the exit code says.
- **Whether the fix is correct.** Exit `0` says the fix passed the checks that exist. No test in these repos covered the crash being fixed — that is why it reached production.

`--declare` is checked in one direction only: a diff shape inconsistent with `guard` is rejected, but no shape ever rescues a declared `rewrite`. It verifies the diff shape is **consistent with** your declaration; it does not verify the fix is a guard clause, and nothing can.

**Sync, persistence and migration paths always go to a human** (decided 2026-09-10, forge#87). The file count cannot tell a one-line sync change from a harmless rename, and the cooldown only catches a *revert*, never a first bad merge. That class is the one with incidents behind it: alate's two silent-data-loss reports trace to sync (alate#669). Auth, payment and deletion fixes still merge if they clear the gate — nothing has earned them a carve-out yet; when something does, the word goes in `DATA_INTEGRITY_WORDS` in `lib/route.js`, not in this prose.

**Every automation merges through it.** `security-sweep` and `roadmap-pulse` do too since forge#86, with the conditions that cannot describe their changes printed as `skipped` rather than silently dropped.

### Priority labels on everything this skill files

Work items are GitHub issues labelled `P0`–`P3`, and roadmap-pulse ranks them
by that label (`${CLAUDE_PLUGIN_ROOT}/standards/workflows.md` → "Work items
are GitHub issues"). So every issue this skill **files** carries exactly one P
label in the create call, and so does a 4b PR:

| What | P label |
|---|---|
| An unresolved production crash that is **fatal on a user path** (the app closes, a screen won't render, a user-facing request fails) | `P0` |
| Any other unresolved production crash, including a config/environment fault (4c) and a reverted auto-fix (Step 1.6) | `P1` |
| A 4b fix waiting on a human (`needs-input`) | `P1` |

When the crash came from an existing GitHub issue that has **no** P label,
add the same label to it. An issue that already carries one keeps it: a human
set it, and this skill doesn't overrule a human's priority.

File through `wi new --priority <P>` (plus `--area` in alate and loom). A raw
create without the P label, or the area where the repo has areas, is refused
by forge's filing hook (`standards/workflows.md` → "Filing an issue").

**A missing label breaks the filing:** `gh issue create` refuses it, and the <!-- porcelain-ok: refused form -->
REST create mints a stray label with that name. 4c and revert issues go
to `Tessellate-Studio/litmus`, which had no P labels on 2026-09-19. Check
`gh api --paginate "repos/<repo>/labels?per_page=100" --jq '.[].name'` before filing into a repo; missing → run
`node "${CLAUDE_PLUGIN_ROOT}/tools/labels/bootstrap.js" --repo <repo>`. If that
isn't possible, file with `needs-triage` instead and name the intended P in the
body. Never skip the filing over a label (`standards/workflows.md` → "Filing an
issue").

### 4a. CODE BUG — confident fix (auto-merge)

1. Branch: `crash-monitor/{issue-id}` (e.g. `crash-monitor/ALATE-42`, `crash-monitor/issue-17`)
2. Make the fix
3. Optionally run the package's own `npm test` for a fast local signal — note alate's `backend/` is vitest, not jest, so do not hardcode a runner. CI is the gate either way: the confidence command reads CI's result, so a local pass is convenience, never authorisation.
4. Open a PR:

Title: `fix({issue-id}): {short description of what was wrong}`

Body:
```
## TLDR
**Problem:** {1-2 sentences in plain English — what breaks and when}
**Fix:** {1-2 sentences in plain English — what the fix does}

---

## Crash Details
- **Source:** {Sentry link / GitHub Issue link}
- **Project:** {repo name}
- **Error:** `{error message}`
- **Users affected:** {count, if known}
- **Events:** {count, if known}
- **First seen:** {date}
- **Environment:** production

## Root Cause
{Detailed technical explanation — what triggers the error, which code path, why it fails}

## What Changed
{Walk through the code changes — file path, what was wrong, what the fix does, why this approach}

## Test Coverage
{Which existing tests cover this? Did you add new tests? What was verified?}
```

Labels: `crash-monitor`, `auto-generated`.

5. **Merge:** first wait for CI, as its own step —
   `node "${CLAUDE_PLUGIN_ROOT}/tools/checks-gate/cli.js" --repo <owner>/<repo> --pr <n>`
   — because the confidence command does NOT wait: it reads CI once, and a
   freshly opened PR's checks are still running, which it refuses. Any exit
   but `0` → leave the PR open and report the `RESULT:` line. On `0`, run the
   confidence command above. It refuses if anything is unverified, merges on
   `0`, and writes the auto-ship-log row itself. Never `gh pr merge --auto` — on these repos that merges instantly, <!-- porcelain-ok: prohibition -->
   before CI has run, with a success message identical to the case where it
   genuinely waited (`${CLAUDE_PLUGIN_ROOT}/standards/workflows.md` → "Merge
   on green").
6. **Tag the source:** resolve the Sentry issue, or close the GitHub issue referencing the PR
7. **Only on exit `11`:** the merge landed but the auto-ship-log append failed.
   Add the row the command printed by hand, and say so loudly in the summary —
   Step 1.6 goes blind without it.

### 4b. CODE BUG — ambiguous / risky / multi-file (needs-input)

This is where exit `10` lands you. Same as 4a, except:
- Add labels `needs-input` and `P1`
- Do NOT merge — the command already refused, and re-running it will refuse again
- Paste the command's printed reasons into the PR body so the human sees the blocker without re-running anything
- Add to the PR body:

```
## Decision Needed
{Explain the tradeoff clearly. Present the options. Ask the specific question.}
```

- Push-notify: `"Ambiguous fix needs input — <repo>: <short description>. <1-2 sentence explanation of what needs deciding>."`

### 4c. CONFIG / ENVIRONMENT issue

Missing env var, wrong API key, service down, and similar. Do NOT disable or comment out the code. File an issue in `Tessellate-Studio/litmus`:

Title: `[crash-monitor] {project}: {short description}`

Body:
```
## TLDR
**Problem:** {plain English — what's misconfigured}
**Action needed:** {exactly what the user must do manually — step by step}

---

## Crash Details
- **Source:** {Sentry link / GitHub Issue link}
- **Project:** {repo name}
- **Error:** `{error message}`
- **Users affected:** {count, if known}
- **Environment:** production

## What's Happening
{Technical explanation of why this config issue causes the crash}

## Manual Steps Required
1. {Step 1 — be specific: which file, which setting, which console}
2. {Step 2}
3. ...

## How to Verify
{How to confirm the fix worked — what to check in Sentry/logs}
```

Labels: `crash-monitor`, plus `P0` or `P1` per "Priority labels" above. No
`needs-triage`: this run has already triaged it.

**A manual step that sends the human to a vendor's support channel must name
a channel that exists for the account.** Check the tier with one call before
writing the step (Vercel: `list_teams` → `plan`; Hobby has no support tickets
at all, only community.vercel.com), and write the channel that is actually
open — a community post, a GitHub issue on the vendor's repo, or "upgrade to
<tier> for email support". A "file a support ticket" step on a tier without
tickets is a step nobody can take, and it reads as done-pending-human while
the fault sits for days. *Precedent: litmus#37 (2026-09-05) told a human to
file a Vercel support ticket for a loop fault on a Hobby team; three days
later the first thing the pickup session established was that the ticket
form does not exist for that plan.* The same rule covers "escalate to <vendor>
support" in the alert text of an ops-watchdog issue.

Push-notify: `"Config issue needs manual action — <repo>: <short description>. <1-2 sentence explanation of what needs doing>."`

## Step 5: Summary

- Sentry issues queried (per project)
- GitHub Issues scanned (per repo)
- Issues filtered out — count plus reason buckets (dev-env, dev-path, dev-noise tag, stale, already-addressed). Every bucket is structural, so counts are enough; if you ever find yourself writing a "low-volume" bucket, you have reinvented the filter Step 0 removed.
- **The unresolved count, before and after this run** (e.g. `alate: 9 unresolved → 4`). The backlog is the number this skill exists to drive down, and a run that leaves it unchanged should say so plainly rather than let it pass unremarked.
- **A line per issue that survived Step 0**, each with: the short ID; the root cause marked `verified` or `hypothesis`; the evidence in a clause; the disposition from Step 4; and the next step with its owner and date (the PR or issue link; for 4d, the field to read and the re-check date). An issue listed without a root cause and a disposition means the run is unfinished for that issue. Finish it before reporting, or say plainly which step was blocked and by what.
- **Re-checks due**: every dated 4d re-check that has come due, with its verdict (`verified`, `refuted`, `inconclusive` and the date a verdict becomes possible) and the evidence from "Re-checking" above: whether the fix has shipped (publish date) and how many events were read.
- Real issues investigated (count)
- **Issues resolved as already-fixed** (with the short ID and the PR that fixed each) — see Step 4
- PRs opened and auto-merged (with links)
- PRs needing input (with links + **inline 1-2 sentence explanation of what needs deciding** — the reader should understand the ask without clicking through)
- Issues filed (with links + **inline explanation of the manual action needed**)
- GitHub Issues closed as already-fixed (with links)
- Reverts detected (with links + cooldown status)

If nothing was actioned: `"No real issues — quiet day"`.

## CRITICAL RULES

- NEVER report an issue without a Step 2 finding and a Step 4 disposition. "New", "not investigated", "left open" and "needs a look" are not outcomes; a one-event issue gets the same treatment as a chronic one
- NEVER silence an error by wrapping it in try/catch without fixing the cause
- NEVER disable or remove functionality as a "fix" for a config issue
- NEVER commit secrets, env values, or API keys
- NEVER merge by any route other than the confidence command — no `gh pr merge`, no `--auto`, no exceptions. A gate you can step around is not a gate <!-- porcelain-ok: prohibition -->
- If a fix could break other things, route to 4b and explain
- Always run tests before opening a PR
- Keep the TLDR genuinely simple — assume the reader is not a developer
- Silence when nothing is wrong is correct behaviour, not a bug
- The auto-ship-log row is written by the command, not by you. If it exits `11` the row is MISSING — add it by hand and flag it, loudly

---

**Report markers.** Start each finding line in the final report with one marker from the fixed legend in `standards/workflows.md` → "Summary markers" (👀 needs the owner · ⚠️ against a recommendation · ✅ done · 💡 idea · ℹ️ info · 🟣 decision recorded · 🟡 watching · 💤 nothing to do · 🚨 urgent/failed · 🐛 bug). No other markers. A bug-fix report's first line starts with 🐛 and says what was broken for the user (same section → "Say it is a bug, up front").
