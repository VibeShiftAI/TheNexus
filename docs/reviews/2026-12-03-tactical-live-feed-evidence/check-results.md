# Task 488d899a: check results beside the live-feed evidence

Recorded 2026-12-03 on the final code of this branch: this TheNexus worktree and
the Praxis checkout made for the task
(`/Volumes/Projects/.praxis-worktrees/488d899a-0fce-4f19-97fa-1ab1740401cc/Praxis`).

The QA repair round re-ran the live-feed, flight and Ops checks, the test
suites, the build and the test merge with main on the worktree as it stands
after that round: 8f914381 plus the round's changes, left uncommitted under
the commit hold. Praxis changed in the repair round too: its step frames and
its run-steps list now name the Praxis process that recorded them (see "Step
frames" below), left uncommitted in its checkout under the same hold. The
document review page check is from round 1: the round changed the model line,
the step store, the relay, Praxis's step frames and the Ops check script, none
of which places a floating control.

## Tactical live feed, model line and status dock

`node dashboard/scripts/tactical-live-feed-browser-check.mjs` (default
CHECK_OUT, this folder): 95 CHECK_OK, 0 failed, CHECK_RESULT PASS. Every
assertion and its measured values are in `report.json`; the stills, the contact
sheet and `desktop-feed-updating.mp4` come from the same run, which started at
2026-12-04T04:20:57Z on the final code. The check's stand-in Praxis names its
process on every frame and on its run-steps list, as Praxis now does.

Each live section's model line leads with what the run is actually using, as
only the CLI's own report can say it, and reads "unknown" otherwise; what
Praxis asked for at dispatch stays beside it as "(requested ...)". No CLI
reports the thinking level it runs at, so that always reads "thinking
unknown". In this run the Claude Code worker reads "Claude Opus 5.5 · thinking
unknown (requested X-High)", the Codex review "model unknown (requested
GPT-6.2 Astra) · thinking unknown (requested High)", the Antigravity run
"model unknown (requested Gemini 4 Neon) · thinking unknown (requested High)",
the run with nothing recorded "model unknown · thinking unknown", and the run
being prepared "model unknown (requested Claude Sonnet 5.5) · thinking unknown
(requested Medium)" (`desktop-worker-card-open.png`,
`phone-tactical-live-cards.png`). The open section's sentence names the source
of each value.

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
being taken. Both lists are in `report.json` under `styles`. In the run kept
here no still had to be taken again and nothing was unstyled (`"retaken":[]`,
`"unstyled":[]`). The run just before it, on the same code, also passed with
95 CHECK_OK, but its second take of `desktop-tactical-live-cards.png` caught
the page mid-settle: the left part of the board was covered. The stylesheet
guard cannot see that, so that run was set aside and the check run again, and
every still of the kept run was looked at.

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
158 CHECK_OK, CHECK_RESULT pass. The repair round ran it twice, the second
time at the end of the round on the final source (started
2026-12-04T04:38:11Z): 158 CHECK_OK and pass both times, and that run's
side-by-side still shows the slot tags, stage colours and both stations
styled.

The run before that one, on the same code, gave 156 CHECK_OK and 2 CHECK_FAIL.
Both failures were layout reads on the first page load: every station measured
1424 px wide and stacked, and the Ops hub spanned the whole map. That is how
the page lays out without its stylesheet. The still taken a moment later
(`desktop-00-tactical-and-ops-side-by-side.png`) is styled and shows the normal
two-column layout. This check deletes its dist dir and compiles from cold on
every run, and it has no stylesheet guard (see above). Later layout reads in
the same run measured the styled page.

## Ops graphic

Round 1 recorded 185 CHECK_OK and 2 CHECK_FAIL here, "desktop delayed" and
"phone delayed: the Ops graphic shows the scenario" (`data-live=false
data-runs=0`), and the same on the baseline. The repair round reproduced both
on both trees and found the cause (`ops-check-diagnosis.txt`). In the delayed
scenario the check waits until every `[data-provider]` on the page is marked
delayed. The weekly allowance tracker (c4722f71, already in the baseline
10a92454) puts three `[data-provider]` rows of its own on the same page
(`dashboard/src/components/bridge/allowance-tracker.tsx`), with no trouble
mark. Every node of the map was marked delayed, and the map read live=false
with its spokes drawn, but the wait timed out on those rows, so no tree could
pass it. main fixed the same wait in 1785ea59 (task 001ca237) by scoping it to
`.dispatch-map`. This branch takes that hunk verbatim (3 changed lines, the
only change to the script).

