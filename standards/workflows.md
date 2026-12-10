# Development workflows (platform standard)

**This file is the single home for the working rules every Tessellate app
follows.** An app's `CLAUDE.md` carries a ONE-LINE pointer per rule — never a
restatement. A rule written in two places drifts two ways; when a rule here
needs an app-specific delta, the app notes only the delta under its own
"App-specific" section and links back here.

Rules that are anti-patterns (merge-on-green, concurrent-session isolation,
TDD-for-data-flows, …) live in [`anti-patterns.md`](./anti-patterns.md) and are
only _linked_ from here — same single-home principle.

---

## Process tiers — which rules never bend

Owner rule, 2026-09-25: **consistency in process is the point, and processes
have priorities.** When time, scope or cost forces a trade-off, the critical
tier is never skipped; a minor process may be, but the skip is **named out
loud** in the report ("skipped /simplify — one-line fix"). A skipped critical
process is a defect, whatever else shipped.

| Tier | Process | Home |
|---|---|---|
| **Critical** | OWASP / security triage | `security-triage.md` |
| **Critical** | Everything through a PR; nothing committed to `master` | "Finished PRs go ready and merge on green" |
| **Critical** | The agent marks a finished PR ready, merges it on green and fixes red itself | same |
| **Critical** | A merge is confirmed by the PR's state, never an exit code | same |
| **Critical** | Work claims and device claims (`wip`) | "Work claims", "Claiming the device" |
| **Critical** | Failing test first; suite green before commit | `anti-patterns.md` |
| **Critical** | Cloud builds only; CI-spend rules | "CI spend" |
| **Critical** | New labels, claim formats and queue conventions go through the existing registry | "One registry for process artifacts", below |
| **Critical** | Device-test enqueue for anything only a phone can verify | "Device-test queue" |
| **Critical** | Read the regression log before a bug fix | app `memory/project_regression_log.md` |
| **Critical** | Replace, prove, shadow, then remove: no part is swapped out before 3 clean shadow builds | "Replace, prove, shadow, then remove" |
| **Critical** | Every subagent starts from forge: the repo rules, the standards and the skill for its work | "Subagents start from forge" |
| Minor | `/simplify`, `/design-critique` | "Quality pass before commit" |
| Minor | Adversarial review on a small diff (`/code-review` covers it) | same |
| Minor | Closing-retro detail beyond the three questions | build-feature Step 7 |
| Minor | Collapsing shipped doc entries to tombstones | "Docs stay lean" |
| Minor | Formatting polish in a manual-step PR body | "Manual steps are PRs" |
| Minor | A regression-log entry for a trivial fix | app regression log |

A process not in this table is minor by default. Promoting one to critical is
an owner decision recorded here, not a session's judgement call.

### One registry for process artifacts

Before adding a label, a claim field, a queue convention or a similar
artifact, **extend the one that exists — never build a parallel one.**

- **Labels** live in `tools/labels/lib/labels.js` (name, colour,
  description), and `tools/labels/bootstrap.js` creates them. Anything that
  tells someone to create or apply a label reads it from there
  (`labelSpec(name)`); `tools/labels/__tests__/registry.test.js` fails CI on a
  `gh label create` / `--add-label` (or their REST forms) for a name the registry does not have, or <!-- porcelain-ok: hook reads -->
  in a colour it does not use. No label other than a P label wears a P
  colour, so priority reads at a glance.
- **Claims** are the 🚧 work claim. A new kind of ownership is a field on it
  (the device lock is `--device`, ADR-004), not a new claim format.
- **Queues** are labelled issues with state in labels, per "Device-test
  queue". A new queue follows that shape.
- **GitHub access from code** goes through `tools/github-rest/lib/rest.js`
  ("GitHub from code: REST only", below). A tool that needs a new call adds
  it there.

### GitHub from code: REST only — [enforced]

