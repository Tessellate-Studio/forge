# Platform anti-patterns (app-agnostic)

The cross-app build guardrails every Tessellate app inherits via the `forge`
plugin. Each rule is one crisp directive + why + a one-line precedent — read
before building. App-specific anti-patterns stay in each app's own
`memory/project_anti_patterns.md`; these are the shared ones. (Deliberately not
a count — it said "the shared twelve" while the file held seventeen rules. A
number here goes stale on the next promotion and nothing fails to say so.)

Stable titles, not integers (integers collide across apps). The parenthetical is
the original alate AP number for traceability.

## Narrative here, thresholds + enforcement in code-standards (single source of truth)

This doc is the **human/agent-facing narrative** — *why* each rule exists and how
to apply it. The **enforceable numbers** (test-coverage %, WCAG level,
secret/vuln/perf checks) live once in **code-standards** — its
`templates/profiles/*.bp-config.yml` and `lib/standards/` — and are enforced
deterministically in CI by `standards inspect` (the `code-inspection.yml` gate).
To change a threshold, change it in code-standards (one place); don't restate
numbers here, so the two can't drift. Rules marked **[enforced]** below have a
deterministic check; the rest are agent-judgment.

---

## TDD-first for data-flow changes (was #7)

Any change to a data pipeline (scrape / enrich / fit-check) or to a
legal/trust-sensitive flow (blocklist, age-gate, deletion) **starts with a
failing test**. Backend = vitest, mobile = jest.
**Why:** these flows have legal/audit implications; the test is the canary
against a silent regression.

## A test timeout fires where the test YIELDS, not where the time is SPENT — and never raise the timeout

**A per-test timeout can only fire where the test hands control back to the
runtime.** Synchronous work — module load, a cold `render`, the first
`fireEvent.changeText`, any `execSync`/`*Sync` call — blocks the very timer
that would kill it, so wall-clock is not the risk metric. Measured: tests with
no `await` at all passed at 14,405 ms and at **50,723 ms** under a 5,000 ms
budget, while an *awaiting* test in the same file died at 12,647 ms. **The
flaky test is rarely the slow one; it is the awaiting one.**

Yielding is necessary but not sufficient — the yield must reach the event loop's
**timer phase**. `waitFor` polls on real interval timers, so it reliably gets
there; a microtask-only `act(async () => {})` settle usually does not (an
awaiting `act()` test passed at 15,562 ms). So the `await` you are looking at is
where the bill is *presented*, and very often not where it was *incurred*. **Do
not start by rewriting it.**

### Diagnose in this order

1. **Time each step, not the test.** One `Date.now()` around each line names the
   culprit in a single run. Test-level duration only gives you the total, and
   the reported frame is just whichever call yielded first — routinely an
   innocent one. *Precedent: a 5,000 ms budget blown by 13,021 ms of
   `execSync('npm audit')` — reported against a 59 ms `generateDocs` two calls
   downstream. The audit could not even succeed (no lockfile → `ENOLOCK`), so the
   fix was to delete the work, not defer it.*
2. **Then ask: expensive, or expensive *once*?** Repeat the same step three
   times in one test. A per-call cost needs optimising; a first-call cost needs
   *relocating* — opposite fixes. This is the step that gets skipped.
3. **Fix it where it belongs.** One-time costs (first render of a screen, first
   render of a component only one branch mounts, first use of a lazily
   initialised module) go in `beforeAll` with an **explicit hook timeout** —
   hooks share the same default the cost overruns, so the override is
   load-bearing, not decoration. Per-call costs get optimised instead.

### Then apply these

- **When the awaited work is a mocked immediately-resolved promise, `waitFor`
  buys nothing but exposure.** Settle it inside `act()` and assert
  synchronously. Check the mock first — a `waitFor` over a genuinely deferred or
  never-resolving promise must stay.
- **Fire an async handler inside the act scope**, not before it:
  `await act(async () => { fireEvent.press(…) })`. `fireEvent`'s own `act()`
  covers only the synchronous part of the handler; post-`await` `setState` lands
  outside it.
- **Never raise the timeout.** It re-prices the symptom and leaves the
  load-scaling intact. *Precedent: one such raise (5 s → 15 s) bought 3× while
  machine load ate 20×; the next failure was 19,111 ms — over the raised ceiling
  too.*
