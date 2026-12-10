# Standing design checks

These checks apply to **every** UI change, whatever the ask's own criteria
say. Step 1 adds them to the criteria list and Step 4 measures each one on the
screenshot, with a pass or fail per check. A check that cannot be measured
(no Android device, no iOS build) is reported as **not run**, never as passed.

They exist because the owner kept catching the same misses after a build
(alate, 2026-12-07): a pill that wrapped to two lines, a spacing fix that
reached iOS but not Android, a bare "Budget" with nothing to say what it was,
and Android boxes in a different colour from iOS.

## The checks

1. **Both platforms.** A layout, spacing or colour change is checked on an
   Android screenshot AND an iOS one. If the diff has a `Platform.OS` branch,
   the report says why the two must differ, and the reason is on the allowed
   list in `standards/workflows.md` → "One change, both platforms" (an OS API
   difference, solid-for-glass on Android because Android has no blur, or a
   per-platform colour the owner chose to match the screens).
   Any other split is asked of the owner before the build. "Fixed on iOS"
   alone is not done.
   Where only one platform can be screenshotted, the other is **not run**,
   and the report says so.
2. **The same surface is the same colour on both.** Sample the surface's
   pixel on each screenshot. More than a small difference (about 8 in any
   channel) is a fail unless the owner chose it.
3. **A pill holds one line.** A label inside a fully rounded container
   (radius at least half its height) fits on one line at the largest text size
   (check 7). A label that can wrap is not a pill: use a link row (icon and
   words, left-aligned) or a card.
4. **Nothing crowds an edge.** Text sits at least 8 pt from its container's
   edge, and a caption under a control does not touch the control.
5. **Every word says what it is.** A label or stat standing alone carries its
   noun: "High fit confidence", not "High"; "Set a budget", not "Budget". Read
   each short word on the screen and ask "of what?"
6. **No empty band.** At the end of a scroll, or under the last row, no more
   than about 10% of the screen height is empty above the home indicator or
   the navigation bar. Measure it on both platforms: Android's navigation
   inset differs from iOS's.
7. **The largest text size.** Take one screenshot at a large text size:
   Android `adb shell settings put system font_scale 1.3` (reset to `1.0`
   afterwards), iOS Settings → Display & Text Size → Larger Text. Checks 3, 4
   and 6 are measured on that screenshot too.

## In the report

List the seven checks with a verdict for each: pass, fail (then fix and loop
again) or not run (with the reason). For check 2, give the sampled colours.