<!-- porcelain-ok-start: this section names the refused forms on purpose -->
`gh pr …`, `gh issue …`, `gh label …`, `gh repo view`, `gh search` and
`gh release list` go through GitHub's **GraphQL** API. A Claude Code cloud
session refuses GraphQL (`HTTP 403: GitHub GraphQL is not available`), so a
tool that runs one works on the laptop and fails in the cloud. `gh api` on a
REST path works in both. *(forge#218, 2026-11-27: `dtq enqueue` died on
`gh label list`, so alate#2148 was filed by hand; the merge scripts could not
run, so alate#2147 was merged with a raw REST call.)* `gh auth status` fails
in the cloud too: its token is a placeholder the proxy swaps on the wire, so
readiness is a real call, `gh api rate_limit` (forge#202).

- **Code** (hooks, tools, skill scripts, standards-cli): no porcelain.
  `tools/github-rest/__tests__/porcelain-guard.test.js` fails CI on a
  porcelain call anywhere in that code. A new GitHub call goes in
  `tools/github-rest/lib/rest.js`, run through the caller's own `gh` runner;
  older raw `gh api` calls (work-claim, safe-merge's ledger, checks-gate's CI
  probe) are REST already and move there when next touched.
- **Commands an agent types** use **`forge-gh`** (`tools/forge-gh/cli.js`,
  forge#223): short REST commands for the operations skills repeat, with
  `--repo R` defaulting to the checkout's origin (a bare name is
  `Tessellate-Studio/<name>`). `forge-gh pr create` and `pr edit` refuse a
  body without summary markers before sending (exit 4). `forge-gh help` lists
  every command. Not on PATH → `node "${CLAUDE_PLUGIN_ROOT}/tools/forge-gh/cli.js" …`
  (or the clone's path), as for `wip`; it needs nothing beyond Node. An
  operation it does not cover uses the raw REST form in the last column.

| Porcelain (GraphQL) | `forge-gh` | Raw REST (works everywhere) |
|---|---|---|
| `gh pr view N -R R --json …` | `forge-gh pr view N [--field state]` | `gh api repos/R/pulls/N` |
| `gh pr list` | `forge-gh pr list [--state all] [--match <text>]` | `gh api --paginate "repos/R/pulls?state=open&per_page=100"` |
| `gh pr checks N -R R` | — | `node tools/checks-gate/cli.js --repo R --pr N` (or `gh api repos/R/commits/refs/pull/N/head/check-runs`) |
| `gh pr merge N -R R --squash` | — (`forge-merge --repo R --pr N`, the gated route) | `gh api -X PUT repos/R/pulls/N/merge -f merge_method=squash` |
| `gh pr create …` | `forge-gh pr create --head B --title T --body-file F [--draft]` | `gh api repos/R/pulls -f title=… -f head=… -f base=… -f body=… -F draft=true` |
| `gh pr edit N --title/--body` | `forge-gh pr edit N [--title T] [--body-file F]` | `gh api -X PATCH repos/R/pulls/N --input <json>` |
| `gh pr close N` | `forge-gh pr close N [--comment …]` | `gh api -X PATCH repos/R/pulls/N -f state=closed` |
| `gh pr ready N` | — | `gh api -X POST repos/R/pulls/N/ccr/ready_for_review` (cloud route) |
| `gh pr edit N --add-label …` · `gh issue edit` | `forge-gh label add N device-unverified` (live name, emoji-safe) · `label remove` | `gh api -X POST repos/R/issues/N/labels -f 'labels[]=device-unverified'` |
| `gh pr comment N` · `gh issue comment N` | `forge-gh issue comment N --body …` or `--body-file F` | `gh api repos/R/issues/N/comments -f body=…` |
| `gh issue create …` | — (`wi new`, the filing rule) | `gh api repos/R/issues -f title=… -f body=… -f 'labels[]=device-test'` |
| `gh issue list -l device-test` | `forge-gh issue list --label device-test` | `gh api --paginate "repos/R/issues?labels=device-test&state=open&per_page=100" --jq '.[] \| select(.pull_request \| not)'` |
| `gh issue view N` | `forge-gh issue view N [--comments]` | `gh api repos/R/issues/N` |
| `gh issue close N --reason …` | `forge-gh issue close N [--reason not-planned] [--comment …]` | `gh api -X PATCH repos/R/issues/N -f state=closed -f state_reason=completed` |
| `gh issue reopen N` | `forge-gh issue reopen N` | `gh api -X PATCH repos/R/issues/N -f state=open` |
| `gh label list` · `create` · `edit` · `delete` | — | `gh api --paginate "repos/R/labels?per_page=100"` · `-X POST repos/R/labels` · `-X PATCH repos/R/labels/NAME` · `-X DELETE repos/R/labels/NAME` |

<!-- porcelain-ok-end -->

The text agents follow is REST too (forge#220): no skill, standard or
reference gives a porcelain command to run.
`tools/github-rest/__tests__/porcelain-docs.test.js` fails CI on one in a code
block or a code span. A line that names one on purpose says so in an HTML
comment, `<!-- porcelain-ok: <why> -->`, with one of five reasons:
`prohibition`, `refused form`, `history`, `hook reads` (what a hook matches)
or `laptop` (a form only the laptop can run).

The litmus device lock (retired 2026-09-25) is the example: a second claim
format in a second place, doing a job the existing claim did with one field.

## Branch placement — AUTOMATIC, do not ask

When a task's changes don't belong on the currently checked-out branch, cut a
new branch off the default branch automatically. Signals:

- Current branch name implies a different scope (`ci/…`, `docs/…`, `chore/…`)
  while the task is a feature/fix.
- The current branch has unrelated uncommitted edits in flight.
- The fix would mix concerns across PR boundaries.

Naming: `fix/<slug>`, `feat/<slug>`, `docs/<slug>`, `chore/<slug>`. Cut from
the default branch (fetch origin first — the local copy can lag), not the
current branch. Use `git worktree add` when the current branch has uncommitted
work to preserve. Separate code commits from doc commits; run the app's full
test suite before either commit.

## Merged branches — delete them (auto-delete is on in every repo)

**Nothing is lost when a merged branch is deleted.** A PR's commits stay
reachable at `refs/pull/<n>/head` for the life of the repo — including the
individual pre-squash commits a squash merge keeps out of the default branch:

```bash
git fetch origin refs/pull/<n>/head:refs/remotes/origin/pr-<n>
git log --oneline refs/remotes/origin/pr-<n>
```

That recovers the branch tip and its full history for investigation, and it
works even for a PR that was merged and then reverted — the reverted content
is still readable at that ref.

So deletion is the standard (owner decision 2026-09-28, matching common
industry practice): GitHub's "Automatically delete head branches"
(`delete_branch_on_merge`) is **on in every Tessellate repo**, and local
branches and worktrees go once their PR has merged. One worktree per task;
remove it (`git worktree remove`) when the PR merges, then `git fetch --prune`.

Renaming to `done/<original>` is **retired**. Old `done/` branches are
pruned with the classify-first procedure below, and it applies just as well to
any local branch: the prefix only ever recorded "merged, safe to delete".

That marker earns its keep because **under squash merge, git cannot tell you a
branch was merged.** Squashing rewrites the commits, so the branch tip is never
an ancestor of the default branch: `git branch --merged` lists nothing, and
`git branch -d` refuses with _"the branch is not fully merged"_. Verified on a
squash-only repo (`allow_merge_commit: false`) against 37 real `done/` branches.
So on these repos the prefix carries information git has no way to derive, and
`-D` is the only delete that works — the rename is what licenses it, because
you asserted "merged" at the moment you knew it was true.

**The licence is only as good as the assertion, so classify before you delete —
but classify against the MERGE RECORD, not the commit subject.** An earlier
version of this section told you to subject-match against the default branch,
on the reasoning that squash rewrites the SHA but preserves the subject. That
reasoning is wrong: GitHub's squash commit takes the **PR title**, which is
routinely reworded at merge time, so a landed branch reads as UNLANDED.

It failed immediately. On loom (2026-09-05) subject-matching flagged 2 of 12
`done/` branches as never landed — `done/claude/size-finder-ux-issues-889306`
and `done/fix/size-finder-inches-autoswitch`. Both had in fact merged, as #87
and #89, each retitled at squash time. The heuristic was not a conservative
approximation; it was noise in the one direction that decides the delete.

Ask the forge that actually merged it. Strip the `done/` prefix to recover the
branch name the PR was opened from:

```bash
# 1. CLASSIFY FIRST. Never pipe the list straight into `branch -D`.
#    `refs/heads/done/*` silently matches only un-nested names (6 of 37 in the
#    original sweep) — `*` does not cross `/`. Use `**`.
git fetch origin --quiet
for b in $(git for-each-ref --format='%(refname:short)' 'refs/heads/done/**'); do
  sha=$(git rev-parse --short "$b")
  pr=$(gh api "repos/{owner}/{repo}/pulls?state=closed&head={owner}:${b#done/}" --jq '[.[] | select(.merged_at)][0].number // empty')
  if [ -n "$pr" ]; then
    echo "MERGED as #$pr   $sha  $b"
  else
    echo "NO MERGE RECORD  $sha  $b   <- investigate before deleting"
  fi
done

# 2. Record the SHAs you are about to drop, then delete ONLY the merged ones,
#    named explicitly. `--format` is required above: the default output is
#    `<sha> commit<TAB><ref>`, so without it xargs feeds SHAs to `branch -D`.
git branch -D done/<merged-one> done/<merged-two>
```

`NO MERGE RECORD` means "GitHub has no merged PR whose head was this branch" —
which covers a branch merged locally, or one pushed under a different name, not
just genuinely unlanded work. Treat it as a prompt to look, never as proof. The
cheap follow-up is `git diff origin/HEAD...$b --stat`: an empty diff means the
content is already on the default branch whatever the PR record says, and a
non-empty one tells you exactly what you would be dropping.

One more thing that will bite during the sweep: a branch **checked out in a
worktree** cannot be deleted at all — git refuses, so finish or
`git worktree remove` that worktree first.

The lifecycle: the remote head branch goes at merge (auto-delete). The local
branch and worktree go after it, classified against the merge record, never by
guessing. Never remove a worktree held by a live `wip` claim, one with an open
PR, or one with uncommitted changes. Report those instead.

Two things stay wrong either way: **leaving a merged branch under its original
name** (indistinguishable from live work, so every later sweep has to re-verify
it), and **treating a deleted merged branch as something to restore** — fetch
the `refs/pull` ref above instead.

This supersedes two earlier swings. The first required the `done/` rename and
called deletion lossy; the premise was wrong. The second banned the rename on
that correction, which overshot — deletion being safe is not a reason the
pruning marker can't exist. What actually generated a contradiction at every
merge was pairing a mandatory rename with auto-delete, and naming the repo
setting as the deciding input removes it.

## Finished PRs go ready and merge on green — no human in the loop

**A PR may sit as a draft while the work is still moving** (the cheap CI gates
run on a draft). **When the work is finished** (tests green, quality pass done,
any owed device test enqueued), **the agent marks it ready and merges it on
green itself**, through `forge-merge` below. Nobody is asked, and the turn does
not end on "ready for your look".

**When it goes red, the agent fixes it, without asking.** Read the failing
check (`gh run view <id> --log-failed`), fix the cause on the same branch,
push, and run `forge-merge` again. A red that is not the PR's fault (a runner
or network blip) gets `gh run rerun <id> --failed`, not a code change. Behind
or conflicting with the base: merge the base in, resolve, push, run again.
Stop after **three fix rounds on the same failure** and report it with the
failing log line: that is a stuck PR, not a question.

(Owner decision 2026-12-05, reversing the 2026-09-11 "PRs open as draft;
promoting is the owner's call" rule. The reason: build-feature always reached
a step that waited on a human, so work only moved when the owner pressed
enter. The look now happens on the merged result and in the device-test
queue.)

**Held for a human, and only these** (a held PR stays a **draft**, with the
reason in the report; draft now means "held on purpose", which is why
`forge-merge` still refuses one):

- **`decision` and `manual run list` PRs**: the owner's merge IS the answer
  (see "Closing, and linking decisions" and "Manual steps are PRs" below).
- **Outward-facing or hard-to-reverse changes** the owner hasn't named (a
  public API, a destructive migration, a published page), or anything the
  owner asked to hold: [`anti-patterns.md` → "Merge on green by default"](./anti-patterns.md).
- **A repo's own hold rule**, stated in its CLAUDE.md (e.g. alate holds PRs
  touching `.github/workflows/` or `CODEOWNERS` for an adversarial read and
  the owner's ready click).

An open device test that still verifies the PR is not a hold to report:
`forge-merge` refuses it on its own and the queue drains it. Keep a held draft
current with the base (merge it in, CI green) so it is mergeable the moment
the owner says yes.

**Automated sources are unchanged.** crash-monitor, status-check,
security-sweep and roadmap-pulse still merge through `safe-merge` under
their own confidence gates.

**Merge through a route that cannot merge before CI is green.** There are
exactly two, and the `[enforced]` hook below refuses everything else:

```bash
# A merge you were asked for: forge-merge (below), from the repo's checkout.
node "${CLAUDE_PLUGIN_ROOT}/tools/merge/cli.js" --repo <owner/name> --pr <n>

# An automated merge (crash-monitor, status-check, security-sweep, roadmap-pulse).
# safe-merge does NOT wait: it reads CI once, and a check still running refuses
# (exit 10). So wait first, as its OWN step — not chained with &&, because the
# two tools' exit codes overlap (11 is "no checks ran" in one and "merged, log
# row missing" in the other). Run safe-merge only when checks-gate exited 0:
node "${CLAUDE_PLUGIN_ROOT}/tools/checks-gate/cli.js" --repo <owner/name> --pr <n>
node "${CLAUDE_PLUGIN_ROOT}/tools/safe-merge/cli.js" --repo <owner/name> --pr <n> \
  --source <skill> --what "<one line>" [--declare guard|rewrite]
# --declare is required except for security-sweep and roadmap-pulse, which skip
# the one-file and declaration checks (forge#86). Every source sends sync,
# persistence and migration paths to a human (forge#87).
```

**`forge-merge` (forge#222) is the one command for a merge you were asked
for, in every repo.** Run it from the repo's checkout:

```bash
node "${CLAUDE_PLUGIN_ROOT}/tools/merge/cli.js" --repo <owner/name> --pr <n>
```

In order, it: refuses a draft (a draft is held on purpose; mark a finished
PR ready first: `gh pr ready <n>` on the laptop, `gh api -X POST repos/<owner>/<repo>/pulls/<n>/ccr/ready_for_review` in a cloud session); waits <!-- porcelain-ok: laptop -->
for CI through checks-gate, on the exact head commit it will merge; asks the
device-test queue (the hook cannot see a merge made inside a script, so the
script asks); runs the repo's own pre-merge checks from `.forge/merge.json`
**as the base branch has it**, so a PR cannot drop its own checks
(`{"preMerge": [{"name": "...", "run": ["node", "scripts/x.mjs", "{pr}"]}]}`,
no shell, `{pr}` is the PR number and `{sha}` the head commit; any non-zero
exit refuses; the checks run from the checkout, so it must match the
base exactly, or the run stops before the CI wait);
refuses a PR GitHub calls conflicting, and waits a little while GitHub is still working that out (`UNKNOWN` if it never answers; forge#229); merges by REST pinned to that head; and reads the PR's state back. It prints
one `RESULT:` line: exit 0 `MERGED` · 10 checks red · 11 no checks ·
12 timed out · 13 `REFUSED` · 14 `CLOSED` · 1 `UNKNOWN`. `--dry-run` runs every gate and stops before
the merge call (`RESULT: WOULD MERGE — <sha>`, exit 0): the shadow run next to
the route it replaces. Per-repo merge
scripts are retired through it: shadow 3 merges, then remove. alate's
`merge-on-green.sh` was the first (3 clean pairs on forge 0.30.0, alate#2175,
2026-12-03).

**`gh pr merge --auto` is banned outright**, and this paragraph used to <!-- porcelain-ok: prohibition -->
recommend it — "arm it at PR-open, don't babysit it". That advice was wrong and
shipped unverified merges for months. GitHub's auto-merge blocks only on
REQUIRED status checks; no repo in this org has any (the private ones cannot,
on Free), so `--auto` merges immediately, before CI starts, returning the
identical success message it gives when it genuinely waited. Measured on alate,
2026-08-24: five PRs each merged 1-2 seconds after the call with CI still
queued. `hooks/merge-gate.mjs` now denies the flag, so the old advice is not
merely stale — it is unrunnable.

**Gate the merge on the check command's OWN exit status — never through a
pipe.** `gh pr checks N --watch | tail` reports tail's exit code, not the <!-- porcelain-ok: history -->
checks', so `&& gh pr merge` fires even when a check failed. Same trap:
`npm audit | tail; echo $?`. Correct shape:
`node …/checks-gate/cli.js --repo R --pr N && gh api -X PUT repos/R/pulls/N/merge -f merge_method=squash`
(the REST merge: `gh pr merge` fails in a cloud session, "GitHub from code: <!-- porcelain-ok: refused form -->
REST only"). (Precedent:
2026-07-25, forge PR #22 merged past a red Security Scan exactly this way.)

**Gate on `checks-gate`, not on `gh pr checks --watch`.** `--watch`'s exit code <!-- porcelain-ok: history -->
is non-zero for more than a failed check, so it reads as red when nothing
failed. alate, 2026-09-09/10: alate#752 ran seconds after `gh pr create`, and <!-- porcelain-ok: history -->
`--watch` failed at once on "no checks reported"; alate#791 had seven checks
green and `mobile` pending when `--watch` exited on `net/http: TLS handshake
timeout`. Both failed closed, but each stalled a ship chain and read as a real
CI failure. `tools/checks-gate/` polls each check's `bucket` instead. It waits
for checks to appear, retries a failed read, and counts only-`skipping` as
nothing having run. It confirms green on two reads, and ends on one `RESULT:`
line: exit 0 green · 10 red · 11 no checks ran (10 min) · 12 timed out (2 h). The
`--watch` form is still accepted by the hook; it is just the one that cries wolf.

**A repo with no CI exits 0 as `NO CI`, after a 60-second grace.** With no
workflow files at the PR head and no required checks on the base branch, nothing
will ever register, so the gate used to sit out its 10-minute window, exit 11,
and leave a docs repo unmergeable through any sanctioned route
(tessellate-pages#45, 2026-10-21). Any check that does register in the grace
(an app status, a workflow the PR adds) is still waited on and must pass, and a
read that fails counts as CI, so the gate never skips CI it could not see.
safe-merge still refuses zero checks, so an automated merge into a no-CI repo
stays a human call.

**[enforced] A hook refuses an ungated merge — this is no longer only prose.**
`hooks/merge-gate.mjs` runs on `PreToolUse` for `Bash` and `PowerShell` and
denies the tool call outright unless the command is one of the two sanctioned
routes: the `safe-merge` CLI, or `checks-gate` (or a `gh pr checks … --watch`) <!-- porcelain-ok: hook reads -->
gated to the merge by a single `&&` with its own exit status intact. It also refuses `--auto` and
`--admin` unconditionally, and refuses `;` / `||` sequencing, which does not
gate at all (`||` merges precisely _because_ the check failed). The other two
spellings of a merge — `gh api --method PUT …/pulls/N/merge` and a GraphQL
`mergePullRequest` mutation — are covered too, since blocking only the obvious
one moves the problem rather than solving it.

Three things worth knowing about it:

- **It constrains the agent, not you.** `PreToolUse` sees the model's tool calls
  only; your own terminal and the GitHub UI are untouched.
- **It reads command position, not raw text.** Quoted spans are blanked before
  matching, so a commit message or a doc that mentions `gh pr merge --auto` is <!-- porcelain-ok: hook reads -->
  prose, not an argument. A gate that blocked its own documentation would be
  something to route around rather than satisfy.
- **It fails closed.** A command that is merge-shaped but cannot be classified
  is denied. A false deny costs one retry through a sanctioned route; a false
  allow ships unverified code.

**[enforced] An open device test that verifies the PR blocks the merge — unless
the PR says `device-unverified`, or the test says it runs after ship or that the
change is behind a flag.** Both routes ask it: the hook, after a gated
merge has already passed the CI check, and `safe-merge` as condition 6. The
test→PR edge is the `**Verifies:** #<pr>` line every device test carries
("Device-test queue", below). If an open test names this PR:

- **Run it first** — `/forge:device-test`, close it `completed` when it passes,
  then merge; or
- **ship before a device pass on purpose, and say so on the PR:**
  `forge-gh label add <n> device-unverified --repo <owner/repo>`. Often the right call: an
  OTA-delivered change can only be tested once it ships. The label stays on the
  PR as the record that it went out unverified. It is not a way past the hook —
  if nobody has thought about it, ask the user; or
- **the test itself says it does not hold the merge** (owner, 2026-12-02:
  "test right after the train is fine"). A test enqueued with `--after-ship`
  (`**Runs:** after ship`: it can only run once the change reaches the phone)
  or `--behind-flag V2` (`**Behind flag:** V2`: no user sees the change yet)
  does not block. The gate's result names which mark cleared it. A test with
  neither mark blocks as before, so an ungated change whose test could run
  before the merge still waits for it or for the label.

Repos with no device-test queue skip the lookup entirely. A lookup that fails
or runs out of time is not "clear": the hook hands that merge to the user as a
question, and `safe-merge` routes it to a human.
*Why:* alate#670 merged and shipped as a production OTA while its own queue
entry said none of its four behaviours had been verified on any device; every
sift swipe on that screen crashed the app for four days (forge#104). "Verified
on device" was something a PR said about itself. **What this does not catch:**
a UI PR that never enqueued a test — no edge, nothing to check. The enqueue rule
still covers that half.

Why it exists at all: every rule above was written down before it was enforced,
and each was then broken by the same session that could have read it — alate's
five 1-2s merges, forge #22's pipe, and the 2026-09-08 session that merged
loom#131 and mood-layer#111 with a bare `gh pr merge --squash` an hour after <!-- porcelain-ok: history -->
documenting why not to. `safe-merge` already says it: _a gate the caller can
decline to invoke is not a gate_. That was true of `safe-merge` itself until
this hook.

## Every forge PR bumps the plugin version — [enforced], against the CURRENT base

**Bump `.claude-plugin/plugin.json` `version` in the same PR, strictly above
master's version as it is when the PR merges** — not as it was when the branch
was cut. `claude plugin update` compares version strings only, so a change
that lands without a new version is never delivered to anyone (README →
"Freshness check"). Patch for docs and fixes, minor for new behaviour.

When another PR merges first with the version you picked, yours goes red:
re-bump above the new master version and push. That is the check working.

Three places enforce it, all from one rule in `tools/plugin-version/lib/bump.js`:

- **CI `Plugin version`** (`ci.yml`, on every PR): reads master's tip through
  the API at run time and fails when the PR's version is equal, lower, missing
  or not semver.
- **The post-merge sweep** (same job, on every push to master): re-judges every
  open PR against the new tip and posts the commit status
  `Plugin version (vs latest master)` on its head. A PR whose version was just
  taken turns red without anyone pushing to it.
- **`checks-gate`**, after the checks are green, re-reads the rule against the
  base's current tip, so the seconds between a merge and the sweep posting
  cannot let a stale green through. Both sanctioned merge routes run it. Repos
  with no `.claude-plugin/plugin.json` on the base skip this; a read that keeps
  failing is red.

Local check before pushing: `git fetch origin master && node
tools/plugin-version/cli.js --base-ref origin/master`.

_Why:_ forge#183 and forge#184 were open together and both bumped 0.21.9 →
0.21.10. #183 merged first; #184's squash then carried no version change, so
its rules were unreachable until forge#186 bumped by hand (2026-11-17). The
rule had been prose, and each PR's CI was green against a master that no
longer existed.

**What this does not catch:** a merge that skips checks-gate — the
`gh pr checks --watch && gh pr merge` form the hook still accepts, or the <!-- porcelain-ok: hook reads -->
GitHub UI — in the window before the sweep posts. Use checks-gate.

## Local gates stay light — the runner is the authoritative gate

The laptop is not CI. Full test suites, full-repo typechecks and full-repo
lints belong on the self-hosted runners, where they gate the merge; local
hooks exist only to catch cheap mistakes before a push, and they must be
**proportional to the diff** (user directive 2026-08-19, after concurrent
local suites repeatedly overheated the machine and blocked pushes on
timeout-flake):

- **Docs-only diff** (every changed file is `*.md` or otherwise untestable) →
  hooks skip typecheck, lint and tests entirely. Running a test suite to
  gate a README line is the failure mode this rule exists to kill.
- **Code diff** → local hooks run at most a SCOPED typecheck (only the
  workspaces with changed files) plus cheap greps (secrets, branch guard).
  Never a full jest/vitest suite locally — that is the runner's job, and the
  merge is already gated on it.
- Timeouts inside tests must carry headroom for slow dev machines (a 5s
  budget that CI meets in 1s can sit at 4.8s locally — precedent: alate
  `colorExtractor.test.ts`, 2026-08-19); but the primary fix is not running
  the suite locally at all.
- One heavy local job at a time. Two `npm ci` runs plus a jest suite in
  parallel produced every local "failure" of 2026-08-19 — all of them
  timeout flake, none of them real.

Escape hatches stay: a hook may offer a full-suite mode behind an explicit
env var for whoever wants belt-and-braces locally. The default is light.

## Large command output — wrap it in `brief`, don't dump it raw

Any command that can produce a big, unpredictable amount of output (`git
diff`/`git log`, `npm install`, `find`, full test runs, build logs — not
just git) burns context tokens for no benefit once the output exceeds what
actually gets read. Run it through `brief` instead of calling it raw:

```
brief git diff
brief npm test
brief find . -name '*.snap'
```

`brief` (`tools/brief/`, installed as the `brief` bin) runs the command and:

- prints output as-is when it's already small — no overhead;
- on a non-zero exit, always prints the FULL output — a failure is exactly
  the moment you can't afford to lose information, so nothing is
  summarized;
- on success with large output, keeps the head and tail and collapses the
  middle to a count, and always saves the untouched original to disk,
  printing its path so it can be read back if the summary wasn't enough.

`brief --full <command>` skips summarization outright. This is a default
habit, not a mandate — reach for the plain command when you already know
the output will be short or you need to pipe it into something else.

## Orphan-branch fixes — port AUTOMATICALLY, do not ask

If a regression-log row, an issue or an audit reveals a needed fix already
exists on an unmerged orphan branch (typically `claude/<adjective>-<noun>-<hash>`
from a prior session), port it to a fresh branch off the default branch without
asking:

1. Cherry-pick or replay the diff on the new branch.
2. Run the full test suite — orphan-branch tests should pass on the default
   branch too; if not, fix forward, don't skip.
3. The port PR carries `Closes #N` for the tracking issue, and regression-log
   rows get the new merged SHA — a fix is "shipped" only when
   `git branch --contains <sha>` lists the default branch.

## Concurrent sessions — isolate the checkout

Assume multiple agents may drive one repo at the same time. Worktree-isolated
sessions, `npm ci` before the commit gate, SHA-explicit git, verify `HEAD`
before every commit/push. Full rule:
[`anti-patterns.md` → "Isolate concurrent sessions"](./anti-patterns.md).

## Work items are GitHub issues — `BACKLOG.md` is retired

Open work lives in **GitHub issues labelled `P0`–`P3`**, one issue per item,
in the repo that owns the code. Not in a `BACKLOG.md`. A single shared file
could not be claimed, labelled, linked as blocked, closed by a PR keyword or
queried, and three sessions rewrote the same paragraph of it in one day.
Decided in
[RFD 004](../memory/decisions/rfd-004-retire-backlog-md-work-items-as-github-issues.md);
this section is the operating rule.

**Rollout: complete (2026-09-19).** Every app repo migrated in its own PR.
Its `BACKLOG.md` is a one-line pointer that carries `<!-- backlog-retired -->`,
and a CI guard fails any PR that adds to it. `roadmap-pulse` reads issues only.
A new app gets no `BACKLOG.md` at all. **New work goes to an issue.** Don't add
entries to a `BACKLOG.md`. (Another app that still has one migrates with
`tools/backlog-migrate/`.)

### Where each kind of content lives

| Content | Home |
|---|---|
| A work item: what, why, done-when, what's left **now** | The **issue body**, edited in place so it stays true |
| Progress notes, findings, status changes, "tried X, didn't work" | **Issue comments**: append-only, one per event |
| A piece that has its own done state and could close on its own | A **sub-issue** (create it, then `gh api repos/R/issues/N/sub_issues -F sub_issue_id=<its .id>`, ≤100 per parent) |
| A small checklist with no separate lifecycle | `- [ ]` lines in the body |
| "Does the owner approve X?" | A **draft PR labelled `decision`** that adds or edits a doc in `memory/decisions/`. Merge = approve, close = reject |
| A decided design, and rejected alternatives worth keeping | `memory/decisions/` (ADR / pitch / RFD) |
| Bug root cause + lesson | `memory/project_regression_log.md` (unchanged) |
| Exact steps only a human can do | ONE **PR labelled `manual run list`**: body = What's left / Steps / Verify; merge = done ("Manual steps are PRs") |
| A long product brief (tens of KB, many sections) | `docs/briefs/<name>.md`, linked from its issue |
| Weekly priorities | The **roadmap Artifact** that `roadmap-pulse` refreshes each run. There is no `WEEKLY_DIGEST.md` |

A `####` sub-section stays in the body. It becomes a sub-issue only when it
passes the "could close on its own" test **and** someone decides so. A dated
narrative goes in comments from now on; the body is trimmed to the current
state by whoever changes the state.

### Labels

Labels are the only store for priority and type. There is no Priority field in
the body, because a field and a label drift apart.

| Family | Values | Rule |
|---|---|---|
| Priority | `P0` blocker / pre-launch · `P1` do next · `P2` soon · `P3` later | **Exactly one** on every open work issue. There is no `P4`: "someday" is `P3` plus a `Deferred until: <trigger>` line in the body |
| Type | `bug` · `feature` · `chore` · `refactor` (`enhancement` reads as `feature`) | At most one |
| Area | loom: `admin-ui api sdk extension supabase infra` · alate: `mobile backend scraper fit-engine infra` | **At least one on every open work issue in loom and alate** (owner ruling 2026-09-25; `wi new` refuses without `--area`). Every other repo gets no area labels. Never inferred by a tool — the filer picks it |
| Lifecycle | `decision` · `on hold` · `claimed` · `needs-input` · `owner-replied` · `needs-triage` | See the matrix below |
| Queues | `device-test` + `needs-human` `needs-build` `parked` `failed` | A separate system ("Device-test queue" below). A `device-test` issue carries the P label inherited from what it verifies (`dtq enqueue`, default `P2`) so drains and escalation can rank it; roadmap-pulse still never scores one |
| Provenance | `migrated-from-backlog`, `crash-monitor`, `security-sweep`, `auto-generated`, `ci-failure`, `ops-alert` | Set by the filing tool |

`tools/labels/bootstrap.js --repo <r> [--dry-run]` creates the canonical set
in a repo, idempotently. Issue forms silently drop a label the repo doesn't
have, so run it before relying on a form. The old `critical` / `high` /
`medium` / `low` labels map to `P0` / `P1` / `P2` / `P3` and are deleted after
relabelling.

**Colours live in `tools/labels/lib/labels.js` only** — never hand-pick one in
`gh label create` or its REST form; run bootstrap instead, which also re-colours drifted labels. <!-- porcelain-ok: prohibition -->
The palette (owner ruling 2026-09-25) is earthy, muted and bright mixed, one
colour per label, and a family shares a hue: `P0`–`P3` run brick → sand, the
device-test queue is browns, and every `needs-*` label is a muted grey-purple
or dusky blue.

**What every open work issue carries:** exactly one `P0`–`P3`; an area label in
loom and alate; and `claimed` for as long as a session is working it — `wip
claim` adds it, `wip release` removes it, so a session that files an issue and
starts on it claims it straight away rather than leaving it looking free.

**How the lifecycle labels interact:**

| Label | Goes on | Means | roadmap-pulse | Expiry |
|---|---|---|---|---|
| `decision` | **PRs only** (draft) | A plan awaiting the owner's yes/no | Not scored. Listed under "awaiting your yes/no", oldest first | Surfaced after 14 days open |
| `needs-input` | Issues (and non-decision PRs) | Blocked on a human answer that is *not* a doc approval, or on an open decision PR (`Blocked on decision #N` in the body) | Scored, listed under "needs you", never auto-built | Surfaced after 14 days |
| `owner-replied` | Issues, PRs | The owner answered in a comment (the answer to `needs-input`). See "Owner answers" below | Listed first under "needs you" as **answered, act on it**; never scored stale; may be auto-built if it otherwise qualifies | Removed by the session that acts on the answer |
| `on hold` | Issues, PRs | "Not now" was decided. The applying comment states a review-by date (see "On hold" below) | Scored, ranked after every non-held item, never auto-built | Past the date → reminder comment, never closed |
| `claimed` | Issues, PRs | A live session owns it (`wip`) | Scored normally; skipped by auto-build unless the claim is the pulse's own | `wip sweep` |
| `device-test` | Issues | A queued on-device test | Excluded (different queue) | device-test skill |
| `needs-triage` | Issues | Filed without a P label | Scored provisionally; a P is proposed | Listed every week until it has exactly one P |

- **Owner answers (owner, 2026-11-17).** The owner and every agent post as
  one GitHub account, so a comment alone cannot say who wrote it. The
  handshake is two labels: an agent blocked on the owner adds `needs-input`
  and asks one question; the owner answers in a comment and swaps
  `needs-input` for `owner-replied` (or adds it to any item they commented on).
  Any session or scheduled task that meets an open `owner-replied` item reads
  the newest owner comment and acts on it **before** its other work, then
  removes `owner-replied` in the same step as its reply. `needs-build` is never
  an owner answer: it means only "no installable build can reach this test".
  A drain skips the TEST STEPS of a `needs-build` item, never its comments:
  an `owner-replied` on one is read and acted on first (it hid alate #650 and
  #925 for a month, and #1589-#1638 for four weeks). See "needs-build is a
  queue with an owner" below.
- **Never put `needs-input` on a `decision` PR.** Closing a decision PR is a
  valid answer (reject). `pr-close-label-guard.yml` skips `decision`-labelled
  PRs so that answer isn't turned into a follow-up issue.
- **P-label exclusivity and the area label are enforced twice:** by the filing
  helper at write time, and by roadmap-pulse's weekly lint (0 or >1 P labels,
  or no area label in loom/alate, is reported).
- **A label that no longer applies comes off when the state changes**, not at
  the next sweep. A superseded device test still wearing `device-test` +
  `needs-human` (alate#1035, cleaned by hand 2026-09-25) reads as a pending
  test to anything that filters by label.

### Filing an issue

Skills and sessions file through **`wi new`** (`tools/work-item/cli.js`), which
renders the shared body sections, requires exactly one `--priority P0..P3`,
and lists every open issue before it creates (the REST issues list, every
page; never the search API, which lags by minutes and has filed duplicates
elsewhere).
`wi new --dry-run` prints the body without creating anything. `wi` not on
PATH → `node "${CLAUDE_PLUGIN_ROOT}/tools/work-item/cli.js" new …`. If this
forge predates the tool, do the same by hand: list the open issues
(`gh api -X GET --paginate repos/<repo>/issues -f state=open -f per_page=100 --jq '.[] | select(.pull_request | not) | "#\(.number) \(.title)"'`),
check for a duplicate, then `gh api repos/<repo>/issues -f title=… -f body=… -f 'labels[]=<P>' -f 'labels[]=<type>'`
with every label in the create call (one write, one notification).

**What every new issue carries — one rule, every route — [enforced].**
Exactly one priority label `P0`–`P3`, and in a repo that has area labels
(alate, loom: `AREA` in `tools/labels/lib/labels.js`) one area label. The rule
lives once, in `tools/labels/lib/filing.js`, and every filing route asks it:

- **`wi new`** refuses without `--priority`, or without `--area` where areas exist.
- **`dtq enqueue`** copies the area from the PR it verifies and the issues
  that PR closes, as it copies the priority; `--area` overrides. A new test
  that still has no area in alate or loom is refused with the fix named.
- **A raw `gh issue create`** (or a REST POST to `repos/<o>/<r>/issues`) in a <!-- porcelain-ok: refused form -->
  Tessellate-Studio repo is refused by the `PreToolUse` hook
  `hooks/issue-filing.mjs` when its labels fall short, with the `wi new`
  command to run instead. One that carries the labels passes; a payload read
  from a file is not checked. Off: `FORGE_ISSUE_FILING_DISABLE=1`.

_Why:_ in alate (2026-11-16) 54 of 87 open issues had no area label and 35 no
P label, 24 of the no-area ones device tests: `wi new` checked, the other two
routes did not (forge#188, forge#189).

**A missing label breaks the create.** `gh issue create` refuses a label the <!-- porcelain-ok: refused form -->
repo does not have, and the REST create mints a stray label with that name
instead, so neither is safe in a repo with no `P1` label; not every repo has the
set yet (litmus had none on 2026-09-19). Before filing into a repo for the
first time, check `gh api --paginate "repos/<repo>/labels?per_page=100" --jq '.[].name'`. Missing → run
`tools/labels/bootstrap.js --repo <repo>` (idempotent). If that isn't possible,
file with the labels that do exist plus `needs-triage`, and say which P it
should carry in the body. Never drop the issue because a label is missing:
the weekly lint lists anything without a P.

The body uses the headings the issue forms and roadmap-pulse share. Every
section is optional to the parser, but a good item has them:

```markdown
### What
The work, written so a session can start it cold.

### Why / evidence
User impact and where it came from: regression row, Sentry id, user quote, decision doc.

### Done when
Acceptance criteria, ideally a runnable **Verify:** block. roadmap-pulse executes it.

### Context & history
Rejected options, links, memory/decisions docs, briefs. Progress goes in comments.

### Effort (person-days)
unknown | 0.5 | 1 | 2 | 3 | 5 | 10 | 20

### Reach
unknown | 1 — just me / internal | 10 — early testers | 100 — all current users | 1000 — future users at scale
```

A human filing on the web uses the repo's issue form (canonical copies live in
forge `templates/issue-forms/`). The form applies `needs-triage`; set the P
label in the sidebar in the same step.

### Closing, and linking decisions

- **A PR that ships an issue says `Closes #N`** in its body. The merge is the
  status update; the issue keeps its whole body and comments. See "Status
  update on completion" below.
- **A PR that only lays plumbing for an issue says `Refs #N`.** So does a
  **decision PR**: approving a plan is not shipping it.
- **Link a decision to its issue in both directions.** The decision doc gets a
  `**Tracking:** <repo>#N` line; the issue body links the doc.
- **"Strike-through, don't delete" becomes "close with a reason, never
  delete".** `forge-gh issue close N --repo R --comment "<why>"` (or `--reason not-planned`).
  Deleting an issue is irreversible and is never an agent action.

### Blocked work has a GitHub dependency, so the trail is one click

Owner, 2026-11-21: alate#1590 could not finish its step 5 until footwear sizing
(alate#1560) existed, and the only record was a sentence in a comment. A
sentence cannot be listed, filtered or followed.

- **When an issue cannot proceed until another issue is done, record GitHub's
  "blocked by" relationship**, not only prose. The blocker's `id` is not its
  number:
  `ID=$(gh api repos/<owner>/<repo>/issues/<blocker> --jq .id)` then
  `gh api -X POST repos/<owner>/<repo>/issues/<blocked>/dependencies/blocked_by -F issue_id=$ID`.
  List it with `gh api repos/<owner>/<repo>/issues/<blocked>/dependencies/blocked_by --jq '.[]|"#\(.number) \(.title)"'`.
  GitHub then shows "blocked" on the issue and the blocker lists what waits on
  it. Verified in alate on 2026-11-21 (same repo); a cross-repo blocker is
  unverified, so say so in the comment and link it in prose too.
- **The prose still says why.** The `Blocker:` line (or the comment) names the
  reason and what unblocks it; the dependency is the machine-readable trail
  next to it, never a replacement for it.
- **Who adds it:** whoever writes the blocked verdict. A device-test drain that
  marks a step blocked by another issue, a `needs-build` item whose `Blocker:`
  is a gate work item (see "needs-build is an AGENT work item"), a failed test
  waiting on its fix issue: each adds the dependency in the same turn.
- **Never invent a blocker to park work.** The blocker must be a real, open
  issue. Work blocked on a person is `needs-human` with the question, not a
  dependency.

## Work claims — say who is on an issue/PR, before you start

Every session commits under the same GitHub account, so the byline names
nobody, and the branch, worktree and planning doc all live somewhere no other
session can see. **Claim the item the moment you pick it up** — a comment on
the issue/PR itself, plus the `claimed` label so it shows in GitHub's own issue
list and the board can list it in one request per repo.

```bash
wip                                  # the board — who is on what
wip claim alate#562 --doc memory/decisions/rfd-003-queue-lock.md
wip touch alate#562                  # heartbeat, at each commit/push/phase
wip release alate#562                # done, stalled, or handed back
wip sweep                            # drop labels whose claim has died
wip scan                             # moved recently, but nobody claimed it
```

**`wip` not on PATH → run the plugin's own copy with the same arguments:**
`node "${CLAUDE_PLUGIN_ROOT}/tools/work-claim/cli.js" claim …`. No
`CLAUDE_PLUGIN_ROOT` (a cloud session where forge is a hand-attached clone, for
example `/home/user/forge`) → use the clone's path. The CLI installs its own two
runtime deps (`commander`, `chalk`) on its first run, so no manual `npm ci` is
needed (`tools/work-claim/lib/ensure-deps.js`, forge#199). On 2026-11-17 a
cloud session hit `MODULE_NOT_FOUND` here and worked ~20 minutes with no claim,
because no SessionStart hook ran to warn it. The global shim is also not
reliable: on 2026-09-13 an `npm link` made before the `wip` bin existed left
`dtq` installed and `wip` missing, every `wip claim` failed with "command not
found", and alate went its entire history without one claim. The SessionStart
hook says so when `wip` cannot be found. **A
claim, touch or release that fails is reported to the user — never skipped
silently.**

That posts:

```markdown
### 🚧 Work claim

- **Claimed by:** <branch (session-id tail)>
- **Session:** `claude --resume <session id>` on <host>
  <or: session not identified — reconstructed from the live worktree>
- **Worktree:** `<absolute path>` (branch `<branch>`)
  <or: — no local worktree (branch `<branch>`), for a branch only on origin>
- **Started at:** <ISO 8601 UTC>
- **Last touch:** <ISO 8601 UTC — rewritten at each checkpoint>
- **Related:** <the issue a PR implements, the PRs carrying an issue, or —>
- **Docs:** <RFD / ADR / pitch / brief this is built against, or —>
- **Waiting on:** — <or: human — what you handed them>
- **Claim:** HELD
```

Four fields carry the whole value, because they are the ones another agent
cannot derive: **session** (resume it, don't restart it), **worktree** (where
the in-flight code is), **docs** (what it is built against), **related** (the
issue a PR implements, or the PRs carrying an issue). Without them a claim is
just a "someone is on it" sticker.

**Who claims:** anyone about to spend more than a couple of minutes on an item
someone else could also pick up — every skill that opens work, and hand-driven
sessions alike.

### The rules

- **Read before you take.** `wip` prints the board, and the SessionStart hook
  puts live claims in front of every new session. Held and still alive → don't
  start; resume that session or say what you need. Free, released, or silent
  past the window → take it, and say so (`wip claim <item> --force`).
- **Idle is not abandoned — a claim survives seven days of silence,** and
  activity on the item counts as a touch, so nothing depends on remembering
  `wip touch`. The board says _quiet_ past 8 hours; nothing acts on it.
- **Parked on a human never expires.** `wip touch <item> --waiting-on "human —
<what>"` before handing over; clear it when you resume.
- **Release when you stop** — done, failed, stalled, or handed back unfinished.
  Merging the PR is not a release: the merge closes the work, the release
  closes the claim.
- **The label is swept, not trusted.** `wip sweep` drops it wherever nothing
  live holds the item — a **closed item with a claim still HELD**, or an **open
  item whose every claim has gone silent** past the window. It never sweeps an
  open item that is merely quiet, never touches a live claim, never edits a
  comment body, and never calls a repo it could not read clean. `status-check`
  sweeps at session wrap-up.
- **`wip scan` is the other half.** The board can only show what it was told,
  so unclaimed work looks like no work. `scan` lists items that moved recently
  with no claim — it reports, never auto-claims.
- **It is advisory** for work items. A claim that also names a phone
  (`--device`) is the device lock, and that one is enforced — see "Claiming
  the device" below. There is no separate 🔒
  claim any more.

Format, lifecycle and the reasoning behind every threshold live with the code —
`tools/work-claim/lib/claim.js` (`STALE_MINUTES`, `CLAIM_LABEL`) and
`tools/work-claim/cli.js` (`sweep`). **Change the behaviour, change this
section**: three PRs in this series changed what the tool does and left this
text describing the old behaviour, which is how the sweep rule here came to
describe a bug that had already been fixed.

## On hold — a label with an expiry, not a parking lot

`on hold` marks a PR or issue that is deliberately not being actioned right
now — a major dependency bump needing real review, a change parked while a
project is on hold, anything where "not now" is a decision rather than
neglect. It is **not** a substitute for closing something, and it is not
indefinite: every `on hold` label carries a **14-day review-by date**, stated
in the comment that applies it, matching the `wip` staleness window so the two
conventions read the same way.

```bash
forge-gh label add <n> "on hold" --repo <owner/repo>
forge-gh issue comment <n> --repo <owner/repo> --body "**On hold** — <why>. Review by **<date, +14 days>**."
```

If the repo lacks the label, create it from the registry — same colour and
description everywhere: `node tools/labels/bootstrap.js --repo <repo>`.

**The rules:**

- **State the review-by date in the comment, every time.** A label with no
  date attached is indistinguishable from an abandoned PR six months later —
  the date is what lets a future sweep (or a human) tell the two apart without
  re-deriving context.
- **Past the date, escalate — don't auto-close.** An automation that finds an
  expired `on hold` item posts a reminder (and push-notifies if it is a
  security finding) rather than closing or merging it; closing silently loses
  the reasoning, and force-merging a deliberately-paused major is worse than
  leaving it open. A human decides the outcome; the automation's job is to
  make sure the expiry is seen, not to act past it.
- **Not a rename of `wip`'s stale-claim window.** A `wip` claim going quiet
  means the *session* went away; `on hold` means a human or a routine decided
  *the work itself* should wait. The two can overlap (a claimed item can also
  be on hold) but answer different questions — don't conflate them in tooling
  or in conversation.
- **`on hold` is for genuine necessities, not a default parking spot.** Before
  labeling something on hold, ask whether it needs to exist at all — if there
  is no real reason it must eventually merge (nothing it fixes, nothing it
  unblocks), closing it beats holding it. A backlog of `on hold` items that
  will never actually be actioned is the same clutter the label was meant to
  prevent, one indirection later. Real precedent (2026-09-17): the first
  version of this rule put every major Dependabot bump `on hold`; a same-day
  review found 11 of 14 had no open security alert behind them at all — pure
  version-update noise with nothing forcing a decision — and all 11 were
  closed instead. `on hold` earns its keep only on the item where a human
  genuinely has a call to make later.
- **security-sweep is the first automated consumer** — see
  `skills/security-sweep/SKILL.md` → "Dependabot PR triage (daily)", which
  closes non-necessary Dependabot PRs by default and reserves `on hold` for
  the one case that still needs a human: a major bump addressing a real open
  advisory. Any other skill adopting the label follows the same contract:
  close what isn't a necessity, state a date on what's genuinely held,
  escalate on expiry, never silently close something already on hold.

## Shared planning docs — check who else is in the file

Worktree isolation does not prevent two branches editing the same doc or the same
lane. Before touching a regression log, RELEASE doc or runbook — or starting a
fix in a busy area — list the open PRs already in that file, and fix any claim your
own change makes stale rather than handing it to another session. Commit
boundaries follow the logical change as usual: a doc edit that is part of the
change goes in its commit; a separate concern (a regression-log row, a runbook
status) gets its own commit, same PR is fine. A tiny fix (about one line)
found during other work is a separate commit on the PR you are already on,
never its own PR; cite its commit ID as the record. A broken `master` that
blocks your PR is fixed the same way (owner, 2026-11-23). Work items don't collide in
content any more, because each is its own issue: claim it (`wip claim`)
instead of checking a file. Full rule:
[`anti-patterns.md` → "Concurrent branches collide in content"](./anti-patterns.md).

## Plans and research lead into build-feature

Owner, 2026-12-06: **once planning and research are done for a feature or
fix, the session continues in `/forge:build-feature`.** Planning
(`/forge:plan`, or an accepted plan-mode plan) and research (the plan skill's
research phase, `deep-research`, or a researcher agent) produce the input;
build-feature is where that input turns into acceptance criteria, TDD,
verification and the status update. A session that builds straight from the
chat after a plan skips all of that, and one that stops at the doc leaves the
next session to rediscover what was decided.

- **Hand off, don't restart.** Invoke `forge:build-feature` with the ask plus a
  pointer to what was produced: the decision doc path
  (`memory/decisions/<type>-NNN-<slug>.md`), the accepted plan, or the research
  findings with their sources. Its planning gate (Step 0, item 8) takes that as
  the planning input and does not re-plan or re-research.
- **Same session where it fits.** The session that planned has the context;
  hand off in place. When the build is its own task (another repo, or the user
  wants it apart), start a new session whose brief names the decision doc.
- **When not to hand off:** the user said to stop at the plan or the research,
  or nothing is to be built (a decision to do nothing, a library comparison
  for later). Say which in one line, so the stop is a choice, not a drop.

**Enforced** by `hooks/build-handoff.mjs` (logic in
`hooks/lib/build-handoff.js`): on an accepted plan (`ExitPlanMode`), on
loading a plan or research skill, and on a typed `/plan` or `/research`
command, it adds the handoff to the session's context. The skill texts say it
too (plan Step 5); the hook covers research skills forge does not own and
plan mode. **Not yet confirmed on a live run:** that `PostToolUse` fires for
`ExitPlanMode` in every client. Off switch: `FORGE_BUILD_HANDOFF_DISABLE=1`.

## Subagents start from forge — the brief says what, forge says how

Owner, 2026-11-24: **any subagent spun up reads forge and follows the skills
and processes the work calls for.** A subagent knows only its brief, and the
parent writes the brief: when it leaves the process out, the subagent works
from the task alone and skips what the parent would have done (a draft PR, a
claim, the regression log, a root-cause fix).

**Enforced** by the `SubagentStart` hook `hooks/subagent-briefing.mjs`, which
adds `hooks/lib/subagent-briefing.js` to every subagent's context, whatever its
type and whoever started it. That file is the briefing's one source: it sends
the subagent to the repo's `CLAUDE.md`, the skill for its work and the
sections of these standards its task touches (by heading, so it does not
restate rules that would then drift), defers to a forge agent charter when the
prompt is one, and asks for any brief/standard conflict to be reported. A test
checks that every file and heading it names exists.

**The parent still writes a full brief.** The hook carries the process; the
brief carries the task, the files, what is already ruled out and what done
looks like. Neither stands in for the other.

**Not yet confirmed:** whether `SubagentStart` fires for agents started by
the `Workflow` tool (Claude Code's docs name the Agent tool). The workflow
scripts' own agent charters (`references/agents/`) carry their process until
that is checked on a live run.

Off switch: `FORGE_SUBAGENT_BRIEFING_DISABLE=1`.

### Review-side agents are read-only by instruction, not by sandbox

Owner, 2026-12-07 ([ADR-004](../memory/decisions/adr-004-agent-tool-separation-enforcement.md)):
the researcher, reviewer, skeptic and verifier agents in
`references/workflows/*.js` are **told** not to edit. Nothing stops them: a
Workflow `agent()` call takes no tool list and no agent type, so every agent
gets the session's tools. Write it that way. A prompt or doc says "do not
edit" or "use only Read, Glob and Grep", never "cannot edit" or "Tools: …" as
if it were a limit the runtime holds.

What catches a breach: the implementer works in its own worktree
(`isolation: 'worktree'`), the review gate fails closed, and the final diff is
reviewed before merge. **Reopen ADR-004** when `agent()` gains an agent-type
option: forge can already ship `agents/` definitions with a `tools:` list,
since plugins load them as `forge:<name>`.

## Root-cause fixes, not band-aids

Owner decision 2026-11-16; binds every session, agent and scheduled task.
Fix the mechanism that let the bug happen, not only the case that showed it.
Before proposing or building a fix, answer: **why could this happen at all,
and has this shape of bug happened before?** If it has, the fix removes the
shape (one shared source, a rule the code enforces, a test that compares whole
outputs), not one more instance. The pre-flight below is how you find out
whether it has happened before.

When a contained fix is the right first step (to stop harm now), label it as
**contained, not the root fix** in the report and the PR body, and name the
root fix alongside it, with what it would take. Never present a contained fix
as the solution, and never offer a band-aid as the recommendation without
saying so.

This sets the *kind* of fix, not its size: a rare defect still gets the
smallest fix that removes its cause ([`anti-patterns.md`](./anti-patterns.md)
→ "Size the fix to how often it really happens"), and a cause must be proven
before it is named ([`anti-patterns.md`](./anti-patterns.md) → "A cause is a
controlled comparison"). A rule the owner states covers every state: see
"Every reported rule covers every state" below.

## Replace, prove, shadow, then remove — never swap a working part in one step

Owner decision 2026-11-21; binds every repo, session, agent and scheduled task.
In the owner's words: "I don't want you to break something in the heat of the
moment." When a tool, service, dependency, SDK, config or setup is being
**replaced** by another, or an existing one is **changed** in what it covers
(a new crash handler, a moved cron, a swapped auth provider, a new monitor in
place of an old one), the old one stays until the new one has earned the job.

0. **Is the change worth making at all? Ask before proposing it.** Name the
   concrete cost or pain the change removes: money the old part costs, a
   failure it causes, a build it blocks, a real limit it has. Tidiness, "one
   fewer tool" or "X already does that" is not a reason on its own. If the old
   part works and costs nothing, **do not propose the switch**: the prove and
   shadow cycle below is real work (a release, live tests, three builds), and
   spending it on a change nobody needs is a fool's errand. Check the
   replacement's actual coverage before suggesting it, too: the gap usually
   shows up here, not in step 1. Only a change that passes this gate enters
   steps 1 to 3, and the proposal states the reason it passed.
1. **Prove the replacement live, first.** Fire the thing it claims to cover,
   in real time, on a real build of the app (a release-shaped build, not a dev
   server or a unit test), and record the evidence in the issue or PR: the
   event id, a screenshot, the log line, the run URL. Example: before dropping
   Crashlytics because Sentry "should" catch native crashes, force a native
   crash on an installed build and show it arriving in Sentry with a readable,
   symbolicated stack. **"The config says it should work" is not proof**, and
   nor is a docs page, a green CI run or a test that mocks the service
   ([`anti-patterns.md`](./anti-patterns.md) → "A monitor must be proven to go
   RED, not merely green today").
2. **Shadow, don't delete.** Once proven, the old one is shelved, not removed:
   both run side by side. Count **consecutive builds** in which the tests are
   actually fired again (step 1's trigger, on that build) and the replacement
   catches everything the old one did, with no gap and no new issue. A build in
   which nobody fired the test does not count, either way.
3. **Remove after 3 clean builds.** Only after **3 consecutive clean builds**
   does the old one come out of the setup, in its own PR that links the three
   pieces of evidence. **Any failure resets the count to zero**: a missed
   event, an unreadable stack, a lost alert, a broken build.

Track the count in the issue that owns the change (one comment per build:
build id, what was fired, what each side showed). A removal PR with fewer than
three linked clean builds is not ready, whoever opens it.

**Scope.** A like-for-like version bump of the same dependency is not a
replacement (Dependabot and `security-sweep` cover those). Anything that moves
coverage from one thing to another is, including deleting something because
"X already does that". When in doubt, it is one.

**Urgent removals.** If the old part is itself the harm (a live security
hole, a crash it causes, a cost the owner wants stopped today), turning it
off is a **contained fix, not the root fix** (see "Root-cause fixes, not
band-aids" above): say so, and run steps 1 to 3 on the replacement afterwards
before the removal is called done.

_Why:_ alate reports crashes to both Sentry and Firebase Crashlytics, and a
session proposed dropping Crashlytics because Sentry's config
(`enableNativeCrashHandling: true`, symbols uploaded by CI) suggested it
already covered native crashes (2026-11-21). The owner refused any removal
until the replacement is tested live and shadowed, and made that the rule for
every repo. Checking then showed the switch was never worth it: Crashlytics is
free, works, and was the only tool decoding Android Java crashes (the R8
mapping file went to Crashlytics only; Sentry got JavaScript source maps). The
owner: "why are we forcing change here?" That added step 0.

## Bug-fix pre-flight — read the regression log FIRST

Before writing any code for a reported bug, read the app's
`memory/project_regression_log.md` end to end (it's a 30-second read; a build
is minutes):

1. Symptom matches a logged entry → link it, check whether the prior fix
   regressed (run its test), patch from that starting point — don't re-discover.
2. No match → TDD loop below; once the fix lands, add a new entry
   (symptom → root cause → fix → test → lesson). One-liners get logged too.
   Key the new row by the date plus three random characters (`2026-12-01-k7q`;
   alate: `node scripts/log-key.mjs`) — never "the next free letter" and never a
   sequential number. Both are counters that each branch fills in from its own
   base, so parallel sessions pick the same one, and a union-merged log keeps both
   rows silently (alate, 2026-11: five duplicate keys on master; alate ADR 021).
   Existing letter and integer keys keep their key, so "row 34" and "2026-07-26a"
   references stay valid. Check who else is in the file first (see "Shared
   planning docs" above).
3. 3+ entries on one theme → promote to an anti-pattern (app's
   `memory/project_anti_patterns.md`, or here if app-agnostic).
4. **Search the tracker for the same complaint, too — closed issues
   included** (`gh api -X GET search/issues -f q='repo:<repo> is:issue <symptom words>' --jq '.items[] | "#\(.number) \(.state) \(.title)"'`).
   A complaint that comes back after a "fixed" issue closed means the earlier
   fix covered part of it. Before you write code, say what that fix missed and
   why, and make your fix cover the gap.

### Every reported rule covers every state — the coverage matrix

When the owner states a behaviour as a rule ("any time a user…", "every
settings door…", "never show X"), it applies to **every entry point in every
state**, not just the one in the screenshot. A fix that covers the reported
state and leaves the rest is a half-fix. It reads as done, the same complaint
comes back, and the owner has to repeat themselves.

*Precedent (alate, 2026-09-22 → 09-28):* "the settings icon should open
Measurements" was fixed three times: #1007, #1026, #1119. Each fix covered
the state it was reported in, with a profile, and left the no-profile case on
the questionnaire. The fourth report was angry, rightly.

Before writing acceptance criteria for such a rule:

1. **List the entry points.** Grep for every call site that reaches the
   behaviour: every `navigate('<Screen>')`, every render condition for the
   element, and every handler. Don't rely on the screens you remember.
2. **List the states that change the outcome**, e.g. no profile / profile /
   numbers on file, signed in / out, dark / light canvas, first launch /
   returning.
3. **Write one acceptance criterion per cell** (entry point × state), each
   with its own test. A cell you decide should behave differently is written
   down with the reason, not left out silently.
4. **Where the code allows it, put the rule in one place** (one helper that
   every door calls, one condition every render reads) and add a source-scan
   test that fails the build on a new bypass. Then the next door added can't
   drift from the rule either.

Put the matrix in the PR description. That lets the reviewer check coverage,
not just correctness.

## One change, both platforms — never an "Android fix" and an "iPhone fix"

Owner decision 2026-12-09; binds every mobile app, session, agent and
scheduled task. A change split into an Android part and an iOS part doubles
the issues, PRs, device tests and train slots, and a solo founder carries all
of them. So every change is **platform-agnostic**: one issue, one branch, one
PR, one device test, and it ships to Android and iOS together.

- **Never split by platform.** Do not file, title, branch, enqueue or report a
  change as "(Android)" or "(iOS)". A bug seen on one phone is fixed for both:
  first check whether the cause is shared (it usually is: alate 2026-12-07-ngx
  was reported as iOS-fixed, Android-broken, and had one cause).
- **A `Platform.OS` branch needs a reason from this list.** (1) An OS API that
  behaves differently: push channels, keyboard events, Apple sign-in, the iOS
  edge swipe, screen-reader announce, a native prop that the platforms map
  differently. (2) A material the platform cannot render: Android cannot
  render blur behind a translucent card, so glass is an opaque token there
  (alate `homeMerged.solid`). A see-through gradient with no blur behind it
  is not blur: it is drawn on both (alate#2456, owner 2026-12-10).
  (3) A colour the owner chose per platform because the screens show the
  same value differently: alate's photo ground (`photoGroundFor`, owner
  2026-10-06, kept 2026-12-10). These are the **only** visual exceptions.
- **A speed limit is not an exception.** A part that is too slow on one
  platform gets a faster version that both platforms use, not a cut on one
  of them (owner, 2026-12-10).
- **Any other split is the owner's decision**, asked before the build, never
  invented during it. The PR body names the reason for every new
  `Platform.OS` branch.
- **One device test covers both platforms.** Its steps say which platform
  each one needs only when the step itself is platform-only (an OS API from
  the list above). A test that cannot run on one platform this sitting
  reports that platform as not run; it is not split into two tests.
- **A one-platform fix is not done.** "Fixed on iOS" with Android untouched,
  or the reverse, is a half-fix (see "Every reported rule covers every
  state", above).

## TDD — write tests first

For any new feature or bug fix:

1. Write the test describing expected behaviour; 2. run it, confirm it fails
   for the right reason; 3. write the code; 4. full suite green before commit.
   New screen → render smoke test. New store action → unit test. New API function
   → error-path test. Bug fix → regression test that reproduces the bug first.
   (Data-pipeline and legal/trust-sensitive flows: TDD is mandatory — see
   [`anti-patterns.md` → "TDD-first for data-flow changes"](./anti-patterns.md).)

## Quality pass before commit — ALL non-trivial diffs, UI or not

After the suite is green and (for UI) the change is verified on-device, run a
quality pass on the diff before committing. This applies to **every non-trivial
diff — backend, data-flow, tooling, not just UI**; skip with a one-line note
for a true one-liner:

1. `/code-review` — correctness bugs + reuse/simplification/efficiency findings
   in the current diff. Triage and fix what's real. A diff over ~50 lines from a
   single-agent build gets the `adversarial-review` workflow instead
   (build-feature Step 5.5), **run without asking**: invoking build-feature is
   the owner's standing opt-in to multi-agent orchestration (owner, 2026-11-21).
   Never wait for approval or substitute `/code-review` for want of it.
2. `/simplify` — applies reuse/efficiency/altitude cleanups (quality only, no
   bug hunt). It edits the working tree — re-run typecheck + tests after.
3. Commit cleanups separately (`chore: simplify <scope>`) — don't mix them into
   the feature/fix commit.

## Status update on completion — close the loop on source docs

**Came from an issue? `Closes #N` in the PR body *is* the status update.** The
merge closes the issue, and the issue keeps its body, comments and the link to
the PR that closed it. A PR that only lays plumbing for the issue (a helper, a
migration the feature will use) says `Refs #N` instead, so the issue stays
open until the user-facing change lands.

If the change also originated from — or changes the truth of — a
regression-log row, a RELEASE checklist line, a runbook TODO or an open
`manual run list` PR, **update that
entry in the same PR** that ships the change: status (DONE + date), the PR
number, and the merged SHA once it lands. A tracked item whose fix shipped but
whose entry still says "open" is how work gets re-done and users re-ask.
(Verification bar: the SHA in the entry must be reachable from the default
branch — see "Speak from authority" in
[`authoritative-claims.md`](./authoritative-claims.md).)

**Use the keyword, not a follow-up edit.** GitHub only auto-closes an
issue on merge when the PR body (or a commit message) contains a closing
keyword — `Fixes #<n>` / `Closes #<n>` / `Resolves #<n>` — immediately
followed by the issue number. A plain reference like `[#<n>](url)` does
nothing; the issue merges still open. (alate #596/#599, 2026-08-25: PR #599's
body linked `[#596]` without the keyword, so the fix shipped but #596 stayed
open until the user closed it by hand hours later.) Use the exact issue
number, one keyword per issue, in the PR body — that's checked at merge time
and survives squash merges, unlike a commit message buried mid-branch.

## Summary markers — one legend for every report

Owner decision 2026-11-07. Chat renders markdown, so colour is carried by
emoji. Every final report, summary and status update — interactive session,
subagent, or scheduled task — starts each highlighted point with exactly one
marker from this fixed set:

| Marker | Meaning |
|---|---|
| 👀 | Needs a human: the owner's action, review or decision |
| ⚠️ | Warning: goes against a recommendation or suggestion |
| ✅ | Done: closed, merged, dismissed, passing |
| 💡 | Idea or suggestion |
| ℹ️ | Information or context |
| 🟣 | Decision made or recorded (a standing decision) |
| 🟡 | Watch: left open on purpose, waiting, no action yet |
| 💤 | Nothing to do, skipped, none |
| 🚨 | Urgent or failed: real exposure, failures, no-patch cases. Rare |
| 🐛 | Bug: the work is a bug fix, or a line names a bug (found, fixed, still open) |

- **One marker per line, most urgent first** (🚨 → 👀 → ⚠️ → 🟡 → the rest).
- **Say it is a bug, up front** (owner, 2026-11-16). When the task is a bug
  fix, the first line of every report and status update starts with 🐛 and
  says, in plain words, what was broken for the person using the product. A
  bug fix must never read like a feature or a chore. *Precedent: a chat about
  the alate#1898 fix (PR #1903) gave no sign it was a bug.*
- **Enforced on PR bodies** (forge#211). `hooks/report-markers.mjs` refuses
  a `gh pr create` / `gh pr edit`, or a REST create or edit of `repos/…/pulls` (forge#220), whose body has no marker or has a top-level <!-- porcelain-ok: hook reads -->
  point without one. It is a plugin hook, so it fires in every session, chip
  and subagent where forge is enabled, not only ones that read this file.
- **Nudged on chat reports.** `hooks/reply-markers.mjs` (Stop) reads the
  final reply; when it has two or more top-level points and any lacks a
  marker, it sends the agent back once for the missed lines alone. The reply
  is already on screen when a Stop hook runs, so a full restatement would
  print it twice (owner, 2026-12-08). Shorter replies are left alone, and a
  second miss is let through rather than looping. Mark every point the first
  time: a column-0 `- ` line under a marked lead-in still counts as a point.
- **No new markers.** A meaning the set cannot express goes in words, or is
  proposed to the owner as a change to this table.
- **Summary only.** Code, logs, quoted output and tool narration stay
  unmarked. It layers on the shape in `CLAUDE.md` → "How to communicate":
  the **Done:** headline and **You:** / **Me next:** / **Docs:** sections stay,
  and their lines carry markers (**You:** lines are 👀).
- **Skills with their own report format** (security-sweep, crash-monitor,
  roadmap-pulse, device-test, status-check) keep their sections and tables and
  put the marker at the start of each finding line.
- **Machine-wide copy.** The same table lives in `~/.claude/CLAUDE.md` so
  sessions outside a forge-wired repo follow it too. This section is the
  source of truth; if they disagree, this one wins.

## Device-test queue — enqueue what only a human with the phone can verify

Some changes need a human holding the device: gesture feel, animation quality,
camera/share-sheet flows, multi-step journeys on real accounts, anything gated
behind a store-track install. A session that ships such a change does not wait
to be asked — it **enqueues the test before ending the turn**, so a later
`/forge:device-test` drain can walk everything pending, across apps, in one
sitting.

**Queue only what you cannot verify yourself.** adb screenshots, logcat,
`adb shell input` taps on a connected device, jest, Metro — all self-serve; do
those and don't queue them. The queue holds the residue that needs human hands
or human judgment. A step you could not run yourself *this turn* but that a
worktree check can verify stays in the queue tagged `CODE:` (see "Code tier"
below) rather than waiting for a phone.

**A test is one GitHub issue in the app's own repo, labelled `device-test`.**
Its id is the issue number (`alate#712`) — which exists at creation, never
changes, and is a live link anywhere. Open/closed and labels carry the state;
nothing is parsed out of prose.

| Situation | Issue state | Labels |
|---|---|---|
| Pending, agent-runnable | open | `device-test` |
| Pending, needs a person (a `HUMAN:` step, see below) | open | `device-test` `needs-human` |
| Blocked on a native build | open | `device-test` `needs-build` |
| Parked by decision | open | `device-test` `parked` |
| Failed, bug filed | **open** | `device-test` `failed` |
| Passed | closed, reason `completed` | `device-test` |
| Withdrawn / superseded (the whole test) | closed, reason `not_planned` | `device-test` |

### A drain prepares its data — "blocked on data" is a drain failure

Owner decision 2026-11-23. A test whose steps need app state (cards, verdicts,
a profile, a gender, a size, a bought or arrived piece) is **agent-runnable**:
the drain builds that state, then runs the steps. Missing data is the drain's
job, not a blocker and not a question. *(2026-11-21 to 2026-11-23, alate:
#1973 needed Great fit + Likely fit + Some concerns cards, #1974 a third card
and a scannable dev-store product, #1690 a bikini-bottom, trousers, a men's
shirt and a gender switch, #1638 a piece in arrived/bought state, #1590 a shoe
with a nominated size, #1756 a second fit. Each was reported as "needs data" or
"needs human" until the owner said "seed it", and a later drain did it in one
pass. His words: tests were "stacked up as blockers or rolled over for
days/weeks - this was the exact reason why the needs-human rule was brought in
and this session shows it's not effective".)*

1. **Every item states its seed.** A `**Seed:**` body field (`dtq enqueue
   --seed "…"`) lists the state the steps need: cards and their verdicts,
   profile, gender, size, wardrobe state. The enqueuing session fills it while
   the context is warm. An item without one: the drain reads the steps, writes
   the Seed field itself (a comment is fine, the body is not rewritten, see
   "Never rewrites its Steps/Expect") and says so in its evidence. A step that
   needs state and a Seed line that does not mention it is the same gap.
2. **Where the seed is built.** On the **preview app or a persona**, never
   production and never the owner's real profile. When the state can only be
   built by editing the profile on the device (measurement variants, gender,
   size), snapshot the profile first and restore it after, under "Wiping app
   data on a real device" (back up before any wipe, restore and verify before
   releasing the claim). A value the backup cannot see means that profile is
   not edited: seed through a persona or the preview app instead, and if no
   such route exists it is a drain failure (item 5), not a `HUMAN:` step.
   **Re-seed after anything that changes the state.** A step that buys or
   arrives a piece, switches gender, clears measurements or wipes app data
   spoils the deck for the next item: rebuild what it consumed before the next
   item runs, so a verdict never rests on state an earlier item left behind.
3. **Links come from the queue, scrapes happen once.** Product links already in
   the issue and its comments are the source; scrape each brand page ONCE
   (`persona-product.ts <url> --save scrape.json`, then `--file`), reuse the
   result for every item that needs it, and never loop brand sites or live
   APIs. A product the issue does not name is picked by parameter from the
   litmus test catalog.
   **The one exception: a test of the app's own rate limit** (alate owner,
   2026-12-03). An item whose point is to trip our own API's limit (e.g. a
   "busy" card on HTTP 429) may run checks back to back until the 429, on the
   app's **dev / test store links only**, never a real store or brand site.
   Trip it once per item, not in a loop, and say in the evidence comment that
   the limit was tripped on purpose.
4. **The standard seed deck, per app.** A drain builds this once per sitting
   and reuses it across items; extend it when an item needs more.
   - **alate:** a deck of mixed verdicts (Great fit, Likely fit, Some
     concerns, at least one of each); a shoe with a nominated size; a
     bikini-bottom; trousers; a men's shirt (and the gender switch to reach
     it); one piece **bought** and one **arrived**; a second fit; Advanced-account
     measurement variants (exact measurements present, absent, partial).
     **Built by `backend/scripts/dtq-seed.ts`** (alate#2038), from `backend/`:
     `npx tsx scripts/dtq-seed.ts plan` (offline, checks the deck against
     `deck.golden.json`); `npx tsx --env-file=<backend/.env> scripts/dtq-seed.ts
     seed` writes it to the preview account only (`PREVIEW_USER_ID`, any other
     is refused), snapshots the profile first and relaunches Alate Preview;
     run `seed` again after a test spends an item. `snapshot` / `restore` keep
     and put back the profile (local scratch only, never printed); `scrape`
     refreshes the saved pages, one read per page.
   - **loom** (browser-verified): the dev store's 15 `seed-e2e` products with
     their charts (product, collection and shop scope), offerings, model
     sizing and stock states (a size sold out and coming back, fully sold out
     either way); no fabric on any product; exactly one size-range tap
     ("above") on Heritage Cardigan, none elsewhere; niches tall, petite,
     slow-fashion. **Built by `npm run seed:verify -- --fix`** from a loom
     checkout of `main` whose `.env` holds the dev-store Admin token and the
     Supabase service key (loom#317); plain `npm run seed:verify` reports what
     differs. Run `--fix` again after an item that saves fabric, edits a
     chart, changes stock or taps. Which product carries what:
     `docs/E2E_TEST_MATRIX.md` → "The device-test seed". A sign-in to the
     dev store's Shopify admin is the one step the deck cannot build.
   - **mood-layer, badige:** none yet. The first drain that seeds for one
     adds its deck here in the same PR as the first use.
5. **Blocked on data is a drain failure, never a reason to leave an item
   open.** If the drain cannot build a seed, the wrap-up lists the item under
   **drain failures** with exactly what it tried and what it did not try, and
   spawns a chip for the missing tool or access. `needs-human` is reserved for
   genuinely human-only steps: haptic feel, screen readers, iPhone/iOS, camera,
   a real sign-in, two phones, wording judgement. "No data", "no exact
   measurements", "deck has only one card" are never on that list.
6. **A suspected bug seen once is not reported yet.** Before filing it, re-try
   on **at least two other items** (or two other pieces/cards) and after an app
   **relaunch**. Report it only if it reproduces, saying which entry points
   did and did not. *(2026-11-23, alate#1638: a wardrobe-pill "bug" was
   surfaced after three taps on one card.)* A single-shot oddity that does not
   reproduce is noted on the test, not filed.
7. **Stale agent-runnable items are agent failures.** Any plain pending item
   (open, no `HUMAN:` step, not `failed`, `needs-build` or `parked`) created
   more than **7 days** ago is listed in the wrap-up as an agent failure, with
   why it is still open, and is worked in that drain. The clock runs from
   creation. `dtq` marks it `STALE` (7 days here; `needs-build` has its own
   14-day rule below, and a `failed` test is tracked by its bug).

### needs-build is an AGENT work item, never an owner wait

Owner decision 2026-11-18 (forge#196). `needs-build` tells an agent "pick this
up": get a build that can carry this test, apply the owner's feedback if any,
and drain it. It is never a note that the owner must act. The old reading
("wait") left alate #1589, #1590, #1591 and #1638 for 28-31 days behind the V2
gate and #1756 for 14 days, and the owner's feedback on them reached no agent.

1. **Every `needs-build` item has an agent owner and a next action.** The
   comment that adds the label starts with `Blocker: binary` (a build must be
   installed) or `Blocker: gate` (a feature gate keeps it out of every build)
   and `Next:` the exact action an agent takes. No `Owner:` line is needed:
   the owner is always an agent. If only the owner can unblock it (a store
   console step, a taste decision), that is `needs-input`, not `needs-build`.
2. **Owner feedback is read and applied.** `owner-replied` on a `needs-build`
   item is acted on before anything else (see "Owner answers"). If the answer
   asks for a product change, the drain files it as its own issue in the same
   drain and judges the test on its own steps (device-test skill, Step 1 →
   "Owner comments").
3. **Agents work the queue, and 14 days is the alarm.** Any session or
   scheduled task that finds a `needs-build` item takes it: claim it, do the
   `Next:` action, then re-drain. `dtq` marks one older than 14 days `STALE`
   and roadmap-pulse lists it. A stale item is a failure of the agents, not a
   question for the owner: the next session takes it, or withdraws it
   (`not_planned`) with a reason.
4. **Builds stay cloud-only and on demand.** An agent dispatches the one
   gate-open dev build with `workflow_dispatch` (never a schedule), per "CI
   spend". The owner pre-approved this (2026-11-18, "yes, on demand"): no ask
   each time. One build per batch of waiting items, never `on: push`, never
   `schedule:`, and only when an open `needs-build` item needs it.
5. **A gate is a work item.** Many items blocked by one `Blocker: gate` are
   one problem: file one issue for the gate, assigned to an agent, and link
   every blocked test to it.

**A failed test stays OPEN**, labelled `failed`, linking the bug it produced.
It is retired only when a later drain re-runs it after the fix lands and it
passes, or when the owner supersedes the failed step's Expect (the
behaviour is intended; device-test skill, Step 1 → "Owner comments").
Closing on failure is how a bug stops being re-checked.

**Withdrawn is not a pass.** `not_planned` means superseded, invalid, or
dropped — reporting it as done would claim a verification nobody performed.

*(This replaced one pinned issue per repo with tests as comments, 2026-09-09,
[RFD-003](../memory/decisions/rfd-003-device-tests-as-issues-one-global-device-lock.md).
That medium needed five parser repairs — forge #79, #80, #81, #102, #117 —
every one the same defect: a comment has no state, so state was simulated in
prose, and prose drifts. A `**Status:**` line, a mirrored heading glyph, an id
stamped by a second API call, and "one comment per test" as convention are all
things an issue simply is.)*

### Wiping app data on a real device — back up first, restore after

A test may wipe the app's data on the owner's own phone when it needs a fresh
state: `pm clear`, signing out, "Delete my profile", "Clear all measurements",
an onboarding or age-gate reset. That is allowed (owner, 2026-09-28) on four
conditions, and each is a step the drain RUNS, not a note it writes:

1. **Back up before the first destructive step.** Capture everything the wipe
   removes that the owner entered: the profile read-back and every answer
   behind it (open "All N answers"), exact measurements with every collapsed
   section expanded ("More measurements"), budget and currency, which account
   is signed in, and any other setting the test touches. Screenshots plus the
   values written out, kept in the drain's **local scratchpad only** — this is
   body data: never in an issue, PR, commit, log line or chat summary.
2. **Know which wipes reach the cloud.** `pm clear` is local: signing back in
   pulls the synced copy. A delete made while signed in ("Delete my profile",
   "Clear all measurements", deleting the account) syncs the empty state and
   overwrites the cloud copy, so the cloud is **not** the backup for those.
   The scratchpad backup is.
3. **Can't back up all of it → don't wipe.** A value the backup can't see (a
   section that won't expand, an answer the app doesn't read back) makes the
   step `HUMAN:` — label the test `needs-human` and say which value is missing.
4. **Restore when the check completes — passed, failed or abandoned — before
   releasing the device claim.** Sign back in, re-enter from the backup, then
   compare the read-back with the backup screen by screen. An unverified
   restore counts as not done. The wrap-up states one of: "data wiped → restored
   and verified", or exactly what is still missing, reported to the owner at once.

*(2026-09-28, drain-c3a5 on 804KPSL1724518: "Delete my profile" for alate#1053
at 15:45 while signed in, then `pm clear` for alate#1023 at 15:50, no backup,
no restore. The owner's exact measurements survived only in the drain's own
earlier screenshots; four of the ten profile answers were unrecoverable.)*

### Enqueue

```bash
dtq enqueue --repo alate --intent "budget-column-739 — BUDGET is always the fifth column" \
  --verifies 739 --sha 8d3ce08 \
  --delivery "production OTA once #739 lands. Both platforms." \
  --needs-runtime 1.3.1 \
  --seed "profile with a budget set, then cleared; any deck" \
  --step "Profile → Price range → clear any budget. Open a fit check." \
  --step "HUMAN: judge whether the ring reads as empty rather than broken." \
  --expect "Five columns, BUDGET an empty ring with a muted em dash."
```

The body template lives in forge (`skills/device-test/scripts/enqueue.js`), not
as a `.github/ISSUE_TEMPLATE` file in each app — ADR-003's zero-files
constraint still holds, and four template copies would drift four ways.
`--dry-run` prints what it would create.

**It files the test with a priority.** The P label is copied from what the
test verifies — the most urgent P on the PR itself or on any issue that PR
closes (a fix PR rarely carries one; the bug it closes does) — falling back
to `P2`. `--priority P0` overrides. `dtq` lists failed tests first, then by P,
so what needs escalating is on top.

**It searches before it creates.** An open `device-test` issue whose intent
matches gets the new detail as a comment instead of a second issue; the same
failure is routinely reported by several sessions, and a queue with four
copies of one test wastes a device sitting four times over.

**A repo joining the queue gets its labels from the registry** — the same
names, colour and descriptions as every other repo ("One registry for process
artifacts"):

```bash
node tools/labels/bootstrap.js --repo <repo>   # idempotent; --dry-run first
```

### What goes in the body

- **`**Verifies:** #<pr> (<sha>)`** — a plain reference, **never** a closing
  keyword. A merged PR saying `closes #712` would close the very test that
  exists to check it. GitHub renders the cross-reference on the PR's timeline
  either way, and every later PR mentioning the test number appears on the
  test's timeline — the traceability the comment medium could never have.
  **It is also what the merge gate reads:** while this test is open, PR
  `#<pr>` does not merge unless it carries `device-unverified` ("Merge on
  green", above).
- **`**Runs:** after ship`** (`--after-ship`) and **`**Behind flag:** <flag>`**
  (`--behind-flag V2`) — optional. Either one stops this test holding the
  merge (above). Set them when they are true: they are the enqueuer's word,
  and the merge result repeats them.
- **One test for both platforms** ("One change, both platforms", above).
  Never enqueue an Android test and an iOS test for the same change; mark a
  single step as platform-only only when the step uses an OS API that only
  one platform has.
- **`**Delivery:**`** — how it reaches the phone: production OTA
  (published/pending) | needs tag build v<x.y.z> | Expo Go | dev build | APK
  sideload.
- **`**Needs runtime:**`** — the `expo.version` / versionCode / fingerprint the
  installed app must have for this change to be receivable, or "any". This is
  the field that saves the sitting: an OTA stranded by a runtime-fingerprint
  drift is untestable until a new store build is installed, and recording it
  lets the drain skip-with-reason instead of chasing a stale OTA.
- **`**Steps:**` as a task list** (`- [ ] 1. …`). A drain ticks a box when it
  RUNS that step, pass or fail, so a step nobody reached stays unticked and
  reads as *not run* with no prose to interpret. **Expect stays numbered** —
  an expectation is judged, not performed, and a checkbox invites ticking one
  that failed.

**Prove the Steps are reachable on the user's real setup before you write
them.** A test that cannot run on any device or store you have is not a test;
it is a request for someone to discover that for you. One `curl` first would
have saved a live store setting being flipped for nothing (alate, 2026-09-05).
For alate and loom, pick the product **by parameter** from the
[litmus test catalog](https://github.com/Tessellate-Studio/litmus/blob/main/docs/test-catalog.md)
(colour, photo, stock, chart, stretch, category, size axis, price → a product
and URL kept in that state nightly) and name it in the Step — *"an in-stock
product with a rust garment photo and no colour word → <url>"* — instead of
hoping a product happens to fit (alate#1049 lost several rounds that way).

**Write Steps machine-first.** The drain executes every step it can reach
itself — launch/force-stop, `adb shell input tap`/`text`/`keyevent`,
`adb exec-out screencap -p`, logcat — and involves a human only for what needs
judgment or a human-only surface (gesture feel, camera/biometrics,
real-account sign-ins, iOS/TestFlight where there is no adb). Prefix those
`HUMAN:`; that prefix is what labels the issue `needs-human`. **Missing app
data is not on that list** — put it in the `**Seed:**` field instead ("A drain
prepares its data", above), and add `--seed` to the enqueue.

**Code tier — prefer a worktree check to a phone.** Not every device-test
needs a phone (owner, 2026-11-17). A step that a check in a worktree can
verify gets the prefix `CODE:` (beside `HUMAN:`), and the drain runs it with no
adb and no device claim, before any phone step. It is a preference, not a hard
rule: where a step *can* be code-checked, do it that way.

- **Who tags.** The enqueuing session tags the steps it knows are
  code-checkable. The drain may also reclassify an *untagged* step as `CODE:`
  when it plainly is one (its Expect is engine output, a probe result or a
  jest assertion, not a pixel or a gesture), and says so in its evidence
  comment. A step never carries both prefixes; `CODE:` adds no label (it needs
  no person), `HUMAN:` still labels `needs-human`.
- **What counts, in alate:** engine output is checkable —
  `cd backend && npx tsx scripts/persona-fit.ts` (personas only, never the
  owner's profile); a product's scrape is saved once and replayed —
  `npx tsx scripts/persona-product.ts <url> --save scrape.json`, then
  `--file scrape.json` for every rerun (never loop live APIs or brand sites);
  `npx tsx scripts/store-probe.ts '<url>'`; targeted jest. Layout, keyboard,
  first-frame photo and gesture feel are **not** checkable that way and stay
  phone steps.
- **Evidence goes in two places.** A per-step comment on the test issue AND on
  the verifying PR (`Verifies:`): the command, its output, the persona ids.
  The step's box is ticked on the issue. A claim without the command and
  output is not evidence.
- **Verdict.** A test whose every step is `CODE:` closes `completed` with no
  device. A test with mixed steps keeps only the phone steps open, boxes
  unticked, so the phone drain shrinks. A `CODE:` failure is filed exactly like
  a device failure (`failed` label, a `bug` issue, a chip).
- **Timing.** The code tier needs no OTA, so it runs on the PR **before
  merge** and does not wait for the ship train; the train never waits on the
  drain either. Code-checking early is the point: a wrong answer is found
  while the fix is one commit away.
- **Board.** `dtq` shows `🧪N` on a test with N unticked `CODE:` steps and
  counts those tests in the repo and totals lines.

*(Worked example, alate 2026-11-17, ten unrun items: #1693 (length sentence by
height) and #1876 (stocked sizes plus the custom route) were fully
persona-checkable — all `CODE:`, closed with no phone. #1856 steps 1, 5 and 6
(Custom fit verdict, Tjori S/L) are engine output and steps 2-4 are jest —
all `CODE:`. #1687's backend half is a `store-probe`. #1713, #1748 and #1751
(layout, keyboard, first-frame photos) stay phone-only.)*

**Steps are independent unless a step says otherwise.** The drain runs every
step still reachable after one fails, and records each step's own outcome —
a failed step is a finding, not a reason to stop probing
([`anti-patterns.md`](./anti-patterns.md)). Say `DEPENDS: step N` when a step
genuinely cannot run without an earlier one.

**A `✅` may not carry an unresolved caveat in prose.** Before closing a test
as completed, re-read the result for hedge vocabulary — *unproven, unverified,
still unobserved, never been run, inferred rather than observed, does not
cover, worth carrying*. Every hit is either resolved, or filed as its own
issue whose number appears in the result. A caveat under a passed line is gone
the moment the drain moves on. Standard:
[`authoritative-claims.md`](./authoritative-claims.md) → "Labelling is not
tracking."

### Keeping a test true

**Notes are ordinary comments** on the test's own issue, in reading order. No
rule, no parser boundary, no "fields above, notes below" convention to drift.

**One test per issue.** Two tests stacked in one body means the second has no
row on any board — `dtq` counts the `### <glyph>` headings in a body and says
how many are hidden behind the one it is showing.

**A PR that deliberately changes behaviour an open test covers must amend that
test in the same PR** — edit the Expect, add a comment, or close it
`not_planned` with the reason. Same shape as the existing "if your change makes
a doc claim stale, fix it in the same PR" rule, applied to tests. Timeline
cross-references make finding them a lookup rather than a search.

**Reopening a closed test needs a comment saying why**, starting
`Reopened:` (forge#239). A test reopened with no reason reads to every later
drain as somebody's pending decision, and nobody can tell what is left to
do. `dtq` flags an open test as `REOPENED?` when no `Reopened:` comment
follows its last close. Post the reason, or close it again.

**Enqueue in the same session that ships the change.** A test written while
the context is warm has real Steps and a real Expect; one written later from
the diff has neither.

### Hand-off to the train and back — the parent lets go, then checks once after the drain

(owner, 2026-11-16.) The session that built a change and enqueued its device
test is the **parent**. It does not wait on the issue, and it does not poll it:

1. **Let go of the claim when your own task is done** (`wip release
   <repo>#<n>`), and leave one comment saying who picks it up on a result
   ("Handed to the OTA train and its drain. Parent session <id> checks after
   the drain."). A live claim "waiting on human" or "waiting on the train" reads
   to every drain as somebody else's test, and the issue then sits untested
   (alate#1785: nine days, the claim was the only thing blocking it). The parent
   holds no claim while the train and the drain run.
2. **Check the drain's ticket once, about an hour after the next train slot**
   (the trains run 13:00 and 23:30 IST, so about 14:00 and 00:30), by a
   one-shot scheduled wake-up, not a loop and not a Monitor on the issue:
   `forge-gh issue view <n> --repo <repo> --comments` (state, labels and every comment), and read what the drain
   posted since the hand-off. Nothing posted yet: say so and check again after
   the next slot; the train may not have run, and a poll in between finds
   nothing the schedule does not.
3. **The train does the rest.** The OTA train publishes, its drain claims the
   test under its own `--holder`, runs it, posts the per-step verdict as a
   comment with the evidence, sets the labels (`failed`, or closes the issue
   `completed`), and **releases its claim** (device-test Step 4). Nothing waits on
   the parent.
4. **On the verdict, the parent picks it up:** passed means nothing more, move
   on; failed means `wip claim` the issue again and fix it through the normal
   PR flow (a new enqueue for the fix); needs-human or parked means tell the
   owner, with what blocks it. The parent never re-runs a drain's steps on the
   phone to double-check unless the owner asks.

*Why:* a parent that kept its 🚧 claim blocked the test, and one that watched
the issue with no drain running only polled an empty thread (alate#1785 and
#1878, 2026-11-16). The claim marks who is working; a session that is only
waiting is not working, and the schedule says when an answer can exist.

### Claiming the device — claim the tests you run, with the phone named

`dtq` answers _what is pending_. **Is anyone on the device right now** is
answered by the same list: a drain claims every device-test issue it takes
with the ordinary 🚧 work claim ("Work claims", above) plus the phone it runs
on, and **a phone is busy while any OPEN `device-test` issue holds a live
claim naming it.** One claim format, one label (`claimed`), and the lock says
which test is on the phone, not just that something is.

```bash
wip claim alate#990 --device pixel --holder drain-7f3a     # adb handset
wip claim alate#957 --device iphone --holder drain-7f3a \n  --waiting-on "human — TestFlight pass"
wip touch alate#990 --holder drain-7f3a                    # keeps the phone
wip release alate#990 --holder drain-7f3a
dtq                                                        # Devices: who holds each phone
```

**A drain claims under its own name** — `--holder drain-<4 hex>`, picked once
and passed to every `wip` call it makes. A nested agent inherits its parent's
`CLAUDE_CODE_SESSION_ID` (verified 2026-09-25), so without a holder name two
drains launched from one session are the same claimant to `wip`, and the race
rule below cannot tell them apart — the 2026-09-07 collision.

The claim carries everything a PR claim does — session to resume, worktree,
related PR, docs — plus `- **Device:** pixel`. A claim with no `Device` (a
session fixing a failed test from its desk) never locks the phone.

**Why it moved off litmus** (ADR-004, 2026-09-25, superseding RFD-003 §3):
the lock used to be a 🔒 comment on one pinned issue per handset in
`Tessellate-Studio/litmus` (#43/#44, now closed). That was a second place to
look and a second claim format, and it said nothing about which test was
running. The problem it was built for is unchanged: on 2026-09-01 two
sessions reached for the same handset, and every session commits under the
same GitHub account, so the byline reveals nothing.

**Claim before the first `adb` command, release as each verdict lands.**
Claim every test you are taking this sitting up front; release each one
(`wip release <repo>#<n>`) when its verdict is written. The phone frees
itself when you hold no claim on an OPEN test — and **closing a test drops its
claim from the lock just as releasing does**. So never close or release your
last held test before claiming the next: the gap is a free phone to everyone
else. If a claim with `--device` cannot get its `claimed` label, `wip` exits
non-zero — the lock is found by that label, so treat it as not claimed.

**Silence does not free the phone** (forge#233, replacing "two windows").
A held device claim holds the phone until it is released, its test closes, it
is taken over with `--force`, or the work claim itself is abandoned (seven
days). It used to stop holding after 30 minutes with no touch; drains do not
touch that often, and on 2026-12-03 the board read `free` while a drain was
on the Pixel. Past **30 minutes with no touch** Devices now says the claim is
silent but still held, and only a `wip claim --force` takes it: the claim
it posts names EVERY holder it took the phone from (`Took over: a, b`),
which retires each one's claims on every test on that phone, so leftovers
from several finished drains clear in one go. `--device` added later to a
claim you already hold gets the same busy check. Touch it every time you drive the device (`wip
touch <repo>#<n>`). A claim by a `drain-…` holder with no Device line on a
phone app's test (not loom) holds the Pixel. **Only the claim's own `Last touch` counts for the
phone** — not activity on the issue, which would refresh every claim on it at
once, a crashed drain's included. A `--force` takeover retires the claim it
replaced, so a dead holder's comment never wins the phone back.
**Parked on a human never expires** on either window: set `--waiting-on
"human — <what>"` before handing the phone over, clear it when you resume.

**Two rules make a race resolve without a lease or a clock:**

1. **Post, then re-read.** After claiming, wait ~5s and run `dtq`. If the
   Devices line names another session as the holder — i.e. a live claim on
   that phone with a **lower comment id** than your earliest — release every
   claim you just posted and stand down. GitHub comment ids are global and
   server-assigned, so two drains that claimed DIFFERENT tests, even in
   different repos, reach the same verdict independently (`losesRaceTo` in
   `skills/device-test/scripts/claim-lib.js`). Your own other claims are
   never rivals.
2. **Re-check at the point of use.** Before each device-driving step that
   mutates state, re-read and abort if you are no longer the holder.

**An unreadable lock is not a free device.** If any queue repo cannot be
read, `dtq` prints `? UNREADABLE` for every phone — the claim holding it may
be in exactly that repo — and that is a reason to stop. `wip board` and `dtq`
both exit 1 and print `BOARD INCOMPLETE` when anything could not be read, so
never grep a board for a device name: a missing line is unknown, not free
(forge#215). `wip claim --device` runs the same check itself before it posts:
it refuses when the queue cannot be read, and when another live claim holds
the phone it names that session and exits 2. Queue your test behind it as a
`device-test` issue; `--force` takes a visible holder's phone, never an
unreadable one.

- **Before driving the device:** read `dtq`. Held by someone else and live →
  don't touch it; report who holds it, which test, what it's waiting on.
  Free → claim, then re-read (rule 1). Took over a silent claim → say so.
- **And before _spawning_ something that will drive the device — read it
  again, right then.** A claim only protects the window it is inside, and the
  window that actually failed is between a session deciding to launch a drain
  and that drain posting its claim. On 2026-09-07 a session read
  all-`RELEASED` claims, launched a replacement drain, and an already-running
  nested agent claimed **16 seconds** ahead of it; the two interleaved on the
  same handset and destroyed the user's saved data. Three rules come out of
  that:
  - **No live claim means nobody has claimed yet, not that nobody is
    running.** Re-read immediately before the launch, and once more after
    posting your own.
  - **An agent's completion notification says nothing about its
    descendants.** Verify against the claims; they are the only record that
    survives the process tree.
  - **Two claims seconds apart are not simultaneous — the lower comment id
    holds the phone** (rule 1), and the later one releases and stands down.
- **The hook enforces it** (forge#237, 2026-12-06). `hooks/adb-guard.mjs`
  refuses any Bash or PowerShell command that **changes** a phone (`adb shell
  input`, `pm clear`, `am start`, `am force-stop`, `monkey`, `install`,
  `uninstall`, `push`, `settings put`, `svc`, `cmd …`, `tap-label.js`,
  `maestro test`; anything on the phone not known to be read-only) unless
  **this session** holds a live claim on that phone, by the same rule `dtq`
  and `wip claim --device` use. A free phone is not yours: claim first.
  Read-only adb (`devices`, `logcat`, `dumpsys`, `screencap`, `uiautomator
  dump`, `getprop`, `pidof`, `settings get`, `pm list`, `pull`) and
  emulators need no claim.
  - **"This session"** is the session id every claim records (`claude
    --resume <id>`), a drain's `--holder` claim included, so nothing extra
    is set. A nested drain shares its parent's id: the hook keeps sessions
    apart, and two drains inside one session are still kept apart by rule 1.
  - **The earliest live claim holds the phone** (rule 1 below), so a
    rival's later, losing claim never locks out the session that claimed
    first. **Unreadable claims refuse** (fail closed). A refusal always
    re-reads; a read is reused for 5 s, only to allow, so a tap loop does not
    hammer GitHub. A takeover can therefore take up to 5 s to bite.
  - **Emergency override:** the owner starts Claude Code with
    `FORGE_ADB_GUARD=off` in its environment. It cannot be set from inside a
    command, and every command it lets through is appended to
    `~/.claude/forge-adb-guard.log`.
  - **It reads wrapped calls too:** `bash -c` (and `-lc`), `cmd /c`,
    `powershell -Command`, `$( … )`, `if adb …`, `xargs adb`, `$ADB`, a
    heredoc or pipe into a shell, and `node -e` / `python -c`
    code that mentions adb (refused when it cannot tell). Also refused:
    `adb reverse`, `kill-server`, `disconnect` and `logcat -c`, which cut or
    wipe another session's link or evidence.
  - **What it cannot see:** adb called from inside a script file other than
    `tap-label.js`, or a deliberately disguised name. It stops honest
    mistakes; the claim rule still applies where it cannot look.

## Docs stay lean — shipped items collapse to a one-line tombstone

The PR is the permanent home of implementation detail (diff, decisions,
verification); planning docs are for OPEN work. So when an item ships, don't
leave its full body in the doc — **collapse the entry to one line**:
`~~<title>~~ — shipped <date>, PR #<n> (<SHA>)`. Delete the body (acceptance
criteria, design notes, discussion): anyone who needs it follows the PR link.
This applies to RELEASE docs, the manual runbook and every other planning doc
in every repo; roadmap-pulse's honesty pass enforces it weekly. A doc that
keeps growing after its work ships is a word block nobody reads — the failure
mode this rule exists to prevent.

**Work items need no tombstone: closing is the tombstone.** A closed issue
keeps its whole body and comments, so nothing is collapsed and nothing is
lost. See "Work items are GitHub issues" above.

**Shipped-ness alone is not grounds to collapse. What the text is FOR decides.**
Two carve-outs, both learned by breaking them (alate PRs
[#342](https://github.com/Tessellate-Studio/alate/pull/342) →
[#349](https://github.com/Tessellate-Studio/alate/pull/349)):

1. **A PR holds what was DONE, not what was considered and rejected.** Before
   collapsing, ask whether the body contains anything _no diff can give back_:
   a rejected alternative and why it lost, an investigation that corrected a
   false belief, external research, a "don't try this again" finding. That
   content was never in a commit, so collapsing it destroys it permanently —
   the PR link goes to a diff that never contained it. Keep those lines next to
   the tombstone — or, for a work item, in its issue (a closed issue keeps
   them) or in `memory/decisions/` when it is a decided design; a few
   surviving sentences are cheaper than re-running the investigation. _(What was lost the first time: a full-branch history search
   establishing that a feature believed to be a "re-plug" had never existed.
   The search was real work and left no commit.)_
2. **Test artefacts are not planning docs.** Coverage maps, user-path audits,
   E2E contracts and regression tables (e.g. alate's `USER_PATHS.md`) describe
   paths that must still be _exercised_. A shipped fix there keeps its full
   `Was` / `Now` split — `Was` is the repro, `Now` is the assertion, and a
   tester needs both. Cite the PR alongside them; never collapse them into it.
   Mark such docs with a header note putting them out of scope for this rule.

Watch for **line-count parity masking content loss**: a table row that loses a
column leaves the file the same length. Diff the content, not the line count.

## Workflow names — the SUBJECT is mandatory, and the FILE NAME is an API

**Every workflow's `name:` states its role and its subject: `<Role> — <Subject>`.**
The role comes from the closed list below; the subject is a proper noun specific
enough that two repos cannot produce the same string. Not enforced in CI.

| Role       | The question it answers                          | Example                                    |
| ---------- | ------------------------------------------------ | ------------------------------------------ |
| `Watch`    | is this thing alive _right now_?                 | `Watch — CI runner fleet`                  |
| `Alert`    | turn someone else's finding into a tracked issue | `Alert bridge — healthchecks.io to issues` |
| `Guard`    | did the signal that _should_ exist appear?       | `Guard — PR check coverage`                |
| `Gate`     | does this diff pass?                             | `Rule compliance — Alate`                  |
| `Build`    | produce an artefact                              | `Build Android APK`                        |
| `Ship`     | move an existing artefact to users               | `Vercel production deploy`                 |
| `Maintain` | housekeeping on the repo itself                  | `Relock — self-hosted`                     |

`Watch` and `Guard` must never share a word. A watcher observes a live system; a
guard asserts that a required signal _exists_. `Alert` does neither — it only
relays what something else found, so it must never be named as though it
monitors. Established single-word gates (`CI`, `Code Inspection`, `No user
data`, `Lint`) keep their names: they are already unambiguous in every repo.

**Never name a workflow after a repo-relative word.** `ops`, `production`,
`gate` and `health` mean something different in each repo, so they collide the
moment two repos are read side by side.

**The file name stays. Change the `name:`, not the file.** A workflow filename
is an API: `gh workflow run <file>.yml`, `gh run list --workflow=<file>.yml`,
`POST /actions/workflows/<file>.yml/dispatches`, the workflow's numeric id, and
its entire run history all key on it — and renaming severs every one of them
with no error anywhere. `dependabot-auto-merge.yml` is the standing example: it
displays as `Dependabot triage`, no longer auto-merges anything, and keeps the
wrong filename **on purpose**. The one rename worth making is a workflow that
has **never run and is not yet wired to an external caller** — nothing to sever,
nothing to break — and that window closes the first time either becomes true.

**Because the filename cannot carry the subject, line 1 of the file must.**
Every workflow opens with `# <display name> — SUBJECT: <one clause naming
exactly what this observes or acts on>`. Then
`grep -m1 SUBJECT .github/workflows/*.yml` prints the repo's whole role map in
one screen — the artefact that was missing when a filename got read as a
description of itself.

**Do not "fix" separator drift across languages.** `gate-watchdog.sh` beside
`gate_watchdog_eval.py` is not drift: a Python module with a hyphen cannot be
imported, and `scripts/test_gate_watchdog_eval.py` does
`from gate_watchdog_eval import evaluate`. Shell and YAML take hyphens, Python
takes underscores, and one unit is allowed both.

**Do not rename the secrets and repo variables to match.** A workflow reading an
unset `vars.*` in an `if:` does not fail — it goes inert, silently, for ever.
Never let a cosmetic pass touch a string whose absence is indistinguishable from
health.

**Why:** a workflow name is read far more often than a workflow is opened, and
almost always in a list — `gh run list`, the Actions sidebar, a PR's check set,
an issue title. A name that omits its subject is not shorthand; it is a claim
the reader will fill in wrongly. Monitoring is the worst place for that, because
the name is the only thing standing between "this alerts" and "this does not".

_Precedent: alate 2026-09-09 — `gate-watchdog` was read as "the thing that
surfaces failed CI runs", and that reading survived several turns of a live
diagnosis before anyone opened the file. It only ever polls
`GET /orgs/{org}/actions/runners` and checks that one of three named boxes is
online carrying `ci-light`; it has never looked at a run result. The same
session found `ops-watchdog` naming two unrelated applications in two repos, and
`ops-alert` naming a workflow, a label emitted by a different workflow, and an
issue-title prefix._

## CI spend — heavy builds are MANUAL-DISPATCH ONLY

**No build runs unless a human asked for it, or explicitly pre-approved a
narrow standing exception.** Free-tier Actions minutes are a shared, org-wide,
monthly budget: when they run out, _every_ private repo's CI dies at once —
including the cheap PR gates that had nothing to do with the spend. Builds are
cloud-only (never compiled on the laptop), so the cloud budget is the only
budget there is. Protect it at the trigger, not with a spending cap.

**Heavy** = Android APK/AAB, EAS, Gradle, Xcode, Docker image builds, emulator
E2E — anything measured in tens of minutes. Heavy workflows carry
`workflow_dispatch` and nothing else, unless the user explicitly asks otherwise.

- **Never `on: push`** for a build (not master, not any branch).
- **Never `schedule:`** for a build **in the workflow YAML itself.** A timer
  builds artefacts nobody is waiting on, and a hung one bills silently until
  the job timeout kills it. This is about the trigger definition in the repo's
  CI config — it does not forbid a _human-approved_ Claude-side scheduled task
  invoking `gh workflow run` (still `workflow_dispatch` under the hood, just
  dispatched by a cron instead of a click); see the device-test carve-out
  immediately below for the one case that does this today.
- **Never chain heavy→heavy.** A build must not `repository_dispatch` another
  repo's emulator/E2E run automatically; the downstream repo's heavy workflow
  stays dispatch-only and gets pointed at an existing artefact by hand.
- **Release tags (`push: tags: v*`) are the one allowed automatic build** — a
  tag _is_ the explicit human request. Tag deliberately; four tags in a day is
  four full builds.

**The one standing exception: the device-test weekly build cycle** (set
2026-08-30, user-approved). `skills/device-test/SKILL.md`'s self-scheduled
weekly task dispatches a fresh build for an app **only when that app's
device-test queue holds at least one item marked `**Status:** 🔧 needs
build`** (see "Device-test queue" above) — never unconditionally, so it never
becomes "a timer building artefacts nobody is waiting on." This is the only
place a build may fire without a literal human click; it still goes through
`workflow_dispatch` (invoked via `gh workflow run`, never an `on: schedule:`
key added to the workflow itself), still needs `concurrency` +
`timeout-minutes` on the target workflow like any heavy job, and daily
OTA-only device-test drains are completely unaffected — they never trigger a
build, on any schedule. Any future carve-out follows the same shape: fires on
real accumulated demand, not a bare timer, and is written down here, not
silently added to a skill.

**Cheap gates stay automatic.** Unit tests, lint, typecheck, secret/PII scan,
deploy hooks — keep these on `pull_request`. They are the safety net and they
cost single-digit minutes. Don't "save minutes" by removing a gate; save them by
not building.

Two supporting habits, both of which pay for themselves:

- `concurrency: { group: …, cancel-in-progress: true }` on every heavy workflow,
  so a superseded run stops instead of finishing.
- An explicit `timeout-minutes` (never GitHub's 6-hour default) on every heavy
  job. _Precedent: a hung Gradle daemon ate the full 6-hour default on every
  scheduled alate run for a month — invisible, because a timeout ends in
  `cancelled`, not `failure`._

**Non-builds on a schedule are fine** when the cron _is_ the feature (a nightly
data-retention/GDPR deletion job, a cert renewal). Judge by cost and purpose, not
by the presence of the `schedule:` key.

**Why:** _2026-07-18 — Tessellate-Studio exhausted its 2,000 included minutes and
every private repo's Actions stopped mid-session. Public repos kept running,
which is what made it legible as a budget problem rather than a config one._

## Manual steps are PRs

_Owner decision 2026-10-17; first used in loom#240. Until then this section
was "External-tool actions — the manual runbook", and every app logged these
steps in `docs/manual-runbook.md`._

A step only a **human** can do is raised as **one PR labelled
`manual run list`**. That covers someone else's console (DNS, a Vercel env
var, an OAuth app, a CI secret), a merchant or store re-consent, a CLI that
needs the owner's login, and a store submission. `tools/labels` creates the
label in every repo. Before raising one, check for an open `manual run list`
PR that already covers the step.

When a session decides on an external setup, the PR is raised **before the
session ends**. It names the actual provider and actual values, gives numbered
copy-pasteable steps (never "if you choose A vs B" branches), and ends with a
verify the owner can run. It doesn't evaluate options: that belongs in the
issue, or the decision doc in `memory/decisions/`. The issue holds _what +
why_; the PR holds _exactly how_. Cross-link, don't copy.

- **Draft** until the owner has done the steps. The owner runs **Verify**,
  marks the PR ready and merges it. **The merge is the done record.** An agent
  never merges a `manual run list` PR on CI green alone, because CI can't see
  whether the human step happened.
- **The diff records the outcome.** It retires the step's old
  `docs/manual-runbook.md` section, if there is one, and adds its one-line
  `## Done` entry, plus anything else in the repo that finishing the step
  changes. No new open sections go in the runbook file.
- **Claims about outside state are dated** ("version 33 active, checked
  2026-10-17"), because they rot without the repo changing
  (`authoritative-claims.md`).
- A procedure big enough for its own file still gets one, shaped by
  `docs/_USER_DOC_TEMPLATE.md`. The PR links it.

**Existing `docs/manual-runbook.md` entries** stay until they're done. Each
one is finished through a `manual run list` PR whose diff moves it to
`## Done`. Once no open sections are left, the file is just the Done list.

### The PR body — same in every repo

```markdown
**Manual step:** <one line: what and why, link the issue>. Merge once
**Verify** passes; the merge is the done record.

**What's left:** <one line: the action, or "nothing, blocked on X">

**Already done (checked <date>):** <only when part of it is done>

**Steps:**

1. <copy-pasteable, with the real values>

**Verify:** <command(s), then what a good result looks like>
```

**What does NOT belong:** why the decision was made, what was evaluated and
rejected, narrated findings. That is the issue's job (or the decision doc's).
If a paragraph would still read fine with _"probably"_ in it, or it tells a
story rather than giving an instruction, it isn't step content. The owner
should be able to read the body top to bottom and do the step without any
other context.

## Doc placement

Every documentation type has one defined location — see
[`doc-placement.md`](./doc-placement.md) before creating or moving any doc.
