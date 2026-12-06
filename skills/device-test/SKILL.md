---
name: device-test
description: Drains the open `device-test` issues (one GitHub issue per test) across every Tessellate app with a queue — the three mobile apps (alate, mood-layer, badige) plus loom, whose items are browser-verified rather than adb-driven — AGENT-FIRST, and always runs its actual work in a cost-controlled model:sonnet subagent regardless of the invoking session's model. That subagent IS the drain and never delegates further: it executes every adb-automatable step itself (launch, taps, text entry, screenshots, logcat) and verifies Expect from what it captures; the human is pulled in only for steps marked HUMAN: (gesture feel, camera/biometrics, real accounts, iOS) — never for missing app data, which the drain seeds itself (Step 2c). Sessions enqueue tests per forge standards/workflows.md → "Device-test queue"; this skill fetches every OPEN item, verifies the right build/OTA is on the connected device per app, runs or walks every step of each test and records a per-step outcome (a failed step never skips the independent ones; a step nobody ran reads as not run), and closes each passed test issue as completed (a failed one is labelled `failed` and left open) — filing failures instead of fixing mid-drain, and spinning up a tracked chip for every failure it files so the bug is chased to completion instead of accumulating as an unowned issue (later drains re-check each open `failed` test and re-spawn a dead chip). Tests that need a fresh native build (no OTA can reach them) get labelled `needs-build` instead of tested — OTA-deliverable changes always test immediately, ad hoc or scheduled, never gated by a build cadence. Self-schedules a daily drain (9am local by default) that skips needs-build items, plus a separate weekly task that dispatches builds only for apps with a needs-build backlog (the one standing exception to the no-automatic-builds CI-spend rule). Use whenever the user asks to "drain the device test queue", "run device tests", "what needs testing on my phone", "device test session", passively "anything waiting on my phone?" — or on a schedule/idle moment whenever a device is adb-connected: agent-only items need no invitation. Empty queues everywhere is a valid, quiet result. Output is a wrap-up table: passed / failed→filed / needs-build→unblock / needs-human, with what unblocks each.
---

# Device test drain

Sessions across four app repos ship changes that need a real phone — or, for
loom, a real browser — to verify.
Most of those steps an agent can drive itself over adb; only judgment calls and
human-only surfaces (gesture feel, camera, real accounts, iOS) need the user —
and the queue format marks exactly those with `HUMAN:`. Each shipping session
enqueues a test as its own issue (the enqueue rule and the body fields live in
[`standards/workflows.md` → "Device-test queue"](../../standards/workflows.md)
— single home; this skill never restates it). This skill is the other half:
one sitting, phone in hand, every pending item across every app, no prompting
per item.

**Just checking what's pending?** Don't spawn an agent to poll the repos —
run `dtq` (or `device-test-status`, same tool) from anywhere with `gh`
authenticated: `npx github:Tessellate-Studio/forge dtq`, or `dtq` directly if
forge is installed globally (`npm install -g github:Tessellate-Studio/forge`).
It's read-only: fetches the same labelled issues this skill drains and prints
a table — open tests, which need a human vs. are agent-runnable, failed,
needs-build and parked tests, item age, and who holds each device. `--watch`
auto-refreshes, `--repo <name>` scopes to one app, `--json` for scripting. See
`skills/device-test/scripts/status-board.js`.