With the fixed script (sha256 5946afb6), CHECK_OUT and CHECK_PACKAGE in a
scratch folder, and the same node, Next and Chrome:

- candidate (this worktree with the repair round's changes, run again at the
  end of the round on the final source; the log names that source by the
  sha256 of `git diff 8f914381` outside this folder, e24f61b9...): 187
  CHECK_OK, 0 failed, CHECK_RESULT pass (`ops-check-candidate.txt`)
- baseline (a `git archive` of 10a92454 with the same script): 187 CHECK_OK,
  0 failed, CHECK_RESULT pass (`ops-check-baseline.txt`)

Both runs report the same 197 check lines in the same order. The 13 lines that
differ hold clock values only: the flow marker's dash offset between two
frames, run start times and elapsed minutes, queued ages, and the main
viewer's connection badge. The badge reads RECONNECTING on some page loads of
either tree: in this pair, twice on the baseline where the candidate read LIVE
and once on the candidate where the baseline read LIVE
(`ops-check-diagnosis.txt`, part 3). The round's first candidate run, before
the step-frame change below, gave the same 187 CHECK_OK and pass. With
CHECK_PACKAGE redirected, nothing was written into
`docs/reviews/2026-11-24-ops-panel-compact/`.

## Step frames: copies told apart by each run's counter and its Praxis process