- **Verify cold, and in the full file.** A warm jest transform cache hides this
  class completely: one file was green across three full runs and failed **2 of
  3** with `npx jest --clearCache` first (21,885 ms / 5,831 ms), the passing run
  clearing the budget by 543 ms. A solo repro of the failing test is a *different
  program* and will lie to you — one such test measured alone reported `render`
  4,938 ms / `changeText` 3,073 ms; in its real file those were 11 ms and
  5,553 ms. A green warm run is not evidence a timeout flake is fixed — which is
  exactly how one such "fix" shipped incomplete and its file still failed cold
  afterwards.
- **Watch for the test that escapes.** A synchronous test never yields, so it can
  absorb seconds invisibly and always pass; the bill then lands on the first
  *awaiting* test, which looks like the broken one. Deliberately parking cost in a
  synchronous test therefore "works", but it is order-dependent and stops working
  silently the moment someone adds an awaiting test above it — prefer `beforeAll`.

**Why:** every symptom points at the wrong test. The slowest test is the safest
one, the failure is non-deterministic and machine-dependent, and React emits
**zero** "not wrapped in act" warnings — so the act-warning theory is not the
mechanism. This class produced five regressions across four files and roughly
eight PRs on one app, and several of those PRs each moved a real cost without
fixing the flake, because timing was read at test granularity — where the bill
lands — instead of step granularity, where it is incurred. It also stops being a
CI-only nuisance once a pre-push hook runs the suite: then it blocks pushes.
*Precedents: three regression rows (alate 63, 2026-07-26a, 2026-07-26b) before
the pattern was named, the third found only by inspecting the structural twin of
the second, already failing; `FitResultErrorCard` — three PRs targeted an
`await act` costing **14 ms** while a single `changeText` cost **5,553 ms**; and
`ShareMeasurementsScreen` — a first render (~3.1 s) plus the first render of the
`ActivityIndicator` a button swaps in while busy (~2.2 s), both billed to
whichever test awaited first. 12,275–15,242 ms → 49 ms once paid in `beforeAll`.*

## A re-export from a hub module turns "one value" into "the whole graph"

**A module that imports the world makes every one of its exports expensive to
import — including the ones it merely re-exports from somewhere cheap.** The
callsite gives no hint: `import { tabPillScrollClearance } from '../navigation/AppNavigator'`
reads exactly like any other import while pulling eleven screens plus
`native-stack` and `bottom-tabs`.