**Prefer clicking to typing?** `skills/device-test/scripts/dtq-board.cmd` is a
double-clickable launcher for the same board (Windows opens a bare `.js`
through Windows Script Host, which cannot run it — that's the "Invalid
character" dialog). Double-click gives the live `--watch` board; from a shell
it passes flags through (`dtq-board.cmd --repo alate --all`). It resolves the
script relative to itself, so a desktop shortcut to it keeps working after a
re-clone — no PATH entry and no PowerShell execution-policy exemption needed.

This also runs automatically: `hooks/device-test-status.mjs` (a SessionStart
hook, registered in `hooks/hooks.json`) checks the same queues at the start of
every session and surfaces a one-line summary when anything is open, failed,
needs-build, parked — or could not be read. It is silent only when every queue
was read and nothing is pending, same as this skill's own "quiet is a valid
result" rule; an unreadable queue is not an empty one (forge#135). Off switch: `FORGE_DEVICE_TEST_STATUS_DISABLE=1`.

## Model — always a cost-controlled subagent

**Read this section against who you are.** It has exactly two audiences and
opposite instructions for each: the **launching session**, which spawns one
subagent and does nothing else, and the **subagent**, which does the whole
drain and spawns nothing. If a `model: "sonnet"` agent is already running this
file, you are the second one — skip to "you ARE the drain", below. The next
paragraph is addressed to the launcher only, and following it from inside the
agent produces the nested-agent failure this section exists to prevent.

Draining is high tool-call-volume, low-reasoning work: screenshots, taps,
`adb` round-trips, issue closes and labels. None of that benefits from a frontier
model, and running it inline would silently bill whatever model the invoking
session happens to be on for every one of those round-trips — expensive if
that session is on a premium model, and the same waste again on every
self-scheduled run (below) if left unpinned. **This skill's entire workflow
(Steps 0-4) MUST execute inside a single subagent spawned via the Agent tool
with `model: "sonnet"`** — never inline in the invoking session, regardless of
what model that session is using. Spawn it with a self-contained prompt
covering the full drain (this file's content is the prompt), `agentType:
"general-purpose"` (needs Bash for `adb`/`gh`, Read for screenshots), and
relay its final wrap-up table back verbatim as this skill's own output. The
one exception is the **read-only** `dtq` check ("just checking what's
pending?" above) — that's a single CLI invocation, not a drain, and doesn't
need a subagent at all.

**If you are reading this from inside that subagent, you ARE the drain — do
not delegate again.** The rule above is satisfied by your own existence: the
moment this file is being read inside a `model: "sonnet"` agent, "must execute
in a subagent" is already true, and spawning another agent satisfies nothing —
it only adds a layer. The agent executing Steps 0-4 runs **every** `adb`, `gh`,
screenshot and issue update itself, and **must not call the Agent tool at
all**: not to "delegate the taps", not to fan out one agent per app, not to
hand off a single item. The one permitted exception is
`mcp__ccd_session__spawn_task` (Step 3 case 3), which queues a *follow-up*
session for later and does not perform any of this drain's work now.

Why this is a hard rule and not a preference: a nested agent is **invisible to
the session that launched the drain**. Its parent's completion notification
fires when the child stops, while the grandchild is still driving the phone —
which is exactly how two sessions ended up on the same handset on 2026-09-07
(see the launch check below). A re-delegating agent also tends to return a
confident summary of work it never did, because it summarises the delegation
rather than the device.

## Before you spawn a drain — re-read the claims, right then

Step 0.4 has the agent read the device claims once it is *running*. That is not
sufficient on its own, because the launching session decides to spawn some
seconds earlier, and a drain that has been spawned but has not claimed yet is
invisible everywhere you would think to look. So immediately before the Agent
call — not at the top of the turn, not "we checked a few minutes ago" — run
`dtq` and read its **Devices** block fresh. It names, per phone, the test and
session holding it: the phone is busy while any open `device-test` issue holds
a live 🚧 claim naming it (`wip claim … --device`; loom never claims a device
because it never uses adb), or a live claim by a `drain-…` holder with no
Device line on a phone app's test (not loom), which holds the Pixel
(forge#233). It prints `? UNREADABLE` — a reason to stop, never
"free" — when any queue cannot be read. Two rules follow from how this failed:

- **A completion notification is NOT evidence that a drain stopped.** "No live
  background children" describes the agent you spawned, not its descendants.
  On 2026-09-07 a drain subagent re-delegated (the rule above); the parent read
  the child's completion, checked the claims on alate#562, saw all three
  reading `RELEASED`, concluded nothing was running, and launched a
  replacement drain. The grandchild had simply not claimed yet — it claimed
  **16 seconds before** the replacement session did. Both then drove device
  `804KPSL1724518` through alate's body-profile mutate/restore flow, and the
  user's real saved body profile was wiped to fresh onboarding, recoverable
  only by a manual account sign-in. Both sessions had recorded correct
  snapshot and restore steps; both believed they had restored correctly. The
  interleaving destroyed it anyway. **Verify against the claim comments, never
  against the notification.**
- **A claim that appears seconds after you spawn means you are the newcomer —
  stand down.** If a live claim on the device shows up in `dtq` between your
  pre-spawn read and your agent's own Step 0.4 read, someone else got there
  first, however small the gap. Stop the agent, release anything you posted,
  and report who holds the device. Do not race it, and do not reason that two
  claims seconds apart are effectively simultaneous — a 16-second gap is
  precisely what the collision above was made of. Whoever's claim has the
  **lower comment id** holds the phone; the later one yields, every time.

## Self-scheduled automation — daily drain, weekly build

Two standing scheduled tasks (via the scheduled-tasks MCP, registered once and
left running — see `mcp__scheduled-tasks__list_scheduled_tasks` to check they
still exist) keep the queue moving without a manual trigger:

- **`device-test-daily-drain`**, every morning (9:00 AM local unless the user
  picked otherwise) — runs this skill's full workflow, with one restriction:
  **skip any test labelled `needs-build` or `parked`** (Step 1, below) —
  re-checking a build-blocked test daily is wasted API calls when only a fresh
  build changes the answer, and a parked one waits on a decision. Every other
  open test, including every OTA-deliverable one,
  tests immediately — OTA items are NEVER gated by the weekly build cycle, only
  native-build-blocked ones are. Silent when nothing was pending or nothing
  changed, per this skill's own "quiet is correct" rule — a scheduled task
  that pings every morning regardless of outcome is a nuisance, not a signal.
- **`device-test-weekly-build`**, once a week — does NOT run this skill's
  drain workflow. It only checks each app for open tests labelled
  `needs-build`; for any app with at least one, it dispatches that app's build
  workflow (`workflow_dispatch` via `gh workflow run`, discovered per-repo with
  `gh workflow list` rather than hardcoded — build workflow names drift), logs
  the dispatch on the affected item(s), and for sideload-friendly apps
  (mood-layer, badige — see the Scope table) auto-installs the finished
  artifact on a connected device via `adb install -r`, removing the
  `needs-build` label so the next daily drain picks it up. For Play-Store apps
  (alate), a fresh CI build still can't be sideloaded onto a Play-installed
  copy (Play App Signing — see alate regression history, e.g. issue #596); the
  weekly task notes the build is ready and needs Play Console promotion, a
  step that stays the user's (a `manual run list` PR, `workflows.md` →
  "Manual steps are PRs"). **This task never
  fires when no app has an open `needs-build` test** — see `standards/workflows.md`
  → "CI spend" for why this is the one standing exception to "no build without
  a human click," and the guardrails that keep it from becoming an
  unconditional timer.
- **Ship-train apps (alate since 2026-10-04): the drain rides the train.**
  An app whose `CLAUDE.md` says OTAs ship on a train gets its drain from the
  train's own scheduled task — right after that train's OTA publishes, one
  drain tests every item the train carried, instead of one drain per OTA.
  Don't start a separate drain for a train app just because a merge landed:
  its items aren't on the phone until the train leaves. Before testing,
  confirm the running update group is the train's (Step 2 already checks
  this per item).

Both tasks' prompts just need to say "run the forge:device-test skill" (daily)
or describe the narrower weekly check above — the actual logic lives here, in
one place, not duplicated into the scheduled-task prompts themselves.

## Scope table — the apps and how a change reaches each surface

Every path below is absolute and literal. **A spawned fix-session gets its
`cwd` from this table** (Step 3 case 3), so a wrong path silently lands that
session in a directory that does not exist — the table used to say
`Documents/Tessellate/apps/<app>`, which has never existed on this machine.

| App | Remote | Local checkout | Delivery today | Queue |
|---|---|---|---|---|
| alate | `Tessellate-Studio/alate` | `C:\Users\SAPTAMI\OneDrive\Apps\Tessellate\apps\alate` | Play internal testing + TestFlight; JS fixes as **production-channel OTAs** (from master only) | issues labelled `device-test` |
| The Mood Layer | `Tessellate-Studio/mood-layer` | `C:\Users\SAPTAMI\OneDrive\Apps\Tessellate\apps\mood-layer` | **Expo Go / local dev server** — no store presence | issues labelled `device-test` |
| badige | `Tessellate-Studio/badige` | `C:\Users\SAPTAMI\OneDrive\Apps\Tessellate\apps\badige` | **APK sideload / dev build** — no store presence | issues labelled `device-test` |
| loom (Alate for Brands) | `Tessellate-Studio/loom` | `C:\Users\SAPTAMI\OneDrive\Apps\Tessellate\apps\loom` | **Shopify app + theme app extension** — `shopify app deploy` from `main`; nothing installs on a phone | issues labelled `device-test` |

forge itself is **not** under `apps/` — it lives at
`C:\Users\SAPTAMI\OneDrive\Apps\Tessellate\tools\forge`. Use that when a chip
is spawned against this repo rather than an app.

**When an app gains store presence, edit only its Delivery cell here** (one
forge PR, version bump included). Queue items are delivery-agnostic — nothing
enqueued needs rewriting when the delivery path changes. The `REPOS` constant
in `skills/device-test/scripts/queue-lib.js` mirrors this table (it is what
`dtq` and the SessionStart hook read) — **a repo added here must be added
there in the same PR**, or the queue is drainable but invisible on the board.

### loom is in scope, and it is verified in a browser

loom has real enqueued tests (its legacy queue was
[loom#88](https://github.com/Tessellate-Studio/loom/issues/88)), and drains
have already been working it. The previous
"out of scope: loom is a Shopify web app" line contradicted that, and the cost
of leaving the contradiction standing is a labelled queue quietly accumulating
items that no drain is accountable for. It is in scope. A loom item differs
from a phone item in exactly three ways:

- **No adb, so no `--device`.** loom items never touch the handset. Claim
  the loom test itself (`wip claim loom#<n>`, no `--device`) so nobody else
  runs it, and never let a live device claim held by another session block
  it.
- **The browser is the harness.** Use the in-app browser tools
  (`mcp__Claude_Browser__*`) exactly the way Step 3 uses `adb`: `navigate`,
  `read_page` / `get_page_text` to assert on structure and copy, screenshots
  for the wrap-up, and judge **Expect** from what you captured.
  `read_console_messages` and `read_network_requests` are loom's logcat — an
  item whose Expect says "no console errors" is verified there, not by
  eyeballing the page. Back-end pre-reqs stated in an item (e.g. a
  `size-finder` status `curl`) are agent-runnable and should be checked before
  anything else, since a failing one explains every downstream step.
- **Delivery is `shopify app deploy` from `main`** — not an OTA, not a store
  build. Extension assets do **not** ship on merge, so Step 2's "verify
  delivery before walking items" still applies in full: confirm the deployed
  extension version is the one under test before recording any verdict. No CI
  workflow performs that deploy, so a test blocked on it is labelled
  `needs-build` with a comment naming `shopify app deploy from loom main`, and
  the unblock stays
  the user's (a `manual run list` PR). The weekly build task does not cover
  loom for the same reason: there is nothing to `workflow_dispatch`.

`HUMAN:` works identically here, and loom items lean on it harder — the
dev-store storefront password, physical QR scans and real-account flows are
all human-held. An item that is `HUMAN:`-gated at step 1 blocks everything
after it; say so and leave it OPEN rather than reporting the whole item as
untested for no stated reason.

## Workflow

### Step 0 — Preflight

1. **Phone connected?** `adb devices` — if no device and the user didn't say
   the phone is nearby, say what's needed and stop **for the phone apps**
   (Step 2b's `CODE:` steps still run — they never need one).
   iOS-only items can still proceed (TestFlight, no adb) — flag that
   screenshots will be the user's job — and so can every **loom** item, which
   never uses adb at all (Scope table → "loom is in scope"). No phone is a
   reason to skip alate/mood-layer/badige, not a reason to end the drain.
2. **List every queue — one call per repo.** Tests are issues now, so the
   whole fetch is a label filter:
   ```bash
   gh api "repos/Tessellate-Studio/<repo>/issues?labels=device-test&state=all&per_page=100" \
     --paginate --jq '.[] | select(.pull_request | not) | {number, title, state, state_reason, labels: [.labels[].name]}'
   ```
   Three ways this lies if you get it wrong, all of which make a busy queue
   look empty rather than erroring:
   - **Without `--paginate` you get only the first 100**, and the ones you
     lose are the newest — exactly what a drain needs. `queue-lib.js` already
     paginates; it is hand-rolled `gh api` calls inside a session that forget.
   - **`gh api`, not `gh issue list --json`** — the latter fails outright on <!-- porcelain-ok: refused form -->
     gh 2.98.0 ("invalid character '{' after object key") for every field
     combination, taking the whole fetch down, and a cloud session refuses
     it in any case (GraphQL, forge#220).
   - **An empty response is not an empty queue.** `gh` can return nothing
     without failing; reading that as `[]` printed `alate  nothing pending`
     while alate held 17 open tests (2026-09-09). `queue-lib.parseGh` refuses
     an empty body — do the same in any hand-rolled call.

   A test is pending iff its issue is **open**. `needs-human`, `needs-build`,
   `parked` and `failed` say which kind; the label table lives in
   [`workflows.md` → "Device-test queue"](../../standards/workflows.md).
   Prefer `dtq` over hand-rolled calls — it already paginates, refuses an
   empty response, and names a repo it could not read.

3. **Repair what the board flags — do not just report it.** There is no
   format drift left to repair: state is the issue's own, so a `**Status:**`
   line cannot contradict a glyph, and no id needs stamping. Two things still
   reach a human:
   - **An open `device-test` issue missing its body fields** (no Verifies, no
     Steps, no Expect) → ask the PR it came from and fill them in, or close it
     `not_planned` saying why. It is one row on the board reading "missing
     fields", not a parse failure.
   - **Two tests stacked in one issue body** → split them, one issue per test.
     `dtq` counts the `### <glyph>` headings in a body and says how many are
     hidden behind the one it is showing; a stacked test has no row of its
     own, so nothing runs it, closes it, or notices it is missing.

   Say what was repaired in the wrap-up.
4. **Claim the tests — and with them the phone — before touching it.** There
   is no lock issue: you claim each device-test issue you take with the
   ordinary 🚧 work claim plus the phone it runs on, and the phone is busy
   while any open test holds a live claim naming it — format and semantics in
   [`standards/workflows.md` → "Claiming the device"](../../standards/workflows.md)
   (`wip` not found → run `node "${CLAUDE_PLUGIN_ROOT}/tools/work-claim/cli.js"`
   with the same arguments; a claim that fails is reported to the user, never
   skipped). Read `dtq`'s **Devices** block first:
   - **Held by another session and still alive** → do NOT drive the device.
     Say who holds it, which test, when it last touched the phone, and what
     it's waiting on; then stop **the device half of the drain**. Fetching,
     reading, reporting and every **loom** item are still fine — those never
     touch the handset; `adb` is what's off-limits. A held device claim is
     alive until it is released, its test closes, or it is taken over:
     **silence does not free the phone** (forge#233). Past 30 minutes with no
     touch, Devices adds "silent … still held": take it with `--force` only
     when you know its drain is gone (the owner says so, or its session is
     dead). One `--force` takes the phone from every holder at once: its
     claim names them all on a `Took over:` line.
   - **Free** → pick a holder name once (`drain-` + 4 random hex) and pass
     `--holder <it>` to EVERY `wip` call this drain makes — you share the
     launching session's id, so without it you and a sibling drain are the
     same claimant. Claim every test you intend to run on that phone this
     sitting: `wip claim <repo>#<n> --device pixel --holder <it>` (iPhone:
     `--device iphone --waiting-on "human — <what>"`). A non-zero exit means
     not claimed — the label did not attach and the phone still reads free. Tests you then drop in Step 1 (needs-build,
     parked) get `wip release`d straight away. If you took over a silent
     claim, `--force` and say so.
   - **Then re-read — you may be the newcomer.** Wait ~5s and run `dtq` again.
     If Devices names another session, a rival claimed the same phone with a
     **lower comment id** than your earliest claim: release every claim you
     just posted, don't touch `adb`, and report who holds it. Comment ids are
     global, so this settles a race even when the two drains claimed
     different tests in different repos (`losesRaceTo` in `claim-lib.js`).
     The session that spawned you re-read immediately before spawning ("Before
     you spawn a drain", above); a live claim now that was not there then
     means someone got there first, however small the gap.
   - **No live claim does not prove nobody is running.** It proves nobody has
     claimed *yet* — a drain spawned moments ago has not posted, and a
     completion notification about a parent agent says nothing about a
     descendant still driving the phone. That is why the re-read above is
     not optional.

   **Keep the heartbeat up, and release as you go.** `wip touch <repo>#<n>
   --holder <it>` whenever you drive the device — only the claim's own `Last
   touch` keeps the phone; comments on the issue do not. Before handing the phone to a
   human, `wip touch <repo>#<n> --waiting-on "human — <what you asked for>"`.
   When a test's verdict is written, `wip release` it — and **claim the next
   test before closing or releasing the last one you hold**, never the other
   way round: a closed test drops out of the lock, and the moment you hold no
   claim on an open test the phone reads free.

   The `adb-guard` hook refuses any phone-changing adb command from a session
   that holds no live claim on that phone ("Claiming the device" in
   workflows.md), so claim before the first tap. The claim exists because two
   sessions drove the same handset on 2026-09-01, and again on **2026-09-07**,
   when a nested drain that had not claimed yet was indistinguishable from no
   drain at all, a replacement was launched into the gap, and the two
   interleaved through alate's body-profile mutate/restore flow and destroyed
   the user's real saved profile. That is why the check also runs on the
   **launch** path and why re-delegation is banned: a claim can only protect a
   window it is inside.
5. **Fixing is still a separate claim.** The moment the drain stops draining
   and starts *fixing* a tracked issue or PR, that item gets its own `wip
   claim <repo>#<n>` — no `--device` — released when the fix is handed off. A
   drain that files a failure is still draining; a drain that opens a fix PR
   is working an item someone else could pick up.
6. **All queues empty → say so and stop.** Quiet is a correct result — don't
   invent work. Release anything you claimed before stopping (Step 4).

### Step 1 — Split the work: agent items, human items, and build-blocked items

Classify every open test by its labels first, then (for the rest) by Steps:

- **Labelled `failed`** — a previous drain filed this one. It is open work,
  so it gets re-checked every drain: read the bug it links (`gh api repos/<repo>/issues/<bug>`).
  **Bug closed** → re-run the test now; if it passes, remove `failed` and
  close the test `completed`, which retires the failure. **The owner superseded the failed step** ("Owner comments" below)
  → record it superseded, remove `failed`, close the linked bug `not_planned`
  with that reason, and judge the test on its other steps (Step 3 → Pass).
  **Bug still open** → check whether its recorded `task_id` chip is
  still live (`mcp__ccd_session__dismiss_task` reports an already-started or
  dismissed task); if the chip is gone and the bug is not fixed, **spawn a
  fresh one** (Step 3 case 3) and record the new id in a comment on the
  test. Either way, carry it into
  the wrap-up with the issue link and its age — a failure that has been open
  across several drains is worth saying out loud, not quietly re-listing.
- **Labelled `needs-build`** — a previous drain already determined this test
  can't be reached by any OTA and the installed build predates it. On a
  **daily** run, skip its TEST STEPS (see "Self-scheduled automation" above),
  but never its comments or bookkeeping: read any `owner-replied` first and
  act on it (a change request is filed as its own issue, "Owner comments"
  below); check the
  item has `Blocker:` and `Next:` lines and add them if missing. The item is
  an AGENT work item (`workflows.md` → "needs-build is an AGENT work item"):
  if `dtq` shows it `STALE` (over 14 days), list it in the wrap-up as a
  failure of the agents and spawn a chip for its `Next:` action. The drain
  itself never dispatches the build (the build task or a chip does). On an **ad hoc** run (the user
  explicitly asked right now), it's fine to give Step 2's version check one
  more cheap look in case a human already installed a newer build since the
  label was added — if it's now satisfiable, remove `needs-build` and treat it
  like any other test this run; if still blocked, leave it exactly as-is.
- **Owner comments, on EVERY test you take, whatever its labels** (forge#239).
  Read the owner's comments on the test before you carry any earlier verdict
  forward, and apply them in this drain. `owner-replied` means one is
  waiting: read the newest first, act on it before classifying the test
  further, and remove the label in the same step as your reply
  (`workflows.md` → "Owner answers"). Never read `needs-build` as an owner
  answer. What a comment asks decides what you do:
  - **Re-run, change a step, park it, close it**: do that.
  - **A request for a product change** (a missing state, a wording, a new
    behaviour) is not part of this test. File it at once as its own issue
    with `wi new` (`workflows.md` → "Filing an issue"): type `bug` or
    `feature`, a P label, the area label (`--area`, required in alate and
    loom), and a link back to the test and the comment. Post
    the new issue number on the test, then judge the test on its own steps
    alone. Never leave it as "needs a fix chip or a decision", and never hold
    the test open for it (alate#1974 sat eleven days on that line until the
    owner filed alate#2326 by hand).
  - **A step whose Expect the owner superseded** (a later decision says the
    behaviour is intended) is recorded as `⏭ SUPERSEDED — owner, <date>`, not
    as a failure and not as a won't-fix candidate.
  - **A step the owner decided not to run** is recorded as
    `⏭ NOT RUN — owner decision, <date>`.
  Both owner outcomes leave the step's box unticked (nobody ran it); the
  per-step table carries the reason, and Step 3 → Pass says how they count.
- **`dtq` shows `REOPENED?`** — the test was reopened with no reason
  (`workflows.md` → "Keeping a test true"). Read the comments since the last
  close; if the reason is clear, post `Reopened: <why>`, otherwise ask with
  `needs-input`.
- **Labelled `parked`** — parked by decision. Skip it on every run and list
  it in the wrap-up; only the user un-parks a test.
- **Has `CODE:` steps** (any state above except `parked`): those run first in
  Step 2b, whatever else is true of the test — including `needs-build`, whose
  code steps need no build. What is left after Step 2b is classified below.
- **Open, agent-runnable** (no `HUMAN:` prefix anywhere — every step is
  adb-executable, or browser-executable on loom): **just run them (Step 2 →
  3), no question asked.** This is the self-maintenance path — the user should
  not be consulted about tests an agent can execute and judge from a
  screenshot/logcat (or a page read and its console).
- **Open, with a stale clock** — an agent-runnable item (no `HUMAN:` step) open
  over 7 days, `dtq` marked `STALE`: list it in the wrap-up as an agent failure
  and work it this drain ([`workflows.md` → "A drain prepares its
  data"](../../standards/workflows.md), item 7).
- **Open, `needs-human`** (at least one `HUMAN:` step; missing data is never
  a `HUMAN:` step, Step 2c seeds it): present one short table —
  app · item · the specific `HUMAN:` steps · Needs runtime · testable-now
  verdict — and walk them with the user if they're present. If the user isn't
  in the loop right now (including every automated daily/weekly run — there is
  never a human present for those), leave those items OPEN, report them in the
  wrap-up, and still run all their non-HUMAN steps as a smoke pass (a crash on
  launch shouldn't wait for a human sitting to be discovered).

Order apps alate → mood-layer → badige → loom. loom last because it needs no
device: if the phone disconnects or a claim is lost mid-drain, its items are
still runnable, and putting them at the end means that failure costs nothing.

### Step 2 — Per app: verify delivery BEFORE walking items

Measuring against a stale build is worse than not testing — every verdict
would be about the previous bundle. This applies to loom's browser surface
exactly as it does to a phone: a storefront page renders whatever extension
version was last deployed, and it looks identical whether or not the change
under test is in it.

**The proof is about the code that serves THE MEASUREMENT, at the moment of
measuring — not about the merge, and not about an earlier check.** Two ways a
satisfied gate still measures old code, both seen in alate drains:

- **"Merged" read as "live".** A backend change is live when its deploy run
  finishes, minutes after the merge; a request in between is served by the
  previous deployment (forge#174). See the backend lane below.
- **A gate thrown away by the test itself.** A step that wipes the app
  (`pm clear`, a reinstall) puts the binary's embedded JS back for the first
  launch, whatever this step confirmed before (forge#175). See "A fresh
  install's first launch is the binary" below.

A verdict on a change whose delivery was not proved for that measurement is
void: record the step **not run**, never pass or fail. Per app, before its
first item:

**alate**
1. Installed build: `adb shell dumpsys package com.tessellate.alate | grep -E "versionCode|versionName"`.
2. Compare against each item's **Needs runtime**. Item needs a newer tag build
   than installed AND isn't reachable by any OTA → **needs build** (Step 3
   case 4, below): label the test `needs-build` now, don't wait until
   Step 3 to decide — tell the user which build would unblock it (Play
   internal / `gh run download` + `adb install`) in the wrap-up. Never trigger
   a heavy build yourself from inside a drain — that's the separate weekly
   scheduled task's job (see "Self-scheduled automation"), not this loop's.
3. OTA-delivered items: confirm the update published to the production channel
   (`eas update:list --branch production --limit 3` from `mobile/`), then
   force-stop → relaunch → force-stop → relaunch (expo-updates applies on
   second launch), then — **MANDATORY, not a fallback** — confirm that the
   RUNNING bundle is that exact update group and no
   `UpdateFailedToLoad`/`CheckError` fired. Either proof counts: the update
   group in logcat, **or the app's own version line** read with `uiautomator
   dump` (alate: Profile footer, testID `app-version-line`, "alate 1.5.0 ·
   updated 5 Oct 2026, 23:03" — the publish time to the minute, matched to the
   train's publish step). Release builds often log no group id, so the footer
   is usually the one that works; a drain that only tries logcat verifies
   nothing (alate, 2026-10-05: every OTA test left not run). Gate + commands:
   `build-feature/references/device-loop.md` → "MANDATORY before measuring".
   A verdict recorded without that confirmation is void — alate #596 proved
   an entire class of binaries silently could not receive ANY OTA, and every
   unconfirmed "verified on device" in that window measured stale JS.
   Runtime mismatch (installed build's runtime vs the update's — both
   platforms use `expo.version` under the appVersion policy since alate
   v1.3.1) → **needs build** — under this policy the OTA existing doesn't
   help; only a new binary bumps `expo.version`. Label it `needs-build` same
   as case 2. Never generalize an iOS delivery pass to Android or vice versa —
   the lanes are independent and have diverged for months.
4. **Backend-delivered items** (Delivery says "backend-only" or "the backend
   deploys on its own"): the merge is not the deploy. Before step 1, read
   `gh api "repos/Tessellate-Studio/alate/actions/workflows/vercel-deploy.yml/runs?branch=master&per_page=5" --jq '.workflow_runs[] | {head_sha, status, conclusion}'`
   and require a `completed` / `success` run whose `head_sha` is the PR's
   merge commit or a later master commit (`git merge-base --is-ancestor
   <merge-sha> <head_sha>`). Still running → wait for it; failed → the item
   is **not run**, with the run linked. Same gate, same "void without it", as
   the OTA check above. _Precedent (forge#174, 2026-10-10):_ alate#1451 merged
   at 18:16Z, its deploy finished at 18:26Z, and the drain's 18:24Z request
   was served by the previous deployment; it was filed as a P1 regression and
   passed twice after the deploy.
   **A backend step that fails within ~15 minutes of its merge** → before
   filing, read the request's deployment id (`dep=` in the Vercel runtime
   logs) and compare it with the deploy run's. An old `dep=` is a delivery
   miss: re-run the step after the deploy, file nothing.
5. **A fresh install's first launch is the binary, not the OTA.** Any step
   that starts from `pm clear` or a reinstall runs the JS embedded in the
   installed binary on its first launch; expo-updates downloads the OTA during
   that launch and applies it on the next. So before the first measurement
   after a wipe, warm the OTA: `pm clear` → launch → wait ~20 s on the first
   onboarding screen → `am force-stop` → relaunch (still at onboarding, now on
   the OTA) → re-read the version line (case 3) → finish onboarding and
   measure. A verdict on an OTA-delivered change from an un-warmed first
   launch is void. When a test's Expect is about the very first launch of a
   new install, the change is only verifiable on the next binary: say so and
   label it `needs-build`. _Precedent (forge#175, alate#1466 → alate#1479,
   2026-10-12):_ two drains measured the embedded bundle after `pm clear`
   and filed "the fix didn't work" (embedded: tray closed 215–450 ms then
   open, 4 of 4; warmed OTA: no closed frame, 3 of 3).

**mood-layer** — start the dev server (`npx expo start` in the checkout), user
opens in Expo Go. Confirm the loaded JS is current (Metro logs show the
connection) before the first item. There's no native-build gate here (no store
presence) — a `needs build` item on this app means the dev server itself is
stale against the item's SHA, not a heavy CI build.

**badige** — check the installed package (`adb shell dumpsys package | grep -i
badige` or its known package id); if the item's SHA is newer than the
installed APK → **needs build**: label it `needs-build` and comment the
SHA/workflow that would unblock it now, same as alate case 2/3. Don't dispatch the APK workflow
yourself from inside a drain (see Step 2's alate note); the weekly scheduled
task handles it, or the user can locate an existing artifact with `gh run
list` and `adb install -r` it themselves before the next daily drain.

**loom** — no install to check; what can be stale is the **deployed extension
version**. The item's PR being merged proves nothing, because extension assets
ship on `shopify app deploy` from `main`, not on merge, and no CI workflow
runs it (`gh api repos/Tessellate-Studio/loom/actions/workflows` lists only
CI, Deploy, No user data, Ops watchdog and Dependabot; `Deploy` ships
`loom-api` and `shopify_admin` to Vercel and never touches the extension). So:
run any backend pre-req the item states (a `curl` against the alate backend is
agent-runnable — do it first, a failing one explains everything downstream),
then establish that the deployed extension carries the change. If you cannot
establish it from anything the repo records, do **not** record a pass —
label it `needs-build`, comment `shopify app deploy from loom main (confirm in
Partner Dashboard → extension version history)`, and name it in the wrap-up. The
weekly build task doesn't cover loom: there is no workflow to dispatch, so
the unblock is the user's.

### Step 2b — Code tier: run the `CODE:` steps first, no phone

Not every device-test needs a phone. Before any phone step, for each open
test that has `CODE:` steps (or steps you can plainly reclassify — see the
rule in [`workflows.md` → "Code tier"](../../standards/workflows.md); it is the
single home, this step only runs it), verify them in a **worktree off
`origin/master`** (or the verifying PR's branch for a not-yet-merged PR). This
needs **no adb and no device claim**, so it runs even when the phone is held,
disconnected or absent, and it runs before Step 0.4's claim matters.

1. **Run the check, never the owner's data.** alate, from `backend/`:
   `npx tsx scripts/persona-fit.ts` (personas only, never the owner's profile);
   `npx tsx scripts/persona-product.ts <url> --save scrape.json` **once**, then
   `--file scrape.json` for every rerun — never loop live APIs or brand
   sites; `npx tsx scripts/store-probe.ts '<url>'`; targeted jest. Read every
   line the script prints (build-feature Step 5.5 item 5).
2. **Tick the step's box** on the issue as you RUN it, pass or fail, and post
   one **evidence comment per step on the test issue AND on the verifying PR**:
   the command, the output that decided it, the persona ids. Say so when you
   reclassified an untagged step.
3. **Verdict.** Every step of the test was `CODE:` and all passed → close
   `completed` (Step 3 case 2), no device. Mixed → leave the test open with
   only the phone steps unticked; Step 3 then walks just those, so the phone
   drain shrinks. A `CODE:` step that fails is a failure: Step 3 case 3 in
   full (`failed` label, `bug` + `P1` issue, chip) — it is not softer for not
   needing a phone.
4. **It does not wait for a train, and the train does not wait for it.** The
   code tier needs no OTA, so it may run on a PR before merge; a ship-train
   app's drain still rides the train for the phone steps, and the train
   never holds for either.

Same model rule as the rest: you run this yourself inside the one sonnet
subagent — no nested agents.

### Step 2c — Seed: build the data the steps need, before walking them

For each item whose steps need app state, build it first, as
[`workflows.md` → "A drain prepares its data"](../../standards/workflows.md)
says: it is the single home for the Seed field, where to build, the standard
deck, re-seeding after a step spoils it, and what counts as a drain failure.
This step only runs it. Missing data is never `needs-human`; a seed you cannot
build goes in the wrap-up's drain failures, with a chip.

### Step 3 — Execute the items, agent-first

For each OPEN item on the current app:

0. **A step that wipes app data needs a backup first and a verified restore
   after** — `pm clear`, sign-out, "Delete my profile", "Clear all
   measurements", any onboarding reset. Back up to your local scratchpad
   before the first such step, restore before you release the device claim,
   and wipe nothing you couldn't back up. Full rule:
   [`workflows.md` → "Wiping app data on a real device"](../../standards/workflows.md).
   The owner's phone holds their real profile; on 2026-09-28 a drain wiped it
   with no backup and four answers were lost for good.
   **A wipe also undoes Step 2's delivery proof:** the first launch after it
   runs the binary's embedded JS. Warm the OTA before measuring (Step 2,
   alate case 5).

1. **Execute every non-`HUMAN:` step yourself** — yourself, not via another
   agent (see "Model"): `adb shell am force-stop` /
   `monkey -p <pkg> 1` or `am start` to launch, `adb shell input tap/swipe/
   text/keyevent` for interaction, `adb exec-out screencap -p` after each
   meaningful step, `adb logcat` filtered on the app for errors. Judge
   **Expect** from the captured screenshot/logcat — Read the PNG, state the
   verdict with what you saw, keep the final screenshot for the wrap-up.
   Coordinates: take a screenshot first and derive tap targets from it rather
   than guessing; if a target can't be located confidently after two
   attempts, downgrade the item to needs-human with a note — never close on
   a guessed tap. (A target you cannot find because the data is missing is not
   this case: go back to Step 2c and seed it.)

   **Prove the app owns the screen before every input and after every
   capture.** `adb shell input` drives whatever is in front. On alate
   (2026-09-08) a crash dropped the app to the launcher, it was read as
   back-navigation, and the next "measurement" drag moved a launcher icon
   toward Uninstall — reported as a gesture result. Gate every helper on the
   resumed activity:
   ```sh
   need_app() {
     cur="$(adb shell dumpsys activity activities | grep -o 'mResumedActivity[^}]*}' | head -1)"
     case "$cur" in
       *"$PKG"*) return 0 ;;
       *) echo "GUARD FAIL — app is NOT foreground: $cur" >&2; return 1 ;;
     esac
   }
   tap()  { need_app || return 1; adb shell input tap "$1" "$2"; }
   # Prefer a label to a pixel: the layout may have moved since your last screenshot (a banner pushed
   # the buttons down and a pixel tap hit "Bought it", 2026-11-17). Refuses a missing or ambiguous label
   # and any label that changes the account unless the step says so (--allow-destructive).
   tap_label() { need_app || return 1; node "${CLAUDE_PLUGIN_ROOT}/skills/device-test/scripts/tap-label.js" "$@"; }
   shot() { need_app || return 1; adb exec-out screencap -p > "$1"; need_app || return 1; }
   ```
   A step that cannot show the app owned the screen reports no verdict:
   `⏭ NOT RUN — app not foreground`. **After every gesture, before reading the
   screen, check for a crash** — `adb logcat -d | grep -c 'FATAL EXCEPTION'`
   rising means the app died, whatever the screenshot seems to show. One
   logcat read at the first symptom would have found alate#741's worklet
   crash three turns sooner (forge#116).

   **Never characterise an artefact you cannot read.** Screenshots can be Read
   and asserted on; screen recordings cannot — video frames are not decodable
   here. A recording described as "the card should now visibly lag your
   finger" was the app crashing to the home screen, which the user saw at a
   glance. Attach a video with **no claim** about its content — or, better,
   assert on something readable: `uiautomator dump` bounds before and after a
   gesture give a number a reviewer can check (the same 900 px drag moved a
   card 132 px at a deck edge and 320 px toward a card).
   On **loom** the same paragraph applies with the browser tools substituted
   for `adb` — `navigate` / `read_page` / screenshots to drive and capture,
   `read_console_messages` and `read_network_requests` for errors (Scope table
   → "loom is in scope"). No claim, no version check against an install.

   For `HUMAN:` steps (and only those), hand the phone to the user with the
   step + Expect verbatim (set `**Waiting on:** human — <what>` on your claim
   first); you keep watching logcat/screenshots around their action.

   **Every step gets its own verdict; a failed step does not end the item.**
   Steps are independent probes of the same PR unless the item says
   otherwise, so after a step fails, run the next one and record what *it*
   did. Stop early only when a step is genuinely **blocked** — the screen
   can't be reached, the app won't launch, the build is wrong — and then
   write the remaining steps down as `⏭ NOT RUN — blocked by step N`, never
   leave them silent. A step prefixed `DEPENDS: step N` (the standard's
   ordering marker; absent it, steps are independent) is skipped only when
   step N failed, as `⏭ NOT RUN — depends on step N`. A `HUMAN:` step with
   nobody to hand the phone to is `⏭ NOT RUN — needs human`; a step that
   cannot exist on this platform is `⛔ N/A — <why, and where it can run>`.
   **A step blocked by another ISSUE (a feature that does not exist yet) also
   gets GitHub's "blocked by" link on the test issue**, added in the same
   turn (`standards/workflows.md` → "Blocked work has a GitHub dependency"),
   so the trail is listable and the blocker shows what waits on it.

   Record the outcomes as a per-step table in a comment on the test, not as
   one word for the whole item. A step nobody ran must read as *not run* —
   a reader who sees only `❌ failed → #694` on a five-step item assumes all
   five were tested. *Precedent: alate #562 item 5526181662 — step 1 failed,
   the drain stopped "rather than compound on a failed precondition", and
   step 2 (a swipe) would have hard-crashed the app: every sift swipe had
   killed it since PR #670 shipped four days earlier, and that queue item
   was the only scheduled thing that would ever swipe that screen
   (forge #100).*

   **A crash seen mid-drain is its own finding, filed the moment you see
   it** — even if it surfaced on a step that wasn't under test, or on an
   item that had already failed. "No mid-drain fixes" is about not *fixing*;
   it has never been about not *looking*. File it (regression-log row or
   issue, per the app's rules — an issue gets `bug` + `P1`, as in step 3),
   link it from the per-step table, and carry on with the remaining steps if
   the app relaunches.

   **A verdict is an issue operation now, not a Status edit.** Tick each
   step's checkbox as you RUN it, pass or fail — a step nobody reached stays
   unticked and reads as *not run* without anyone writing prose about it. Then
   close or label per the table below. There is no Status line and no heading
   glyph to keep in sync, which is the whole reason this medium replaced
   comments.

   **Anything you observed that a label cannot carry goes in a comment on that
   issue** — why it could not run, a pre-req still missing, a PR/SHA
   correction. Ordinary comments, in reading order; no rule, no boundary.
2. **Pass** (every step ✅, or ⛔ N/A with a named home, or one of the two
   owner outcomes from Step 1: superseded, or not run by owner decision —
   any other ⏭ NOT RUN row is not a pass; the issue stays open with the
   unticked boxes saying what is left) → close it as completed, and name any
   owner-decided rows in the closing comment. At least one step must be ✅:
   a test with only owner-decided rows verified nothing, so it closes
   `not_planned` (withdrawn) with the same note:
   ```bash
   gh api repos/Tessellate-Studio/<repo>/issues/<n>/comments -f body="<what ran, on which build, and what you saw>"
   gh api -X PATCH repos/Tessellate-Studio/<repo>/issues/<n> -f state=closed -f state_reason=completed
   ```
   Nothing to minimize: a closed issue is already out of the default view,
   which is what the minimize dance existed to fake.
3. **Fail** (any step ❌, whatever the others did; a bug seen once is re-tried
   before it counts, `workflows.md` → "A drain prepares its data", item 6) → capture what was seen
   (screenshot/logcat; the user's words for a `HUMAN:` step), file it where
   the app's rules say — regression-log row via PR, or a GitHub issue — and
   **label the test `failed`, leaving it OPEN**, with a comment linking the
   bug. **First, size it:** a failure that only reproduces on our own
   dev/test/seeded setup, or on a path few real users take, is noted on the
   test and reported in the wrap-up as a won't-fix candidate for the owner —
   no P1, no chip (`standards/anti-patterns.md` → "Size the fix to how often
   it really happens"). Otherwise, a bug filed as an issue gets `bug` and `P1` in the create call: it
   is a work item like any other (`${CLAUDE_PLUGIN_ROOT}/standards/workflows.md`
   → "Work items are GitHub issues"), and a failed on-device path is "do
   next". The `device-test` issue itself stays **outside** the P scheme — no
   P label on a test, ever; roadmap-pulse excludes that queue:
   ```bash
   gh api repos/Tessellate-Studio/<repo>/issues/<n>/labels -f "labels[]=$(forge-label failed --repo <repo> 2>/dev/null || echo failed)"
   ```
   **A failure is open work, not a closed run.** The test is retired only when
   a later drain re-runs it after the fix lands and it passes — which is why
   it must not be closed here. Every drain re-checks open `failed` tests for
   exactly this reason. **Do not fix mid-drain**: the sitting stays short; the
   fix is its own session with its own branch.

   **Then spin up a chip for it — filing is not tracking.** An issue with
   nobody on it is a note, not a fix, and a queue that only accumulates
   filed-and-forgotten failures has stopped self-healing. So every failure
   this skill files ALSO gets a background task chip, in the same breath as
   the issue, via the session-management `spawn_task` tool
   (`mcp__ccd_session__spawn_task`):
   - `title` — imperative, under 60 chars, naming the app and the symptom
     ("Fix alate#694 fit sheet opens expanded").
   - `cwd` — that app's local checkout from the Scope table, **copied
     verbatim**, so the spawned session lands in the right repo rather than
     wherever the drain ran. These are absolute Windows paths under
     `...\Tessellate\apps\`; don't reconstruct one from memory or from the
     repo name — a `cwd` that doesn't exist strands the chip silently.
   - `prompt` — self-contained, because that session sees none of this one:
     the filed issue to read first, the device serial and installed build,
     what was observed **verbatim** (which entry points reproduced it, how
     many times, and what was NOT reached), the suggested starting point, an
     instruction to fix it via `forge:build-feature` so the result is
     device-verified rather than eyeballed, and a closing instruction to re-run
     this test once the fix ships, then remove `failed` and close it
     `completed`.
   **Record the returned `task_id` on the test**, in the same comment that
   links the bug. An unrecorded chip is indistinguishable
   from one that was never spawned, so without it the next drain cannot tell
   whether the failure is being worked or has simply been sitting.
4. **Needs build** (Step 2 verdict — no OTA can reach it and the installed
   build predates it) → label the test `needs-build` and comment what's
   needed (e.g. "next tag ≥ v1.3.2", "next EAS/APK build off master") — the
   label is the durable log the weekly build task reads (see "Self-scheduled
   automation" and `standards/workflows.md` → "Device-test queue"). Report the
   exact unblock in the wrap-up too ("install the v1.2.2 internal-track build")
   for whoever's reading right now, but the label is what makes it survive
   past this session. The test stays open — it's open work.

### Step 4 — Wrap up

**Release every claim you still hold FIRST**, before writing anything up —
`wip release <repo>#<n> --holder <it>` on each test you claimed in Step 0. That flips `Claim:` to RELEASED and drops
the `claimed` label; a test left open as `failed` or `needs-build` is still
released — the claim is about who is on it now, not whether it is done.

Do this even when the drain failed, stopped early, or found nothing. Releasing
is the signal that the phone is free — nothing else is. No timeout frees the
phone short of the work claim's seven days; a session that finished and left
a claim standing has told everyone else the device is busy until someone
takes it with `--force`. Then run `dtq` and confirm
Devices reads `free`.

One table: item · app · verdict (✅ code-verified, no device — with the evidence
comment link / ✅ agent-verified, with screenshot / ✅ human-
confirmed / ❌ → filed link + chip `task_id` (or "chip re-spawned", or how
many drains it has been open) / 🔧 needs build → what would unblock it / 🙋
needs-human → the specific `HUMAN:` steps waiting / ✅ closed on owner
decisions → the owner-decided rows / owner change → filed link). Identify each test by its
issue number (`alate#712`) so the user can jump straight to it.
**Drain failures go in their own list, above the table's other rows:** every
item left open because the drain could not build its seed (what it tried, what
it did not try) and every agent-runnable item open over 7 days. These are the
drain's failures, not the owner's to-do.
Then, per the user's communication style: what they need to do (installs,
promotions), what got filed for follow-up sessions. If any test was missing
body fields or stacked two tests in one body, say what you REPAIRED (Step 0.3)
— and list only the ones you genuinely could not fix, with their URL and
what's missing. "N tests need attention" with nothing done about them is not
an acceptable wrap-up line. **A daily automated run only speaks up if this table has at
least one non-empty row** (something tested, failed, newly logged as
needs-build, a failure whose chip had to be re-spawned, or an owner change
request filed) — an empty drain
stays silent per the "quiet is correct" rule,
same as the SessionStart hook.

## What this skill does NOT do

- **No store-console actions** — promoting Play tracks, TestFlight review,
  anything in a vendor console is the user's (a `manual run list` PR).
- **No heavy builds from inside a drain** — a drain session (daily or ad hoc)
  never dispatches a build itself; a `needs build` item just gets logged
  (Step 3 case 4) and named in the wrap-up. The one place a build fires
  without a human click is the separate `device-test-weekly-build` scheduled
  task (see "Self-scheduled automation") — narrower logic, its own task, not
  this skill's per-item loop.
- **No mid-drain fixes** — failures get filed, linked, and handed to a chip
  (Step 3 case 3), not debugged live. Spawning the chip is part of filing;
  what stays out of the drain is the debugging itself. Not fixing is not not
  looking: a crash that surfaces mid-drain is filed on the spot, and the
  item's remaining steps still run (Step 3).
- **No sub-subagents** — the agent running Steps 0-4 never calls the Agent
  tool (see "Model"). `mcp__ccd_session__spawn_task` is the sole exception,
  and it schedules later work rather than doing this drain's.
- **No enqueueing** — writing queue items is the shipping session's job at
  ship time, when Steps and Expect are still warm (see the standard).
- **Never deletes a test or rewrites its Steps/Expect** — a drain ticks step
  boxes, comments, labels and closes. A test whose Expect went stale is
  amended by the PR that changed the behaviour (standard → "Keeping a test
  true").

## When NOT to use

- No phone available and no emulator that satisfies the items' Needs runtime —
  and no loom items pending either, since those never needed one (Step 0.1).
- The user wants to verify an unmerged branch build they're iterating on —
  that's `build-feature`'s device loop (Step 3–4 there), not a queue drain.
- Ad hoc *web* checks on loom that were never enqueued — loom's **queue** is
  in scope (Scope table), but this skill only ever drains enqueued items; a
  one-off "look at the storefront for me" is not a drain.

---

**Report markers.** Start each finding line in the final report with one marker from the fixed legend in `standards/workflows.md` → "Summary markers" (👀 needs the owner · ⚠️ against a recommendation · ✅ done · 💡 idea · ℹ️ info · 🟣 decision recorded · 🟡 watching · 💤 nothing to do · 🚨 urgent/failed · 🐛 bug). No other markers. A bug-fix report's first line starts with 🐛 and says what was broken for the user (same section → "Say it is a bug, up front").