The repair round removed the three 200-entry windows (the relay's step-frame
ids, the store's frame ids and its ended runs); nothing is evicted by count
any more. The relay and the store tell a copy from news by each run's own
frame counter, and keep one entry per run id, replaced by that id's next run.

The counter lives in Praxis memory. After a Praxis restart, the run Praxis
adopts gets a new recorder, backfilled from the run log, whose counter starts
again from 1 under the same run start time. So Praxis now sends the time its
process started on every run in a frame and on its run-steps list
(`RUN_STEPS_EPOCH` in `Praxis/src/executors/run-steps.ts`, read as the
executors load at boot), and a run's frames are ordered by that first and by
the counter second. A run that names no process counts as 0, older than any
process that does. What is kept, and until when:

- relay (`server/routes/praxis-stream.js`): for the newest Praxis process
  whose frames reached it, each run id's latest run start and counter. A
  frame from an older process is a duplicate. When a newer process speaks,
  everything kept is dropped.
- store (`dashboard/src/lib/task-run-steps.ts`): for the newest process, each
  run id's feed while its run is live, and for each run id the start time of
  its last run that ended. A frame or list from an older process changes
  nothing. A newer process's first frame forgets the ended runs and reads the
  list again. A list from the current process ends only that process's runs;
  a run only an earlier process sent is dropped with no end on record, so the
  adopted run's next frame brings it back.

So the relay holds at most the runs of one Praxis process, and the store the
runs of one Praxis process for as long as the page is open.

Reproductions (scratch scripts, their output quoted):

- relay, a copy after 200 later frames: round 1 accepted the copy and fanned
  it out again (`second copy of frame 1: {"ok":true,"accepted":1,"duplicates":0}`,
  `frame 1 fanned out to Socket.IO 2 time(s)`); the final relay counts it as
  a duplicate (`{"ok":true,"accepted":0,"duplicates":1}`,
  `frame 1 fanned out to Socket.IO 1 time(s)`).
- store, a snapshot read that began before a run ended and answers after 200
  more runs ended: round 1 put the run back on its card (`t0 ended before the
  read answered`, 0 of 1 pass); the final store keeps it off (1 of 1 pass).
- relay, a Praxis restart: process 1 sends frames 1 to 5 of a run, process 2
  frames 1 and 2 of the same run, then a late copy of process 1's frame 5
  arrives. Round 1 relayed both new frames by remembering frame ids
  (`process 2 frames fanned out: 2 of 2`). Counters alone, as this round
  first had them, took process 2's frames for copies (`process 2 frames
  fanned out: 0 of 2`, exit 1), which would have frozen every card after a
  Praxis restart; the code review caught it. The final relay: `2 of 2`, and
  the late copy counted as a duplicate, so frame 5 went out once in all
  (exit 0).
- store, the same restart: the four restart tests in `task-run-steps.test.ts`
  fail on the counters-only store (14 pass, 4 fail; the first failure reads
  "the new recorder's steps, not merged with the earlier process's") and pass
  on the final one (18 of 18).

The unit tests carry all of this. `server/__tests__/praxis-stream.test.js` and
`dashboard/src/lib/__tests__/task-run-steps.test.ts` hold the 1000-frame and
1000-ended-run cases and the restart cases ("takes a restarted Praxis's frames
as news though their counters start again, and anything later from the
process before as late"). `server/__tests__/praxis-run-steps-proxy.test.js`
checks that the list's process passes through the relay. In Praxis,
`tests/run_steps.test.ts` checks "a recorder rebuilt after a restart counts
from 1 again, so every frame and the snapshot name the Praxis process".

## Test suites and build

Repair round, on the worktree and the Praxis checkout with the round's final
changes:

- dashboard `npm test`: 1620 of 1620 pass. `tsc --noEmit`: clean
- dashboard production build, `NEXT_DIST_DIR=.next-verify npm run build` in a
  scratch copy refreshed from the worktree at the end of the round, with real
  node_modules (`dashboard/src`, `dashboard/scripts` and the build
  configuration compared with the worktree: identical; removed afterwards):
  exit 0, compiled, TypeScript passed, 31 of 31 pages
- server jest (praxis-stream, praxis-stream-reconnect, ai-chat-praxis-stream,
  praxis-run-steps-proxy): 4 suites, 34 tests pass
- Praxis `npm test` on the 17 suites that cover runs, steps, redaction, the
  stream and the route inventory: 265 tests pass (11 in the runner's serial
  group, 254 in the rest). `tsc --noEmit`: clean. `npm run check:encoding` on
  the 3 changed files: "Encoding scan passed: 3 text files checked"

Round 1, still standing:

- dashboard `npm test` at e90c8e00: 1612 of 1612 pass, including the two
  Displays-button tests. Laid over a scratch archive of 4b5cbc8a, the
  floating-controls test file fails exactly its three new or changed tests
  (8 pass, 3 fail)

## Merged with main

TheNexus main is at fdf3b8ee (23 commits since the merge base 10a92454). One
file is changed on both sides, `dashboard/scripts/ops-graphic-browser-check.mjs`,
where this branch's one hunk is main's own (1785ea59). The worktree as it
stands after the round's last code change, written as a tree object through a
scratch index (no commit, the real index untouched; `git diff --quiet <tree>`
confirmed it equals the working tree), merges cleanly: `git merge-tree
--write-tree --merge-base=10a92454 main <tree>` exits 0, and in the merged tree
that script is byte for byte main's. The merged tree, unpacked in a scratch
folder with node_modules linked:

- dashboard `npm test`: 1654 tests, 1653 pass. The one failure is "the barrel
  re-exports exactly the pre-split export surface", which runs `git log` and
  fails without a `.git`. Neither side changed `dashboard/src/lib/nexus.ts`.
  Run alone with GIT_DIR pointing at this worktree's git dir (read-only `git
  log` and `git show`), its file passes 2 of 2. `tsc --noEmit`: clean.
- server jest: the eight suites that load the relay (`grep -l praxis-stream
  server/__tests__/*.js`), `ai-chat-praxis-stream`, and main's
  `cross-site-api-guard` and `document-media` suites: 11 suites, 115 tests
  pass.

Praxis main is at c3f04164 (8 commits since the task branch's merge base
b0bd44281). Two files are changed on both sides, `src/chat-cli-session.ts` and
`src/executors/index.ts`: round 1's step recorders on this side, main's model
ladder (e64035dac) on the other. The checkout as it stands, written as a tree
the same way (equal to the working tree), merges cleanly: `git merge-tree
--write-tree --merge-base=b0bd44281 main <tree>` exits 0. The merged tree,
unpacked in a scratch folder with node_modules linked:

- `npm test` on the 17 suites above plus `chat_cli_session`,
  `chat_cli_context`, `chat_cli_failure_receipts`, `executor_discovery`,
  `mid_light_ladder` and `model_status_board`: 373 tests, 372 pass. The one
  failure is webhook_routes_inventory's "the split routers register exactly
  the pre-split route surface plus the inventoried additions", which runs `git
  show 1cac649:src/webhook.ts` and fails without a `.git` (the runner passes
  no GIT_DIR to its workers). With the Praxis objects made readable in the
  scratch copy (`git init` there plus an alternates file), that suite passes
  4 of 4.
- `tsc --noEmit`: clean.
