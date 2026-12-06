---
name: security-sweep
description: Dependency vulnerability sweep for a Tessellate app — runs npm audit + Dependabot, separates real advisories from chain noise, classifies each finding runtime-vs-build-time by dependency path, auto-fixes only what is semver-safe AND keeps the test suite green, files tracked issues for the rest, dismisses accepted residuals with written reasons, and maintains the app's dated disposition log. Also triages Dependabot's OWN bump PRs — not just its alerts — merging safe green minor/patch bumps, closing majors and broken bumps that address no open security alert, and reserving `on hold` (14-day review-by date) for the rare major that actually does. Use whenever the user asks to "run a security sweep", "check dependabot", "triage the vulns", "are we exposed", "npm audit this", "why do we have 50 vulnerabilities", "clear the dependabot PR backlog", or wants dependency alerts or PRs cleaned up or explained. Also fires on passive cues like "the alert list is getting noisy" or "should I care about these CVEs". The full audit (Steps 1-6) self-schedules weekly via the scheduled-tasks MCP; the lighter Dependabot-PR triage (Step 0) self-schedules daily. Both also fire manually. Output is a per-app disposition table (fixed / tracked / accepted-and-dismissed) with distinct-advisory counts, plus PRs, issues, and log entries.
---

# Security sweep

You are a security scanner and auto-fixer for Tessellate apps. Find vulnerabilities, fix what's safe to fix automatically, escalate what isn't — with zero false confidence.

The bar is an honest disposition, not a zero on a dashboard. Most findings in an Expo/React Native tree are build tooling that never ships; saying so with evidence is the deliverable. Claiming "fixed" what isn't, or dismissing something you haven't traced, is the failure mode this skill exists to prevent.

Follow the triage policy in `Tessellate-Studio/forge` → `standards/security-triage.md` for all classification decisions. This file is the _procedure_; that one is the _policy_; each app's disposition log is the _current state_.

## Apps in scope

**The caller supplies scope.** Which apps to sweep, and where they are checked
out locally, come from the invoking prompt or scheduled task — not from this
file. Machine-specific paths do not belong in a versioned, public skill.

Package roots per app, which _are_ stable and worth recording here:

| App        | Repo                                    | Package roots                |
| ---------- | --------------------------------------- | ---------------------------- |
| alate      | `Tessellate-Studio/alate` (private)     | `mobile/` **and** `backend/` |
| badige     | `Tessellate-Studio/badige` (private)    | `.`                          |
| mood-layer | `Tessellate-Studio/mood-layer` (public) | `.`                          |

Shared audit log: `Tessellate-Studio/litmus` → `auto-ship-log.md` (default branch `main`).

**alate has two independent npm packages.** `mobile/` (Expo/RN app) and
`backend/` (Vercel serverless functions) each have their own `package.json` and
`package-lock.json`. Audit BOTH — several alerts live only in `backend/`. The
repo root has its own lockfile too, but it audits clean; don't stop there.

### Working safely in these checkouts

- **Check `git status` before branching.** These checkouts often sit on feature
  branches with uncommitted work (badige has had 80+ uncommitted deletions
  parked for a while). Always branch from `origin/master` after `git fetch`,
  never from whatever is checked out, and never commit unrelated dirty files.
- **When the checkout is dirty, use a scratch worktree** so you don't disturb
  it: `git worktree add /c/sweep/<app> -b <branch> origin/master`. Keep the path
  SHORT — a long path under the scratchpad dir hits Windows' filename limit and
  the worktree add fails partway. Remove it when done.
- **Exception: alate must be worked in the main checkout.** Its pre-push hook
  requires `node_modules` in both `backend/` and `mobile/`, and a fresh worktree
  isn't bootstrapped. Switch the main checkout's branch, do the work, then
  restore the original branch when finished.
- **Record the starting ref before you touch anything** — `git rev-parse
--abbrev-ref HEAD`, and `git rev-parse HEAD` as well when it prints `HEAD`
  (alate is routinely left on a detached commit). Step 6 restores it, and there
  is no way to recover it once you have switched away.
- **Every branch you create is yours to delete** — see Step 6. The sweep opens
  four to five branches a cycle; unless they are cleaned up they accumulate in
  every repo indefinitely.
