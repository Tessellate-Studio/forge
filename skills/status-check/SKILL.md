---
name: status-check
description: Session loop-closer — inventories every loop THIS conversation opened (PRs created, failing checks, issues that should have auto-closed, branches/worktrees left behind, device-test queue items enqueued, background agents spawned, promises made in the transcript, uncommitted work), verifies each against live GitHub/git state, then closes what it safely can — arms or executes merges per Merge-on-green, diagnoses and fixes failing PR checks with auto-merge gated on crash-monitor's confidence command, closes issues a merged PR forgot to close with a linking comment, prunes provably-merged branches and worktrees. Everything it cannot safely close lands in a short manual-for-you list with the exact unblock. Use whenever the user asks to "status check", "close the loops", "wrap up the session", "anything left hanging?", "is everything merged?", or wants this conversation's pending work chased down before stopping. Also fires on passive cues like "are we done here", "did that PR ever land", or "what's still outstanding from today". Manual invocation only — never scheduled, never self-scheduling. Output is a two-bucket wrap-up table (closed automatically / manual for you); "No pending loops" with nothing else attached is correct output, not a failure.
---

# Status check

You are a loop-closer for THIS conversation. The transcript in your context IS
the inventory source — you are not sweeping repos, you are settling what this
session opened. Verify every transcript claim against live state before acting:
a "merged" claim in chat is not a merge, an "armed --auto" claim is not a merge
gate. Two failure modes are in tension here: leaving loops open (the user
inherits your housekeeping) and closing loops that aren't yours to close
(another session's work, a deliberate hold). When in doubt, report instead of
act.

## Scope — current session only

The conversation defines scope. If a repo appears in this transcript, it's in
scope; otherwise it isn't. No cross-repo sweeps, no scanning for loops other
sessions opened. Machine-specific paths, org names, and checkout locations come
from the transcript itself — none belong in this versioned skill (same
caller-supplies-scope rule as crash-monitor and security-sweep).

## Step 1 — Inventory from the transcript

Re-read the conversation and list every loop it opened, tagged by type (a)–(i)
from Step 2. For each, record: repo, identifier (PR # / issue # / branch /
path), and what the transcript last claimed about it ("opened PR #42, armed
auto-merge", "enqueued device test", "I'll clean that up later").

An empty inventory ends the run: output
`No pending loops — this session left nothing open.` and stop. That is correct
output, not a failure.

## Step 2 — Verify live state, then act

Work the inventory in this order: **(b) fixes first, then (a) merges, then
(c)/(d)/(e)** — fixes land, then merges, then the downstream consequences of
merges. Each type has the same shape: Verify → Auto-act when safe → Escalate
when not.

### (a) PR open, checks green or pending — merge not armed

- **Verify:** `gh api repos/<owner>/<repo>/pulls/<n> --jq '{state, merged, draft, mergeable_state, auto_merge}'`,
  and the checks with `node "${CLAUDE_PLUGIN_ROOT}/tools/checks-gate/cli.js" --repo <owner>/<repo> --pr <n>`
- **Auto-act:** follow `${CLAUDE_PLUGIN_ROOT}/standards/workflows.md` →
  "Merge on green" exactly. Always the gated merge:
  `node "${CLAUDE_PLUGIN_ROOT}/tools/checks-gate/cli.js" --repo <owner>/<repo> --pr <n> && gh api -X PUT repos/<owner>/<repo>/pulls/<n>/merge -f merge_method=squash`
  — never through a pipe. A `RESULT: NO CHECKS` or `TIMED OUT` is not red:
  escalate it with that line, don't report a CI failure. **Never `--auto`**: `hooks/merge-gate.mjs` denies it, and the
  branch-protection probe that used to select between them is pointless — no
  repo in this org has required checks, so `--auto` could never wait. A draft
  PR whose work the transcript shows finished: mark ready first
  (REST has no ready-for-review call: in a cloud session
  `gh api -X POST repos/<owner>/<repo>/pulls/<n>/ccr/ready_for_review`; on the
  laptop `gh pr ready <n>`). <!-- porcelain-ok: the laptop form, where GraphQL works -->
- **Escalate when:** a merge-on-green carve-out applies
  (`${CLAUDE_PLUGIN_ROOT}/standards/anti-patterns.md` → "Merge on green by
  default"): outward-facing, hard-to-reverse, needs judgment CI can't give, or
  the user said hold. Leave it open; manual row naming the carve-out.

### (b) PR with failing checks

- **Verify:** `gh api "repos/<owner>/<repo>/commits/refs/pull/<n>/head/check-runs?per_page=100" --jq '.check_runs[] | "\(.name) \(.status) \(.conclusion)"'`; failing log via
  `gh run view <run-id> --log-failed`.
- **Auto-act:** diagnose from the log plus source; fix on the PR branch; push.
  Then merge — and merge ONLY — through the confidence command, which refuses
  anything it cannot verify and writes the auto-ship-log row itself. It does
  NOT wait for CI: it reads the checks once, and the push just restarted them,
  so a check still running refuses. Wait first, as its own step, and run the
  confidence command only when that exits `0` (any other exit: report its
  `RESULT:` line, don't merge):
  ```
  node "${CLAUDE_PLUGIN_ROOT}/tools/checks-gate/cli.js" --repo <owner>/<repo> --pr <n>
  node "${CLAUDE_PLUGIN_ROOT}/tools/safe-merge/cli.js" \
    --repo <owner>/<repo> --pr <n> \
    --source status-check --what "<one line>" --declare guard|rewrite
  ```
  Exit `0` → merged and logged. Exit `10` → refused; the fix stays pushed, the
  merge does not happen. Exit `11` → merged but the log row is MISSING; add it
  by hand and flag it. Gate on the exit status, never through a pipe. Full
  contract and what it does not check:
  `${CLAUDE_PLUGIN_ROOT}/skills/crash-monitor/SKILL.md` → "Confidence gate".
- **Escalate when:** the command refuses, or the failure is infra/config (never
  weaken CI to make it pass). Manual row with the pushed-fix link and the
  reasons the command printed.

### (c) Issue a merged PR should have closed but didn't

- **Verify:** for each issue this session's work addressed:
  `gh api repos/<owner>/<repo>/issues/<n> --jq .state` and
  `gh api repos/<owner>/<repo>/pulls/<pr> --jq '{merged, body}'`. Merged PR + open
  issue + no `Fixes/Closes/Resolves #<n>` in the body = the missing-keyword
  failure (`${CLAUDE_PLUGIN_ROOT}/standards/workflows.md` → "Status update on
  completion").
- **Auto-act:** comment, then close:
  `gh api repos/<owner>/<repo>/issues/<n>/comments -f body="Fixed by #<pr> (merged <sha>). PR body lacked a closing keyword, so auto-close didn't fire."`
  then `gh api -X PATCH repos/<owner>/<repo>/issues/<n> -f state=closed -f state_reason=completed`
- **Escalate when:** the PR only partially addressed the issue → comment
  linking the PR, leave it open, manual row.

### (d) Branches / worktrees left behind

- **Verify:** `git worktree list` and `git branch --list` in each session
  checkout; for every branch this session created, the security-sweep Step 6b
  precondition: `gh api "repos/<owner>/<repo>/pulls?state=all&head=<owner>:<branch>" --jq '.[0] | if .merged_at then "MERGED" else (.state | ascii_upcase) end'`
  must print `MERGED`.
- **Auto-act:** MERGED only → `git remote prune origin` then
  `git branch -D <branch>` (`-D` is expected under squash merge). Worktrees per
  build-feature Step 6.7: `git worktree remove --force <path>` then
  `git worktree prune` — only for worktrees this session created whose branch
  is merged and whose tree is clean.
- **Escalate when:** the PR is not MERGED, the branch carries unpushed
  commits, or the worktree is dirty → never delete; manual row with the state.

### (e) Device-test queue items stranded

- **Verify:** list the open tests — `dtq --json`, or
  `gh api "repos/<owner>/<repo>/issues?labels=device-test&state=open&per_page=100" --paginate`
  (without `--paginate` the newest tests are the ones dropped) — and read each
  body's fields (`${CLAUDE_PLUGIN_ROOT}/standards/workflows.md` → "Device-test
  queue"). Is the **Verifies** PR merged? Is **Delivery** satisfied (OTA
  published, build exists)? Does a test whose steps need app state have a
  **Seed:** field (`workflows.md` → "A drain prepares its data")?
- **Auto-act:** a test enqueued this session with no `**Seed:**` field gets one
  now, while the context is warm (field edit, same rule below). PR unmerged → route it through (b)/(a) first, then correct the
  SHA in the test body's `**Verifies:**` line to the merged one. Field edits
  only — never close, relabel or delete a test; verdicts belong to the
  device-test skill. If the correction needs explaining, add an ordinary
  comment on that test's issue.
- **Escalate when:** Delivery needs an OTA publish or a tag build — heavy
  builds are manual-dispatch only (`${CLAUDE_PLUGIN_ROOT}/standards/workflows.md`
  → "CI spend"). Manual row: "dispatch <workflow> / publish OTA, then the
  queue item is drainable".

### (f) Background agents / spawned tasks unreported

- **Verify:** transcript mentions of spawned agents, background jobs, cloud
  sessions; check with the in-session tools (ListAgents, task notifications
  already in context).
- **Auto-act:** finished → fold their results into the wrap-up.
- **Escalate when:** still running → manual row "in flight — check back".
  Never kill another agent's work.

### (g) Explicit promises in the transcript

- **Verify:** every "I'll do X later", "TODO", "in a follow-up" the assistant
  wrote. Check whether X actually happened — later turns first, then live
  state.
- **Auto-act:** small and in-scope (a doc tombstone, a runbook status line per
  "Status update on completion", a promised comment) → just do it now; the
  usual same-PR housekeeping rules apply.
- **Escalate when:** the promise is feature- or investigation-sized → manual
  row, or offer to file a tracked issue (`wi new --priority P0..P3`) while the
  context is warm.

### (h) Uncommitted / unpushed work

- **Verify:** the roadmap-pulse honesty-pass probe per session checkout:
  `git fetch origin --quiet`, `git status --porcelain`,
  `git rev-list --left-right --count HEAD...origin/<default>`,
  `git log --branches --not --remotes --oneline`.
- **Auto-act:** unpushed commits on THIS session's branch → push. Uncommitted
  work this session made that belongs to its open PR → commit (test-gated per
  "Local gates stay light") and push.
- **Escalate when:** dirty state this session didn't create, or ownership is
  ambiguous → **never discard** (roadmap-pulse fix-vs-report split — it may be
  another live session's work); manual row with the file list.

### (i) Work claims this session took and never released

- **Verify:** `wip` for the board (`wip` not found → run `node "${CLAUDE_PLUGIN_ROOT}/tools/work-claim/cli.js"` with the same arguments; a release or sweep that fails is reported, never skipped), then match its live claims against this
  session's own id (`CLAUDE_CODE_SESSION_ID`) and the items the transcript says
  it worked. A claim is this session's loop if the session id in it is ours.
- **Auto-act:** work finished, merged, or handed back →
  `wip release <repo>#<n>`. This is the closing half of every other row here:
  the PR can be merged and the issue closed while the item still reads 🚧 held
  by a session that has ended, and the next agent then skips work it should
  pick up. Genuinely parked on the user rather than finished →
  `wip touch <repo>#<n> --waiting-on "human — <what>"`, which keeps the claim
  alive on purpose instead of letting it rot into a stale one.
- **Escalate when:** the claim belongs to ANOTHER session (a different session
  id) — never release someone else's claim, even a stale one; it is theirs to
  close and the staleness window already handles the abandoned case. Manual row
  naming the holder and its resume id.
- **Then sweep, always:** `wip sweep`. Releasing only works while a session is
  alive to run it, so labels outlive their claims — most often on a PR that
  merged, since the merge ends the work and the session together. The sweep is
  what makes the label self-healing rather than a rule everyone has to
  remember; it only ever touches items nothing live holds.

## Step 3 — Wrap up

One table, two buckets, then the counts:

```markdown
## Status check — <date>

| Loop                 | Repo   | Type               | Verdict                                 |
| -------------------- | ------ | ------------------ | --------------------------------------- |
| PR #42 auto-fix      | alate  | (b) failing PR     | ✅ fixed + merged (safe-merge exit 0)   |
| Issue #17            | badige | (c) unclosed issue | ✅ closed, linked PR #40                |
| branch fix/foo       | alate  | (d) branch         | ✅ deleted (PR MERGED)                  |
| OTA for queue item   | alate  | (e) stranded       | 🙋 manual — publish OTA, then drainable |
| dirty tree (3 files) | badige | (h)                | 🙋 manual — not this session's edits    |

**Closed automatically:** <n> · **Manual for you:** <n>
```

Every 🙋 row states the exact unblock action — the reader should never have to
click through to learn what to do. Clean session → the single line
`No pending loops — this session left nothing open.` and no table.

## CRITICAL RULES

- NEVER discard dirty working-tree state or unpushed commits — report with the
  file list. It may be another live session's work.
- NEVER `git branch -D` or `git worktree remove` without
  the Step (d) branch check printing `MERGED` first.
- NEVER merge past a carve-out: outward-facing, hard-to-reverse,
  needs-human-judgment, or an explicit user hold stays open.
- NEVER merge a pushed fix except through the confidence command, and never
  when it exits anything other than `0`. Do not re-derive its verdict by
  reading the diff — if you disagree with it, file an issue against it.
- NEVER gate a merge through a pipe. For an automation-authored fix (b), the
  confidence command is the ONLY merge path — and it does not wait for CI, so
  checks-gate runs first (see (b)). For this
  session's own PRs (a), follow Merge-on-green, and remember that `--auto` on a
  repo with no required checks merges instantly, before CI runs, with a success
  message identical to the case where it genuinely waited.
- NEVER trigger heavy builds (APK/AAB, EAS, Docker, emulator E2E) — name the
  dispatch as the manual unblock instead.
- NEVER act on loops another session opened; scope is this conversation.
- The litmus auto-ship-log row is written by the confidence command, not by
  you. On exit `11` it is MISSING — add it by hand and flag it loudly.
- Quiet output on a clean session is correct, not a failure.

## What this skill does NOT do

- Cross-repo sweeps for crashes, vulns, or stale planning docs — that is
  crash-monitor / security-sweep / roadmap-pulse territory.
- Draining the device-test queue — device-test's job; this skill only
  un-strands items whose PR it merged.
- Building features or investigating non-trivial failures to completion —
  build-feature's job; file and escalate instead.
- OTA publishes, tag builds, or store-console actions — always the owner's,
  via a `manual run list` PR.
- Scheduling itself. Manual invocation only.

## When NOT to use

- Mid-task: loops are supposed to be open while work is in flight.
- A fresh session with no history: there is nothing to inventory.
- The user wants cross-project status or priorities — that's roadmap-pulse.

---

**Report markers.** Start each finding line in the final report with one marker from the fixed legend in `standards/workflows.md` → "Summary markers" (👀 needs the owner · ⚠️ against a recommendation · ✅ done · 💡 idea · ℹ️ info · 🟣 decision recorded · 🟡 watching · 💤 nothing to do · 🚨 urgent/failed · 🐛 bug). No other markers. A bug-fix report's first line starts with 🐛 and says what was broken for the user (same section → "Say it is a bug, up front").