The multiplier is jest: **each test file gets a fresh module registry**, so the
graph is rebuilt per file, not once per run. *"Every single test file constructs
the module graph from scratch and has to pay for that cost"* — a 6 s graph across
100 test files burns 10 minutes doing no testing
([marvinh.dev](https://marvinh.dev/blog/speeding-up-javascript-ecosystem-part-7/)).

Measured on one app, cold, per test file:

| suite | modules loaded | module-load cost removed |
|---|---|---|
| `navigator.avatarGate.test.ts` | 803 → **25** | 94 % |
| `HomeScreen.test.tsx` | 741 → **120** | 82 % |
| `screenSmoke.test.tsx` | 663 → **409** | 30 % |

The `navigator.avatarGate` case wanted **four lines of pure logic**
(`return avatar ? 'Main' : 'AvatarSetup'`) and loaded 778 modules to reach them.

So:

- **`import type` is load-bearing, not style.** Babel elides an import whose
  specifiers are all used as types, so one keyword is the entire difference
  between a free import and a 600-module one. Mark type-only imports explicitly;
  do not leave it to inference that the next edit can silently break.
- **Put the leaf where it belongs, and do not re-export it from the hub.** A
  re-export "for convenience" is exactly the mechanism. If a constant lives in
  the component that defines it, import it from there.
- **Auditing direct importers does not predict breakage.** The real consumer can
  be a *sibling package* reached transitively. *Precedent: an audit of every
  direct importer passed, and two suites still failed with
  `(0 , _native.createScreenFactory) is not a function` — because a screen pulled
  the navigator, the navigator pulled `native-stack`, and `native-stack` consumes
  `@react-navigation/native`'s internals.*
- **CI will not catch this.** All 824 tests stayed green through every instance
  above. Guard it with a lint rule — `@typescript-eslint/no-restricted-imports`
  with `allowTypeImports: true` names hub modules and permits types while
  erroring on value imports.

**Why:** it is invisible, it compounds per test file, and nothing goes red.
Atlassian removed barrel files across 90,000+ files for **~50 % faster unit
tests** (up to 10× on some packages) and **75 % fewer build minutes**
([atlassian.com](https://www.atlassian.com/blog/atlassian-engineering/faster-builds-when-removing-barrel-files));
Next.js ships `optimizePackageImports` to rewrite these imports automatically,
worth 15–70 % on dev builds
([vercel.com](https://vercel.com/blog/how-we-optimized-package-imports-in-next-js)).
*Precedent: four instances in four days on one app — and one of them had a
correct example (`AccountScreen` importing the same constant from the leaf)
sitting in the same codebase, and was still missed in review.* Full decision:
`memory/decisions/rfd-002-module-graph-cost-as-a-platform-rule.md`.

## No hardcoded colours, fonts, or alpha values (was #10)

Every colour, font family, and alpha tint comes from a theme token
(`constants/theme.ts`), never an inline literal (`'#7a3a3a'`, `'rgba(...)'`,
`fontFamily: 'serif'`). Need a value the tokens don't expose? Add the token
first, then use it.
**Why:** one source of truth for the palette; a hardcoded literal is design
drift compounding. *Precedent: a clay-red destructive button copied as "the
pattern" before the clash was caught.*
**Exceptions:** pure white/black/`transparent`, monochrome alphas over full-bleed
imagery, SVG/canvas art values, and `theme.ts` itself.

## No React hook below a conditional return (was #11)

Every hook is called in the same order on every render. No `use*()` below an
`if (x) return <Y/>` guard — early returns come AFTER all hooks. Bail out inside
the hook callback, not by skipping the hook.
**Why:** React tracks hooks by call order. A hook-count change **white-screens
release builds silently** (no log, no error boundary). *Precedent: a `useEffect`
below an age-gate early return blanked the whole app on "I'm 16 or older".*

## Don't guess a custom font's family name; single-weight = the weight it ships (was #12)

The `useFonts` key AND `fontFamily:` must be the ttf's **Family Name (NameID 1
from the `name` table)** — parse it, don't guess the basename/alias/PostScript
name. A single-weight font must be used at its shipped weight only
(`fontWeight: '400'`); never request a bold it doesn't have.
**Why:** mismatches fail silently → system fallback (e.g. Noto Serif Bold), wrong
glyphs, no warning. *Precedent: 3 build cycles chasing `'ViaodaLibre'` vs the
correct `'Viaoda Libre'`.*

## Comment the *why* of load-bearing code (was #15)

When code embodies a non-obvious decision — a resilience step, workaround,
ordering constraint, "looks removable but isn't" — write a short comment stating
WHY it exists and what breaks if removed.
**Why:** un-explained code gets "cleaned up" / "paused to cut cost" by the next
reader (future you, a teammate, an agent). *Precedent: an AI enrich step that was
actually a resilience fallback got paused for cost; restored same day with a "do
not silence" comment.*

## Diagnose from the authoritative source, not an inferred proxy (was #16)

When a fix hinges on a fact — what a library actually does, what string got
inlined, which config the platform reads — confirm it against the ground-truth
source (read `node_modules/<pkg>` source, the `.env`, the live request) before
writing the fix. Not convention, not the docs, not an error message's wording.
**Why:** ground truth is one `Read`/`grep` away; a wrong inference costs a full
build→deploy→test cycle. *Precedent: inferred an OAuth redirect scheme from
convention, shipped it, failed — the package source plainly showed the real
value.* (Fixes-half of the authoritative-claims standard.)

## A cause is a controlled comparison, not a correlated observation

Before you record a root cause — in a regression log, an alert string, a PR
body — you must have changed ONE variable, held the rest, and seen the result
move. If the fault might be non-deterministic, run the trial SEVERAL times and
count; a single green run proves nothing against a coin flip. When you cannot
meet that bar, write "cause not established" and list what is ruled out.
**Why:** a wrong cause is worse than no cause — it is copied into alerts, logs
and follow-up PRs, and every reader it reaches re-derives the same dead end
with more confidence than the last. The tell is a long-unsolved bug that
appears fixed on the FIRST try. *Precedent: loom's admin 508 (2026-09) — six
causes recorded as fact, all six disproven, each from one post-change probe
against a fault that turned out to be non-deterministic; two CI deploys with
identical config landed on 404 and 508. One wrong entry was propagated into a
production alert hours after it had been disproven.*

## A monitor must be proven to go RED, not merely green today

When you add or change a check, verify it fails against a known-bad state —
point it at the broken thing, or assert the discriminating signal — before
trusting it. Ask specifically: is this assertion still true in the failure I am
watching for? **Why:** a check that cannot fail is worse than no check; it
reads as coverage and trains everyone to ignore the alert. Prerendered/cached
paths and "did it respond at all" probes are the usual offenders — they pass on
exactly the broken deployment. Skips count too: a check gated on a missing
secret must FAIL, not warn, or a half-blind monitor reports healthy.
*Precedent: loom (2026-09) — three of ~six probes could not detect their own
target. One queried `shop=` where the endpoint reads `domain=`, returning 400
on every run since it shipped and concealing a live data outage; one asserted a
prerendered path that returns 200 on the very deployment it was added to catch;
and a missing secret silently disabled three checks while the run reported OK.*

Replacing one tool or service with another is the same test at a larger scale:
it must first be worth doing (a named cost or pain it removes), then the
replacement is proven live and shadowed for 3 clean builds before the old
one is removed ([`workflows.md`](./workflows.md) → "Replace, prove, shadow,
then remove").

## A failed step is a finding, not a reason to stop probing

When a verification has several steps, run every step still reachable after
one fails, and record each step's own outcome — a step nobody ran reads as
*not run*, never as covered. Stop only when the rest are genuinely blocked
(the screen is unreachable, the app won't launch), and say so per step.
**Why:** steps are usually independent probes of the same change, so "don't
compound on a failed precondition" throws away coverage that was free — and a
single ❌ on the item hides that the other steps were never looked at.
*Precedent: alate #562 (2026-09-07) — step 1 of five failed, the drain
stopped, and step 2 would have shown that every swipe on that screen
hard-crashed the app. It had done so for four days, and that item was the only
scheduled thing that would ever swipe it (forge #100).* Rule:
[`workflows.md`](./workflows.md) → "Device-test queue" (steps are independent
unless one says `DEPENDS:`).

## Establish severity at the user's entry point, not the component you are debugging

Before calling anything an outage, identify where users actually enter — from
config (app manifest, DNS, the proxy's rewrite table), not from the component
in front of you — and measure there. **Why:** in any app with a proxy, CDN or
fronting layer, the debugging surface and the user surface are different
systems, and the severity that drives everyone's priorities belongs to the
second. *Precedent: loom (2026-09) — the admin 508 was reported as a two-day
production outage measured against the admin origin. The entry point was one
grep from the app manifest, and that grep is the lesson: per loom's own proxy
config, the manifest's host rewrites every non-API path through to the same
broken origin, so it did not insulate merchants from the fault. An earlier
version of this precedent called merchants unaffected — the same unmeasured
severity, pointed the other way (forge#89). Severity was never established at
the entry point in either direction; the grep is what showed it was open.*

## Size the fix to how often it really happens — no over-engineering

Before filing, building or extending a fix, state how often the defect reaches
real users: the share of real traffic, or who actually hits it. A defect seen
only on our own dev, test or seeded stores, or on a path a handful of real
users could ever take, gets a one-line mention and a recommendation (usually
"won't fix", or the smallest possible change). It does not get a P1, a chip,
or new machinery. The same test applies to review findings on a fix: when an
adversarial-review finding lands on a rare path, prefer the smallest fix or a
documented won't-fix over new layers (migrations, new stores, new abstractions,
new infrastructure). **Why:** every added layer is permanent maintenance and
review surface. A rare case that attracts review findings is how a one-line
tweak becomes a migration nobody needed. The owner wants a lean codebase, and
that call belongs to the owner, not to the momentum of a queue. *Precedent:
alate (2026-09) — a device-test drain on the team's own dev store surfaced
"stores on `<shop>.myshopify.com` are named 'Myshopify'". It was filed, fixed,
reviewed, and grew a persisted-store migration after a review finding (#1097),
then closed unmerged by the owner as "a negligible edge case": real brands
share links on their own domain. The password-protected-store guard
(#1046/#1050) drew the same "is this even a reality?" question.* Frequency is
evidence: cite where it comes from (traffic, logs, an owner report), or label
it a hypothesis, per "Speak from authority". Small is not the same as
shallow: the small fix still removes the cause, and a contained fix is labelled
as one ([`workflows.md`](./workflows.md) → "Root-cause fixes, not band-aids").

## WCAG 2.1 AA is a requirement, not a later polish pass (was #17)

Every screen ships meeting WCAG 2.1 AA: text contrast ≥4.5:1 (3:1 large),
non-text/icon contrast ≥3:1, 44×44px visible touch targets, SR role + label on
every interactive control, and motion gated on `useReducedMotion()`. A heading/
brand SVG counts as text — judge its fill against its surface.
**Why:** legal-adjacent (ADA, EN 301 549, Play Store) and a trust signal; cheap
designed-in, expensive retrofitted. *Precedent: one deferred-a11y audit surfaced
twelve failures in a single pass.* Run an accessibility review before merging a
new screen.

## CI never emits a secret; fail closed (was #19)

A CI workflow must never (a) print secret material into a build log, or (b)
substitute a hardcoded credential when a secret is missing. Missing required
secret → `exit 1` + `::error::`. Restore secrets from the store only; pass via a
step `env:` block, never inline `${{ }}` in a `run:` body.
**Why:** Action logs are world-readable the instant a repo goes public, and
visible to all collaborators meanwhile. OWASP A05. *Precedent: a keystore step's
`else` branch base64-printed a key into public logs.*

## A build that runs without being asked for

Heavy build workflows (Android APK/AAB, EAS, Gradle, Docker, emulator E2E) must
be `workflow_dispatch`-only — never `on: push`, never `schedule:`, never
auto-chained from another repo's build. Release tags are the sole exception; a
tag is the explicit request. Cheap PR gates (tests, lint, typecheck, secret scan)
stay automatic.
**Why:** included Actions minutes are one org-wide monthly pool, so an
unattended build starves every *other* repo's CI, and the outage looks like a
config bug. *Precedent: 2026-07-18 — Tessellate-Studio blew through its 2,000
included minutes and all private-repo CI stopped at once.* Full rule + the
`concurrency` / `timeout-minutes` habits that go with it:
[`workflows.md` → "CI spend"](./workflows.md).

## Speak from authority, not assumption — MOST IMPORTANT (was #20)

Every assertion/status claim cites a verified source (`file:line`, SHA, MCP tool,
CLI). Unverifiable → label it a hypothesis. If the sentence still reads true with
"probably/should be/I think" inserted, you're inferring. **A behaviour
claim — this bug is live, this path is reachable, this test exercises X — needs
a probe run, not a read**: a correct `file:line` is evidence of what the code
says, not of what it does.
**Why:** assumption-shaped answers burn the user's trust budget and trigger
re-verification / undo / fixing non-problems. See the full
[`authoritative-claims.md`](./authoritative-claims.md) standard — this is its
one-line index.

## Enriched output ships only when data flows end-to-end (was #21)

A feature that promises richer output (a warning with a cm range, a new card
field, a badge) is **not shipped** until the value renders on a real device.
Backend rule / new response field = plumbing, not the feature. Scope the PR
end-to-end (source → backend → API → mobile parser → component → pixel); don't
put `Closes #N` on the plumbing PR (use `Refs #N`), and don't close the
regression row on it.
**Why:** every layer passes its own tests while the user sees nothing because one
hop didn't pass the value through. *Precedent: a sleeve-cm warning shipped
"done" backend-only; users saw it two PRs later when the mobile wire landed.*
**Smell test:** grep the mobile code for the new field name — zero hits = not done.

## Layouts must be elastic — never assume one rendering context (was #22)

Build for narrow (Fold cover), large system font, tablet/foldable rotation, and
unbounded content length. Chip/badge strips get `flexWrap` + `flexShrink`;
control+wrappable-text rows top-align (`flex-start`), never centre; no hardcoded
absolute sizes in reflowable layouts; use `useWindowDimensions()` (never a
module-load `Dimensions.get`); don't cap font scaling — accept the larger text.
**Why:** none of this shows in the default emulator frame, so it ships green and
breaks on a real device. a11y sibling of the WCAG rule. *Precedent: currency
chips clipped on the Fold cover at large font; dock animated off-screen on tablet
rotation from a stale dimensions snapshot.*

## Isolate concurrent sessions; don't share one checkout (was #24)

When several agents can touch one working copy, hand each task to a
worktree-isolated session (the "new worktree" handoff box / `isolation:
"worktree"`) and stay SHA-explicit — verify `HEAD` before every commit/push, push
by refspec, prefer `git branch -f/-m` over checkout-then-act. A fresh worktree has
no `node_modules`: `npm ci` before committing so the local gate runs; never
junction deps into a harness-managed worktree (its cleanup can delete the main
checkout's deps).
**Why:** in a shared checkout `HEAD` moves under you between commands. *Precedent:
one session landed a commit on a stranger's PR branch, forked a branch off a stray
commit, and pushed an extra commit — three corruptions caught only by re-reading
reflog.* Operational sibling of authority-not-assumption (that's the honesty half —
verify a SHA is on the default branch before claiming shipped; this is the
don't-corrupt-the-op half). **[enforced]** `.worktrees/` ignore + the pre-commit
deps-bootstrap guard live in code-standards.

## Concurrent branches collide in content, not just in git

Worktree isolation stops branches corrupting each other's *git state*. It does
nothing about two branches editing the same *content*. Before editing a shared
planning doc (regression log, manual runbook, RELEASE doc, CHANGELOG) — or
starting a fix in an area someone else is already in — list who else is in that
file. (Work items are no longer a shared file: each is its own issue, so claim it
with `wip claim` instead. See `workflows.md` → "Work items are GitHub issues".)

```bash
for n in $(gh api 'repos/{owner}/{repo}/pulls?state=open&per_page=100' --jq '.[].number'); do
  gh api --paginate "repos/{owner}/{repo}/pulls/$n/files?per_page=100" --jq '.[].filename' \
    | grep -qx memory/project_regression_log.md && echo "#$n"
done
```

- **Commit boundaries follow the logical change, not the file type.** This is
  ordinary git hygiene and needs no special rule: one commit per coherent change.
  A doc edit that is *part of* a change — the API doc for an endpoint you just
  altered, the comment describing new behaviour, the README line your flag made
  wrong — belongs **in that commit**. Splitting it out makes the commit
  incomplete and ships a moment where the docs contradict the code. A doc edit
  that is *its own* concern — a regression-log row, a runbook status, an
  unrelated fix you want to ride along — is a separate commit, and may sit in the
  same PR.
  *(Corrected 2026-07-29. This rule twice demanded a doc/code split — first by PR,
  then by commit. Both were wrong: they made the file's type the deciding input
  instead of whether it is the same change. Under the old wording, updating a
  function and its docstring was a rule violation, which nobody was ever going to
  follow. The real lesson from the row-77 revert stands and is narrower: a
  **regression-log row is a separate concern from the fix it describes**, so it
  belongs in its own commit — not because it is a doc, but because it is a
  different change.)*
- **A tiny fix does not get its own PR** (owner, 2026-11-23: "you shouldn't be
  creating a new PR for one line, it can be tracked via commit ID and that's
  plenty too"). A tiny fix (about one line, or a few lines in one file) that you
  find during other work goes in as a **separate commit on the PR you are
  already working on**. Write the commit message so it explains the fix on its
  own. The commit ID is the record: where a record is needed (the regression-log
  row, the issue, the PR body), cite the commit ID.
  - **A separate PR only when** the fix must land on its own and sooner than the
    current PR (say why in that PR's body), or there is no current PR.
  - **`master` itself is broken and blocks your PR?** Fix it as a commit on your
    PR. When your PR merges, it is the fix for everyone. Do not open a second PR
    and chain your PR behind it.
  *Precedent: alate 2026-11-22. `master` failed `backend/api/regressionLogKeys.test.ts`
  on a duplicate regression-log row. A session opened alate#2020 for the one
  deleted line while alate#2019 was blocked on it, and the same fix then also
  went into alate#2019 (commit `b2920b5`). Two PRs, two CI runs and a chain to
  manage, for one line.*
- **If your change makes a doc claim stale, fix it in the same PR** — never leave it
  to another session that "agreed to take it". Two sessions each deferring is how a
  wrong line survives both their merges.
- **Treat a contended anchor as a shared resource.** Append-only lists where everyone
  inserts at the same point, and any hand-assigned sequential id, are claimed by
  whoever merges first — verify your claim is still free at *merge* time, not author
  time. Better: key such rows so no branch has to count: the date plus three random
  characters (`2026-12-01-k7q`). A date plus "the next free letter" (`2026-07-26a`)
  is still a counter: it only separates different days, and same-day letters
  collided five times in November 2026 (alate ADR 021).
- **Scan for duplicate work, not just conflicting edits.** Before starting, read the
  open PR titles and branch names for your *intent*, not only the paths you expect to
  touch — `gh api 'repos/{owner}/{repo}/pulls?state=open&per_page=100' --jq '.[] | "#\(.number) \(.head.ref) \(.title)"'`. Two sessions
  independently making the same change is worse than a conflict: a conflict merges,
  a duplicate throws a whole branch away, and neither session can see it until both
  already have work in flight. When dispatching parallel sessions yourself, name one
  owner per file or area up front — that is the only fix that acts *before* the
  duplicate work exists.
- **Read what LANDED on your files, not only what is open.** Open PRs miss the change
  that merged since your branch point: before editing, run
  `git fetch && git log --oneline <your base>..origin/<default> -- <files you will touch>`
  and read each hit's diff. A fix written against code that was rewritten an hour ago
  either conflicts or, worse, merges cleanly and fixes the old shape.

*Precedent for the duplicate case: PRs #379 and #380 were opened three minutes apart
with the same change (`timeout-minutes` on every CI job) by two sessions; #380 was
closed as a duplicate, and a cross-session message could not resolve it because both
branches were already written.*

*Precedent for the landed case: alate #1281 rewrote ExpandedFitAnalysis's re-check row
30 minutes after #1282 merged a fix to the same lines (2026-10-04). The follow-up fix
(#1293) was about to be written against the pre-#1281 condition until the owner asked
for a merged-PR check first.*

**Why:** both branches are isolated, green, and individually correct. The defect
exists only in their union, so nothing either session can run locally will show it.
*Precedent: in one day, four branches claimed the same four regression-log row
numbers; one PR was merged and then reverted wholesale purely to fix row ordering,
discarding a verified CI fix that had to be re-landed as a third PR; the same BACKLOG
paragraph was rewritten three times by three sessions, each correct when written and
stale within hours; and every open PR in the repo at that moment touched at least one
shared planning doc.* Content sibling of the checkout-isolation rule above — that one
is don't-corrupt-the-op, this one is don't-collide-at-merge.

## Merge on green by default; hold only on purpose — and keep held drafts fresh

A finished PR is marked ready and merged as soon as CI is green, by the agent,
without asking; a red one is fixed by the agent and merged when green (owner
decision 2026-12-05, reversing the 2026-09-11 "draft until the owner says
ready" rule, which made every build wait on a human key press). Full rule:
[`workflows.md` → "Finished PRs go ready and merge on green"](./workflows.md).
**The anti-patterns now are the opposite ones:** ending a turn on "draft, CI
green, over to you", or asking "should I merge?". Both stall the work on the
owner for nothing.
**Hold, as a draft with the reason stated,** when the change is
outward-facing or hard-to-reverse (a public API, a destructive migration, a
published page) and the owner hasn't named that specific PR, when the owner
asked to hold it, when it is a `decision` or `manual run list` PR, or when
the repo's own CLAUDE.md names a hold. **A held draft must not rot:** while it
waits, `master` moves under it, so a held draft you pick back up gets
`master` merged in and CI re-run. Never report a held draft that is red or
behind.
*History: 2026-08-19 "open ready, merge without being told" (a green PR sat as
a draft across several check-ins) → 2026-09-11 "draft first, owner promotes"
(the owner wanted a look before anything landed) → 2026-12-05 back to merge on
green, with the fix loop and the explicit hold list that the first version
lacked.* Sibling of the concurrent-session rule (that's
don't-corrupt-the-op; this is don't-stall-the-op).

---

_Generalized from alate's `project_anti_patterns.md` (the canonical source).
App-specific anti-patterns (scraping posture, body-data handling, heading-SVG
geometry, native-config sync) stay in each app's local memory._