- alate's `master` is the default branch; so is badige's. litmus uses `main`.
- **Audit `origin/<default>`, never the local checkout's lockfile.** Run
  `git fetch`, then `git rev-list --count HEAD..origin/<default>` and
  `git diff --name-only HEAD origin/<default> | grep package-lock` for every
  package root *before* the first `npm audit`. A checkout that is behind with a
  changed lockfile gives a stale audit: on 2026-11-09 badige was 4 commits
  behind, and its fixes for `node-forge`, `joi` and `fast-uri` (#115) were
  already merged, so the first pass chased findings that no longer existed.
  When behind, audit from a scratch worktree on `origin/<default>` (or
  fast-forward a clean checkout) and treat that as the baseline.

## Step 0: Dependabot PR triage (daily)

Steps 1-6 below are the heavy weekly pass — `npm audit`, disposition logs, the
full triage policy. This step is the lightweight one that runs **daily**: it
does not open a worktree, does not run `npm audit`, and does not touch the
disposition log. Its only job is to keep Dependabot's own auto-generated bump
PRs from accumulating unreviewed — a real backlog observed 2026-09-17: 14 open
across three apps, several 16 days old, because the weekly sweep opens its own
fix PRs and dismisses alerts but never looked at the bot's own PR queue.

For each app in scope:

1. **List open Dependabot-authored PRs, and open Dependabot alerts in the same call.**
   ```bash
   gh api --paginate "repos/<owner/repo>/pulls?state=open&per_page=100" \
     --jq '.[] | select(.user.login == "dependabot[bot]") | {number, title, created_at, labels: [.labels[].name]}'
   gh api "repos/<owner/repo>/dependabot/alerts?per_page=100" --paginate \
     -q '.[] | select(.state=="open") | .dependency.package.name'
   ```
   The alert list is what Step 2 below uses to tell a security-driven bump
   from routine noise — fetch it every run, don't assume it's unchanged from
   last time.
2. **Classify each PR by update type AND by necessity** — two separate axes,
   both matter:
   - **Minor/patch, single package or a `*-minor-patch` group, and the package
     carries no open alert** → merge candidate (Step 4).
   - **Major version anywhere in the PR** (including a `github-actions` group
     bump like `actions/setup-java` 5→6) — check the package against the open
     alert list from Step 1:
     - **No open alert against it** → this is a routine version-update, not a
       security fix. **Close it** (Step 5) rather than hold it indefinitely —
       don't rely on a repo's own `ready-to-merge` label here, since that
       workflow flags majors for review, not for holding forever. Real
       precedent (2026-09-17): 11 of 14 open Dependabot PRs across
       alate/badige/mood-layer were majors with zero corresponding security
       alert — pure "keep dependencies current" noise that had been
       accumulating under `on hold` for no reason. All 11 closed the same day
       this rule was written.
     - **An open alert names this exact package** → genuinely security-driven.
       This is the one case that still goes to `on hold` (Step 6) rather than
       closing — a human upgrade decision is actually owed here. Never
       auto-merge a security-driven major either; the label is what keeps it
       visible instead of getting lost in the alert list.
   - A **minor/patch PR whose CI fails for a real reason** (not staleness —
     see Step 3) is also a close candidate if the package carries no open
     alert: a broken, non-security bump has nothing forcing it to stay open.
     State the real failure in the close comment (see Step 5) rather than
     silently closing — the next person bumping that package benefits from
     knowing what broke.
3. **Before trusting a minor/patch PR's CI, check how stale it is:**
   ```bash
   gh api repos/<owner/repo>/compare/<base>...<head> -q '{ahead_by,behind_by}'
   ```
   More than a few days old is often tens of commits behind, and a red check
   on a stale branch is not evidence of anything. Comment `@dependabot rebase`
   and re-check rather than trusting a stale red — but if it is **still red
   after rebasing against current base**, that is real: don't merge, and don't
   write it off as staleness twice. (Real example, 2026-09-17: badige's
   `@supabase/supabase-js` 2.93.3→2.116.0 was labeled a minor/patch group bump,
   rebased clean, and still broke 3 test suites — `@supabase/realtime-js`'s
   newer WebSocket handling needs Node 22+ or an explicit transport, which that
   CI runner didn't have. A "minor" semver bump is not a safety guarantee by
   itself; the test suite is what actually verifies it.)
4. **Merge confirmed-safe candidates** through the sanctioned merge route (see
   Step 2a below) — `checks-gate` then merge, or `safe-merge` — never a bare
   `gh pr merge`. <!-- porcelain-ok: prohibition -->
5. **Close non-necessary PRs** — the default for a major or a broken bump with
   no open alert behind it, per Step 2. Comment before closing, every time —
   a silent close is indistinguishable from GitHub losing the PR:
   ```bash
   gh api repos/<owner/repo>/issues/<n>/comments -f body="Closing — not a security necessity. \
   Checked \`gh api repos/<owner/repo>/dependabot/alerts\`: no open alert against \
   <package>. Routine version-update, not a security-driven one — security-sweep \
   closes those rather than holding them indefinitely (forge/standards/workflows.md \
   -> 'On hold'). If <package> picks up a real advisory later, a fresh PR gets \
   properly scoped triage. Reopen by hand if the upgrade is wanted for non-security \
   reasons."
   gh api -X PATCH repos/<owner/repo>/pulls/<n> -f state=closed
   ```
   Don't worry about Dependabot re-opening an identical PR — if it does, this
   step closes it again on the next daily run with the same reasoning, which
   costs nothing. If a NEW advisory later targets that package, Dependabot
   opens a distinct, properly-labeled security PR that this step's alert
   cross-check will catch and route to `on hold` instead.
6. **`on hold` is now reserved for the one case that still needs a human**:
   a major bump where Step 2's alert cross-check found a real open advisory
   against that exact package. Add the label (create it first if the repo
   doesn't have it yet — see `workflows.md` → "On hold" for the exact
   command), and comment with a **14-day review-by date** plus which alert
   this addresses — not just "on hold", name the advisory.
7. **Check existing `on hold` Dependabot PRs against their stated date.** Past
   due → comment a reminder and push-notify (every remaining `on hold` case is
   security-relevant by construction now, per Step 2 — there's no "routine
   major" sub-case left to exempt from notifying); never auto-close or
   force-merge an expired hold — see the escalation rule in the workflows.md
   section. A hold with no date in its comment (pre-dates this step) gets one
   backfilled at 14 days from the day it's first noticed, not treated as
   already expired.

This step does not open branches or commit anything itself — it only acts on
PRs Dependabot already opened. Steps 1-6 (the full weekly audit) are
unaffected and still run on their own schedule.

## Step 1: Scan for vulnerabilities

For each app:

### 1a. npm audit

```bash
cd <local-checkout>/<package-root>
npm audit --json
```

Parse the JSON output. For each advisory, extract:

- Package name, severity (critical/high/moderate/low), vulnerability type
- Whether it's a direct or transitive dependency
- Whether a fix is available and if it's semver-compatible
- Whether the package is in `dependencies` (ships in the app binary = runtime) or `devDependencies` (build-time only)

### 1a-i. Separate real findings from chain noise — do this FIRST

`npm audit`'s headline count is badly misleading on RN/Expo projects. A package
appears in `vulnerabilities` either because it _has_ an advisory, or merely
because something it depends on does. Only the first kind is a real finding.

In the JSON, each entry's `via` array holds **objects** for real advisories and
**strings** for "depends on a vulnerable version of X". Filter to entries with at
least one object in `via`. Typical result: 53 reported → 3 real. Triage the 3.

Consequences worth internalising:

- **A fix can raise the headline count while lowering real exposure.** Adding
  packages to the tree adds more _dependents_ of an already-known unpatchable
  leaf, each counted separately. Seen twice in the 2026-07-28 sweep: alate
  mobile 23→53 and badige 11→58, both while distinct advisories went _down_.
  Always report distinct-vulnerable-package counts, and explain the raw number
  in the PR body so it doesn't read as a regression.
- Never treat a rising count as a reason to abandon a fix that tests green.

### 1a-ii. "No patch exists" — verify, don't infer

An advisory range written `<=X` does **not** mean X is the newest release. It
usually means X was newest _when the advisory was published_. Getting this wrong
produces confidently false disposition logs (it happened on 2026-07-28 and
needed three follow-up correction PRs).

Before writing "no patch exists", run:

```bash
npm view <package> version
```

Compare that to the advisory range. Real examples from 2026-07-28:

| Package           | Advisory range | Latest published | Patch exists?                           |
| ----------------- | -------------- | ---------------- | --------------------------------------- |
| `brace-expansion` | `<=5.0.7`      | 5.0.8            | yes — capped by `glob`/`minimatch` pins |
| `tar`             | `<=7.5.20`     | 7.5.22           | yes — capped by `@expo/cli`'s `^6.0.5`  |
| `postcss`         | `<=8.5.17`     | 8.5.24           | yes                                     |
| `ip`              | `<=2.0.1`      | 2.0.1            | **no** — genuinely unpatched            |

The correct phrasing when a patch exists but is unreachable is "patched in X,
capped by <parent>'s pin" — not "no fix available". The distinction changes the
re-check plan: one clears on a parent bump, the other can't clear at all.

**"Genuinely unpatched" expires. Re-verify it every sweep, don't inherit it.**
A no-patch verdict is a statement about the registry on the day it was written,
and the registry moves. Two of these went stale inside two weeks:

| Package | Recorded as | When | What was true at the next sweep |
| --- | --- | --- | --- |
| `image-size` | "genuinely unpatched — 2.0.2 is newest and is itself in the `<=2.0.2` range" | 2026-09-09 | 2.0.3 and 2.0.4 published. Now *capped* by `metro`'s `^1.0.2`, which clears on a metro major |
| `vitest` | "the registry jumped 4.1.8 → 5.0.0-beta directly, no 4.1.11 patch was ever published" | 2026-09-15 | 4.1.11 published, inside the existing `^4.1.0` — the fix was semver-reachable and got taken on 2026-09-21 |

So: re-run `npm view <pkg> version` against every package the log calls
unpatched, every sweep. It is one cheap call per package, and getting it wrong
writes a confidently false disposition that nobody re-examines — the whole
failure mode this section exists to prevent. Carrying a stale "no fix
available" forward is worse than re-deriving it, because it also suppresses
the safe pass that would have taken the fix.

### 1b. Dependabot alerts

```bash
gh api "repos/<github-repo>/dependabot/alerts?per_page=100" --paginate \
  -q '.[] | select(.state=="open") | {number, severity: .security_advisory.severity, package: .dependency.package.name, ecosystem: .dependency.package.ecosystem, scope: .dependency.scope, summary: .security_advisory.summary}'
```

Cross-reference with npm audit results to avoid duplicates.

**Dependabot's `scope` field is not trustworthy for this decision.** It reflects
lockfile position, not what ships in the artifact. Nearly every alert across
these three apps reports `scope=runtime` while actually being build tooling.
Classify from the dependency path instead — `npm explain <pkg>` — not the label.

### 1b-i. Runtime vs build-time: resolve by path, not by tree root

This is the primary triage axis, and the naive test ("is the root in
`dependencies`?") gets it wrong constantly, because `expo` and `react-native`
are runtime deps that drag in large CLI toolchains.

Treat as **build-time** regardless of which root pulls them in:
`@expo/cli`, `@expo/prebuild-config`, `@expo/config-plugins`, `@expo/image-utils`,
`@react-native-community/cli-*`, `@react-native/dev-middleware`, Metro, `xcode`,
`glob`/`minimatch`/`brace-expansion`, jest, eslint, detox, babel plugins,
`@vercel/build-utils` and `@vercel/python-analysis` (Vercel's deploy adapter —
it runs in Vercel's build infra, not in the deployed function).

Treat as **runtime** when the vulnerable package is reached by app/server code:
anything imported from `mobile/src/**` or `backend/api/**` and `backend/sdk/**`.

When unsure, `npm explain <pkg>` and read the actual chain, then grep the source
for an import. A package can be declared in `dependencies` and still be dead
weight — check before assuming it's runtime.

## Step 2: Classify each finding

Per the `security-triage.md` standard, classify into one of four buckets:

### 2a. RUNTIME + PATCH AVAILABLE + SEMVER-COMPATIBLE → auto-fix

These are safe to fix automatically:

1. **Capture a baseline FIRST** — run the test suite before touching anything,
   on the same branch you'll be committing to. Without it you can't tell a
   fix-caused failure from a pre-existing one. (mood-layer's suite also fails
   spuriously on the very first run after a cold `npm install`; run it twice
   before believing a red result.)
2. `npm audit fix` (no `--force`) — semver-compatible, lockfile-only
3. **"0 changes" from `npm audit fix` is NOT proof that nothing is reachable.**
   Re-resolve the lockfile against the unchanged manifest as a second, cheap
   check, and re-audit:

   ```bash
   npm install --package-lock-only   # manifest untouched; lockfile re-resolved
   npm audit --json
   ```

   `npm audit fix` cannot move a **peer-pinned pair**. On alate `backend/`,
   `@vitest/coverage-v8@4.1.8` peer-pins `vitest` to exactly `4.1.8`, so
   neither package could move alone and the safe pass reported zero changes —
   the identical output it gives when a fix genuinely does not exist. That
   ambiguity is what put a false "no patch was ever published" line in the
   disposition log on 2026-09-15. The re-resolve moved both to 4.1.11 and the
   fix shipped on 2026-09-21.

   **The plain re-resolve is the weaker check.** On 2026-11-09 it moved nothing
   in six of seven package roots, while a **targeted update per vulnerable
   package** found real fixes (badige `semver`, `joi`, `node-forge`,
   `fast-uri`; alate `minimatch`; litmus `undici`, `ip-address`). Run both,
   targeted second, in a scratch copy of `package.json` + `package-lock.json`
   so the checkout is untouched:

   ```bash
   for p in <each package with an object in via>; do
     npm update "$p" --package-lock-only --no-save --ignore-scripts
   done
   npm audit --json
   ```

   It is slow (about 10 minutes across seven roots) — run it in the background.
   Read the version diff: a fix that drags a transitive across a major (alate
   `minimatch` 9→11 pulling `brace-expansion` 2→5) is not a safe-pass fix;
   route it to 2c/2b. Then re-apply only the accepted updates in the real
   worktree.

   Run it against **every** package root, not just the ones that look
   promising. When it finds nothing, that is worth saying: the "capped"
   verdicts then rest on two independent checks instead of one.

   Read the resulting diff before believing it — a re-resolve is wider than a
   targeted fix, and two things routinely ride along:

   - **Dedupes, which are not upgrades.** If the re-resolve drops a
     finding while changing zero package *versions*, it collapsed a duplicate
     nested tree rather than patching anything. Worth taking, but say so —
     and weigh it against the cost of verifying it. (litmus, 2026-09-21: 30
     nested entries dropped, one dev-only moderate off the audit, declined
     because that repo has no test suite and no `node_modules` to verify
     against.)
   - **Optional platform packages.** Prefer `npm install --package-lock-only`
     over `npm update <pkg>`: on a Windows host, `npm update` dropped
     `@img/sharp-linux-x64` — declared in alate `backend/`'s
     `optionalDependencies` for the Vercel Linux runtime — straight out of the
     lockfile. Always diff `packages[""]` against `package.json` before
     committing.
4. **Confirm `package.json` was NOT modified** — `git status` should show only
   `package-lock.json`. If a manifest changed, the fix bumped a direct
   dependency; that's out of scope for the safe pass, revert and route to 2b.
   Note `npm install <pkg>@<version>` **always** writes the manifest, even
   with the version already inside the declared range — which is why the
   re-resolve above is the right tool, not a targeted install.
5. **Run `npm ci` and confirm it succeeds.** `npm audit fix` can leave the
   lockfile internally inconsistent (seen on alate `backend/`: optional
   `@emnapi/*` platform packages left unsatisfiable). CI uses `npm ci`, so a
   lockfile that only works with `npm install` is a broken build. If it fails,
   run `npm install` to reconcile, then re-verify.
6. Run the full test suite: `npx jest --no-coverage` (and `npx tsc --noEmit` if
   TypeScript). Compare against the step-1 baseline.
7. If tests pass:
   - Create branch: `security-sweep/<app>-deps-<date>`
   - Commit with message: `fix(deps): patch <package> — <CVE or advisory ID>`
   - Open PR with labels: `security-sweep`, `auto-generated`
   - Wait for CI first, as its own step — the confidence command does not wait,
     and a check still running makes it refuse:
     `node "${CLAUDE_PLUGIN_ROOT}/tools/checks-gate/cli.js" --repo Tessellate-Studio/<repo> --pr <n>`.
     Any exit but `0` → leave the PR open and report its `RESULT:` line.
   - Then merge through the confidence command — the only automated merge route:
     `node "${CLAUDE_PLUGIN_ROOT}/tools/safe-merge/cli.js" --repo Tessellate-Studio/<repo> --pr <n> --source security-sweep --what "patch <package> — <CVE or advisory ID>"`.
     It reads CI once and refuses on anything not green, refuses unless the change is **lockfile-only**, checks
     the 14-day revert cooldown and open device tests, and writes the
     auto-ship-log row itself; `--declare` is not needed for this source.
     Exit `0` merged · `10` refused — leave the PR open, label it
     `needs-input`, and name the failed condition in the summary · `11`
     merged but the log row failed — add it by hand. Gate on its own exit
     status, never through a pipe. **Never `--auto`, and never a bare
     `gh pr merge`**: this runs unattended, and an unreviewed dependency bump <!-- porcelain-ok: prohibition -->
     is how alate#203 took `/api/ai` down. (Routed here 2026-09-10, forge#86 —
     it used to merge on the gated watch, which waited for CI but skipped the
     cooldown, the device check and the ledger.) See
     `${CLAUDE_PLUGIN_ROOT}/standards/workflows.md` → "Merge on green".
8. If tests regress vs baseline: **discard the lockfile change** (`git checkout
-- package-lock.json`) and route to 2b. Do not ship a red suite to patch a
   build-time-only finding — that trade is never worth it.

**Heredocs:** this environment's Bash tool is POSIX sh, not PowerShell. Use
`<<'EOF'`, never `@'...'@` — the latter silently prepends a literal `@` to the
commit message.

### 2b. RUNTIME + PATCH REQUIRES MAJOR BUMP → tracked issue

These can't be auto-fixed safely:

1. Open a GitHub issue in the **app repo** (not litmus):
   - Title: `[security-sweep] Upgrade <package> to <version> — <severity> vuln`
   - Body: advisory details, what breaks on upgrade, suggested migration path
   - Labels: `security` plus **exactly one P label**, from the table below,
     all in the create call. No `needs-triage`: the sweep has already
     triaged it.

   | Finding | P label |
   |---|---|
   | Runtime-reachable, **high or critical** | `P1` |
   | Runtime-reachable, moderate or low | `P2` |
   | Build-time only (a 2d fix routed here because it broke the suite) | `P3` |

   Work items are GitHub issues labelled `P0`–`P3`, and roadmap-pulse ranks
   them by that label (`${CLAUDE_PLUGIN_ROOT}/standards/workflows.md` → "Work
   items are GitHub issues"). An issue filed with no P label reads as
   untriaged in every weekly lint. Before creating, list the repo's open
   issues (`gh api -X GET --paginate repos/<repo>/issues -f state=open -f per_page=100 --jq '.[] | select(.pull_request | not) | {number, title}'`)
   and comment on a matching one instead of filing a second. Never use the
   search API for this check, because its index lags by minutes.
   File it with `wi new` (it lists first, and requires the P label and, in
   alate and loom, the area): a raw create without them is refused
   (`standards/workflows.md` → "Filing an issue").
2. Send a push notification if severity is HIGH or CRITICAL:
   `"Security: <severity> vuln in <package> (<repo>) requires major upgrade. Issue filed — <1-2 sentence what's at risk>."`

### 2c. BUILD-TIME-ONLY + NOT REACHABLE → accepted residual

These run only on dev/build machines, not in the shipped binary:

1. Log as accepted-residual in the app's disposition log:
   ```
   | <date> | <package> | <severity> | <advisory-id> | Accepted: build-time-only. <1-line reason, incl. whether a patch exists but is capped> |
   ```
2. **Dismiss the Dependabot alert** — see Step 2e. An accepted residual that
   stays open forever is what turns the alert list into noise nobody reads.
3. No PR, no issue, no notification beyond that.

### 2d. BUILD-TIME-ONLY + PATCH AVAILABLE → auto-fix (lower priority)

Same flow as 2a but with lower urgency label:

- Labels: `security-sweep`, `auto-generated`, `build-time`
- No push notification regardless of severity

### 2e. Close the loop — dismiss alerts you accepted

Triage is only finished when the alert list reflects the decision. Every finding
classified **2c (accepted residual)** must be dismissed on GitHub, with the
reasoning attached. Otherwise accepted alerts accumulate indefinitely and the
next sweep re-triages the same things.

```bash
gh api -X PATCH repos/Tessellate-Studio/<repo>/dependabot/alerts/<n> \
  -f state=dismissed \
  -f dismissed_reason=<reason> \
  -f dismissed_comment="<why, in one or two sentences>"
```

Valid `dismissed_reason` values, and when each applies here:

| Reason           | Use for                                                                                                                                               |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tolerable_risk` | Build-time tooling — the code runs, but only on a dev machine or build runner, never in the shipped artifact. This is the default for this ecosystem. |
| `not_used`       | The vulnerable code path is genuinely never invoked (e.g. an iOS-only plist parser in an Android-only project).                                       |
| `fix_started`    | A tracked issue or PR exists and is the agreed path.                                                                                                  |
| `inaccurate`     | The advisory doesn't apply to how the package is used here.                                                                                           |
| `no_bandwidth`   | Avoid — it records nothing useful for the next sweep.                                                                                                 |

**Never dismiss:**

- Anything runtime-reachable, whatever the severity.
- Anything with a **reachable** fix that was merely deferred — that belongs in a
  2b tracked issue and the alert stays OPEN so it isn't forgotten. (Example:
  mood-layer's `brace-expansion` GHSA-3jxr-9vmj-r5cp is fixable by the safe
  pass; the fix was deferred only because it breaks the RN jest environment. It
  stays open, tracked in an issue.)
- Anything you haven't personally traced with `npm explain`.

The dismissal comment is part of the audit trail — write it so the next sweep
(or a human six months out) can tell why without re-deriving it. State the
dependency path and whether a patch exists but is capped.

Dismissing requires the `security_events` scope on the `gh` token. If the API
returns 403, do NOT skip the step silently — log the accepted residuals in the
disposition log as normal, and report at the end that dismissal needs a token
with `security_events` before it can run.

## Step 3: Critical/high runtime with no patch — immediate escalation

If npm audit reports a **critical or high severity** vulnerability in a **runtime dependency** with **no patch available**:

1. Open a GitHub issue in the app repo immediately:
   - Title: `[URGENT] [security-sweep] <severity> vuln in <package> — no patch available`
   - Body: full advisory, what's at risk, workaround options if any, alternative packages
   - Labels: `security`, `urgent`, `P1` (a runtime-reachable high/critical
     finding, per the 2b table)
2. Send a push notification:
   `"URGENT: <severity> runtime vuln in <package> (<repo>) — no patch exists. <1-2 sentence what's exposed and what the workaround options are>."`

These can't wait for the bi-weekly cycle — the notification ensures the user sees it.

## Step 3.5: Claim the tracked issues you pick up

A sweep that only _files_ issues has nothing to claim — filing is not working.
But the moment this sweep starts actually fixing an issue that already exists
(a tracked vuln from a prior cycle, an open Dependabot alert someone else may
also be on), claim it first: `wip claim <repo>#<n>` (`wip` not found → run `node "${CLAUDE_PLUGIN_ROOT}/tools/work-claim/cli.js"` with the same arguments; a claim that fails is reported to the user, never skipped), and
`wip release <repo>#<n>` when the PR is open or the finding is dismissed. Held
by a live session → leave it and note it in the disposition table rather than
opening a second bump PR against the same package. Full rule:
[`workflows.md` → "Work claims"](${CLAUDE_PLUGIN_ROOT}/standards/workflows.md).

## Step 4: Update disposition logs

Each app already has a log — **use the existing file and its conventions, don't
create a parallel one**:

| App        | Disposition log                                                                                                                        |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| alate      | `docs/DEPENDENCY_ALERTS.md` (**not** `docs/SECURITY.md`, which doesn't exist there; `backend/SECURITY.md` is architecture, not alerts) |
| badige     | `docs/SECURITY.md`                                                                                                                     |
| mood-layer | `docs/SECURITY.md`                                                                                                                     |

Read the existing file before writing. These logs carry prior triage decisions
with real reasoning — check whether a finding is already dispositioned and say
"unchanged from <date>" rather than re-deriving or contradicting it.

**Fold the log entry into the fix PR — never open a separate docs-only PR.**
The dated entry is committed on the same branch as the lockfile fix (a second
commit is fine) and ships and merges with it. A docs-only PR has no gate that
merges it: `safe-merge` is built for lockfile fixes, so docs PRs sat open and
green for a week (2026-11-02 → 11-09) and the log on the default branch lagged
the sweep. `safe-merge` accepts a lockfile + `docs/` diff (badige#117).

- **App with a fix PR:** add the entry on that branch before opening the PR.
- **App with no fix this run:** add an "unchanged from <date>" entry only when
  something moved (a verdict expired, an alert cleared, a new advisory). If
  nothing changed, no entry and no PR — silence is correct. When an entry *is*
  warranted with no fix PR, open one docs-only PR and merge it in the same run
  through forge-merge, `node "${CLAUDE_PLUGIN_ROOT}/tools/merge/cli.js" --repo <owner/repo> --pr <pr>`
  (squash by default), run from an up-to-date, clean `master` checkout of that
  repo (alate retired its `merge-on-green.sh` on 2026-12-03, alate#2175).
  Do not leave it open for a later run.
- Before finishing, `gh api --paginate "repos/<owner/repo>/pulls?state=open&per_page=100" --jq '.[] | select(.head.ref | test("security-sweep")) | .number'`
  must show nothing this sweep opened.

Update each with dated entries:

```markdown
## Security sweep — <date>

### Fixed

| Package   | Severity   | Advisory | PR   |
| --------- | ---------- | -------- | ---- |
| <package> | <severity> | <id>     | #<n> |

### Needs upgrade (tracked)

| Package   | Severity   | Advisory | Issue | Current → Required     |
| --------- | ---------- | -------- | ----- | ---------------------- |
| <package> | <severity> | <id>     | #<n>  | <current> → <required> |

### Accepted residual

| Package   | Severity   | Advisory | Reason   |
| --------- | ---------- | -------- | -------- |
| <package> | <severity> | <id>     | <reason> |
```

If `docs/SECURITY.md` doesn't exist, create it with a header explaining its purpose.

## Step 5: Cross-repo summary

Print a concise summary across all apps:

```
## Security sweep — <date>

| App | Vulns found | Auto-fixed | Needs upgrade | Accepted | Critical/no-patch |
|---|---|---|---|---|---|
| alate | <n> | <n> (PRs: ...) | <n> (Issues: ...) | <n> | <n> |
| badige | ... | ... | ... | ... | ... |
| mood-layer | ... | ... | ... | ... | ... |
```

For each auto-fixed PR: 1-line summary with link.
For each tracked issue: 1-line summary with link + **inline explanation of what upgrade is needed and what might break**.
For critical/no-patch: 1-line summary with link + **inline explanation of what's at risk**.

If all apps are clean: `"No open vulnerabilities — clean sweep."`

## Step 6: Clean up the branches this sweep created

A sweep that leaves its branches behind is a sweep that quietly litters four
repos every fortnight. By 2026-08-03 there were **13 stale `security-sweep/*`
branches** across the five repos, the oldest from 2026-07-28 — none of them
deleted, because `delete_branch_on_merge` was `false` everywhere. Do both
halves below; the setting prevents the next mess, the sweep only cleans its own.

### 6a. Make sure the repo deletes merged branches for you

Check once per repo per sweep — it's one call and it is the fix that lasts:

```bash
gh api repos/Tessellate-Studio/<repo> -q '.delete_branch_on_merge'
```

If `false`, turn it on (this is a repo settings change — it is in scope for the
sweep because the sweep is what creates the branches):

```bash
gh api -X PATCH repos/Tessellate-Studio/<repo> -F delete_branch_on_merge=true
```

With this on, GitHub deletes the remote branch the moment the PR squash-merges
and later sweeps need no remote cleanup at all.

### 6b. Delete the local branch — GitHub can't do this half

`delete_branch_on_merge` only touches the remote. The local branch in the
checkout survives, and so does its now-dangling remote-tracking ref.

**Verify the PR actually merged before deleting anything.** Never infer it from
the branch being "old":

```bash
gh api "repos/Tessellate-Studio/<repo>/pulls?state=all&head=Tessellate-Studio:<branch>" \
  --jq '.[0] | if .merged_at then "MERGED" else (.state | ascii_upcase) end'
```

Only when that prints `MERGED`:

```bash
git -C <checkout> remote prune origin
git -C <checkout> branch -D <branch>
```

**`-D` is required, and that is expected — not a warning sign.** These PRs are
squash-merged, so the branch tip is never an ancestor of the default branch
(`gh api .../compare/<default>...<branch>` reports `ahead_by=1` even though the
content is fully merged). `git branch -d` will always refuse. The merged-PR
check above is what makes `-D` safe; without it, `-D` is a data-loss risk.

Do this only for branches **this sweep created**. If you find older
`security-sweep/*` branches from previous runs, they are safe to clean the same
way — merged-PR check first, every time — but say so in the summary rather than
deleting them silently.

### 6c. Then restore the checkout

Delete the branches first, restore last — you cannot delete the branch you are
standing on. Return each checkout to the branch (or detached commit) you found
it on, and record that ref at the very start of the sweep
(`git rev-parse --abbrev-ref HEAD`, plus `git rev-parse HEAD` when it is
detached) because you cannot recover it afterwards.

> **Watch for the base moving under you.** `git checkout -b <branch>
origin/master` pins the branch to whatever `origin/master` was _at that
> moment_. On a long sweep another automation can advance the default branch,
> and a later `git fetch` will not move your branch. On 2026-08-03 this put a
> loom commit on a branch created from a two-day-old base while the real work
> sat on local `main`. Before opening the PR, confirm the branch actually
> contains your commit (`git log --oneline -1 <branch>`) and that the PR's file
> list matches what you intended (`gh api --paginate "repos/<owner/repo>/pulls/<n>/files?per_page=100" --jq '.[].filename'`). If the base
> drifted, fast-forward the branch onto your commit rather than force-resetting
> it.

## CRITICAL RULES

- NEVER `npm audit fix --force` — it can bump react-native to a new major and break the native build
- NEVER suppress or silence a vulnerability finding without logging it. Dismissing an alert per Step 2e **with a written reason** is not suppression; dismissing one you haven't traced is
- NEVER dismiss a runtime-reachable alert, or one whose fix is reachable and merely deferred
- NEVER commit secrets, env values, or API keys
- NEVER include unrelated uncommitted files in a sweep commit — check `git status` before staging
- Always capture a test baseline BEFORE fixing, and verify `npm ci` after
- Runtime vs build-time classification is the primary triage axis — resolve it with `npm explain`, not with Dependabot's `scope` label
- Verify "no patch exists" with `npm view <pkg> version` before ever writing it down
- Count distinct advisories (objects in `via`), not npm's headline number
- The disposition log is mandatory — it's the audit trail. Use each app's existing file
- Every auto-merge goes through safe-merge, which writes the auto-ship log row — on exit `1`, read the PR's state before retrying (the merge may have landed); on exit `11`, add the row by hand
- When in doubt about classification, route to 2b (tracked issue) — false negatives are worse than false positives
- Clean up every branch this sweep created (Step 6) — and NEVER `git branch -D` one without first confirming its PR reads `MERGED`
- Restore each checkout to the branch you found it on when the sweep finishes

---

**Report markers.** Start each finding line in the final report with one marker from the fixed legend in `standards/workflows.md` → "Summary markers" (👀 needs the owner · ⚠️ against a recommendation · ✅ done · 💡 idea · ℹ️ info · 🟣 decision recorded · 🟡 watching · 💤 nothing to do · 🚨 urgent/failed · 🐛 bug). No other markers. A bug-fix report's first line starts with 🐛 and says what was broken for the user (same section → "Say it is a bug, up front").
