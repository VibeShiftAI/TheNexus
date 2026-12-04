# Task 488d899a: check results beside the live-feed evidence

Recorded 2026-12-03 on the final code of this branch: this TheNexus worktree and
the Praxis checkout made for the task
(`/Volumes/Projects/.praxis-worktrees/488d899a-0fce-4f19-97fa-1ab1740401cc/Praxis`).

## Tactical live feed, model line and status dock

`node dashboard/scripts/tactical-live-feed-browser-check.mjs` (default
CHECK_OUT, this folder): 95 CHECK_OK, 0 failed, CHECK_RESULT PASS. Every
assertion and its measured values are in `report.json`; the stills, the contact
sheet and `desktop-feed-updating.mp4` come from the same run.

The floating-controls part now also loads the home page in a display shell. The
check sets `window.__NEXUS_DISPLAYS__` before any page script, as the Windows
desktop shell does (`desktop/src-tauri/src/presentation_wire.rs`). It uses
platform `android`, which looks for displays only when the button is tapped;
`windows` would start looking through `nexus-shell://` as the page mounts. The
shell adds a Displays button just above the status dock, the same on either
platform. Before e90c8e00 the
floating-controls plan did not know about that button, so on a phone the mini
player sat on top of it. In this run, on the phone the mini player stands above
the button (mini player 617 to 675, button 683 to 721, status dock from 729),
nothing overlaps, and each control is on top where it sits:
`phone-home-display-shell-floating-controls.png` and
`desktop-home-display-shell-floating-controls.png`.

The same check script, run on a scratch `git archive` of 4b5cbc8a (the plan
and the Displays button before e90c8e00, CHECK_OUT in scratch), gives 92
CHECK_OK and 3 CHECK_FAIL, all in the display-shell cases:

- phone: "audio player / displays button" overlap (mini player 663 to 721,
  button 683 to 721, both from x 56 to 129), and the button's own points hit
  the mini player's Pause button
- desktop: the page's last content ended under the button (content bottom 788,
  button top 770), because the reserved space at the foot did not count it

`phone-home-display-shell-floating-controls-before-fix.png` is that run's
still. All of that run's stills had the stylesheet applied.

The check takes every still and makes every layout read with the page's
stylesheet applied, and one of its checks fails if any still or read was made
without it. The run first committed here (f200c7a2) saved
`desktop-tactical-live-cards.png` as bare, unstyled HTML. That run's dev-server
log showed next dev compiling `/api/token-usage`, a route the home page calls,
at about that moment, and the hot update after such a compile is the likely
cause. The check now waits for the stylesheet before each still and read. It
takes a still again if the stylesheet was missing or changed while the still was
being taken. Both lists are in `report.json` under `styles`. In this run one
still, `desktop-tactical-beside-ops.png`, was taken a second time because the
stylesheet changed while it was being taken. Nothing was unstyled.

## Document review page: floating controls

`scripts/document-review-qa/verify-floating-controls.mjs`, with
NEXUS_QA_DASHBOARD_DIR set to a scratch copy of this branch's dashboard (real
node_modules, sources compared file by file with the worktree):

- desktop cases (`NEXUS_QA_ONLY='^desktop'`, 8 window sizes and scales and 2
  in the display shell): 319 OK, RESULT PASS
- phone cases (`NEXUS_QA_ONLY='^phone'`, upright, scaled and landscape, and
  upright and landscape in the display shell): 156 OK, RESULT PASS

The display-shell cases set the same flag before the page loads. They check
that the Displays button stands above the status dock, that it overlaps
none of the other floating controls, and that it is reachable. They also run
every other check in the case. At 1209x389 the button makes the reserved space
at the foot taller, so the review rail scrolls with the page instead of
sticking, and the check confirms that the rail's end scrolls clear of the
floating controls.

Shots from those runs: `review-page-desktop-1440x900-controls.png`,
`review-page-desktop-1209x389-2x-controls.png`,
`review-page-phone-390x844-controls.png` and
`review-page-phone-landscape-844x390-controls.png`, and the same four windows
in the display shell (`review-page-*-display-shell-controls.png`). The status
dock reads Offline in them because that check's isolated API (`api.cjs`) serves
no socket and no Praxis stream.

## Tactical dispatch flight (from bf889b8a)

`node dashboard/scripts/tactical-flight-browser-check.mjs` with CHECK_OUT in a
scratch folder (this check's own evidence folder belongs to bf889b8a):
158 CHECK_OK, CHECK_RESULT pass.

The run before that one, on the same code, gave 156 CHECK_OK and 2 CHECK_FAIL.
Both failures were layout reads on the first page load: every station measured
1424 px wide and stacked, and the Ops hub spanned the whole map. That is how
the page lays out without its stylesheet. The still taken a moment later
(`desktop-00-tactical-and-ops-side-by-side.png`) is styled and shows the normal
two-column layout. This check deletes its dist dir and compiles from cold on
every run, and it has no stylesheet guard (see above). Later layout reads in
the same run measured the styled page.

## Ops graphic

`node dashboard/scripts/ops-graphic-browser-check.mjs` with CHECK_OUT in a
scratch folder: 185 CHECK_OK and 2 CHECK_FAIL, "desktop delayed" and "phone
delayed: the Ops graphic shows the scenario" (`data-live=false data-runs=0`).
The same check run against a `git archive` of the merge base 10a92454
(CHECK_DASHBOARD) gives the same 185 CHECK_OK and the same 2 failures with the
same values, so they predate this task.

This check also writes its two "busy" stills into
`docs/reviews/2026-11-24-ops-panel-compact/after/` (CHECK_PACKAGE, which was not
redirected). Those two files were put back to their committed bytes and are not
part of this task's changes.

## Test suites and build

- dashboard `npm test` at e90c8e00: 1612 of 1612 pass, including the two
  Displays-button tests. Laid over a scratch archive of 4b5cbc8a, the
  floating-controls test file fails exactly its three new or changed tests
  (8 pass, 3 fail). `tsc --noEmit`: clean
- dashboard production build at e90c8e00, `NEXT_DIST_DIR=.next-verify npm run
  build` in the scratch copy `/Volumes/Projects/.scratch-488d899a/TheNexus/dashboard`
  (`git archive` of the branch with real node_modules, sources compared file by
  file with the worktree, removed afterwards): exit 0, compiled, TypeScript
  passed, 31 of 31 pages
- server jest (praxis-stream, praxis-stream-reconnect, ai-chat-praxis-stream,
  praxis-run-steps-proxy), run again at e90c8e00: 4 suites, 32 tests pass
- Praxis, its checkout for this task (unchanged since 2aae6f583): `npm test` on
  the 17 suites that cover runs, steps, redaction and the stream: 333 tests
  pass; `tsc --noEmit` clean; `npm run check:encoding` passed on the changed
  files

## Merged with main

TheNexus main had moved to e9865d45 (18 commits since the merge base 10a92454,
none touching a file this branch changes). `git merge-tree --write-tree main
HEAD` is clean. Its tree (e17ec8ba), unpacked in a scratch folder with
node_modules linked:

- dashboard `npm test`: 1636 tests, 1635 pass. The one failure is
  "the barrel re-exports exactly the pre-split export surface", which runs
  `git log` and fails without a `.git`. Neither side changed
  `dashboard/src/lib/nexus.ts`. Run alone with GIT_DIR pointing at this
  worktree's git dir (read-only `git log` and `git show`), it passes.
- server jest: this branch's four suites and main's new
  `cross-site-api-guard` suite: 5 suites, 36 tests pass.

Praxis main (b0bd44281) is an ancestor of the task branch, so that merge is a
fast-forward.
