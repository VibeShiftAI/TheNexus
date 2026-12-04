# Task 488d899a: check results beside the live-feed evidence

Recorded 2026-12-03 on the final code of this branch: this TheNexus worktree and
the Praxis checkout made for the task
(`/Volumes/Projects/.praxis-worktrees/488d899a-0fce-4f19-97fa-1ab1740401cc/Praxis`).

## Tactical live feed, model line and status dock

`node dashboard/scripts/tactical-live-feed-browser-check.mjs` (default
CHECK_OUT, this folder): 87 CHECK_OK, 0 failed, CHECK_RESULT PASS. Every
assertion and its measured values are in `report.json`; the stills, the contact
sheet and `desktop-feed-updating.mp4` come from the same run.

The check takes every still and makes every layout read with the page's
stylesheet applied, and one of its checks fails if any still or read was made
without it. The run first committed here (f200c7a2) saved
`desktop-tactical-live-cards.png` as bare, unstyled HTML. That run's dev-server
log showed next dev compiling `/api/token-usage`, a route the home page calls,
at about that moment, and the hot update after such a compile is the likely
cause. The check now waits for the stylesheet before each still and read. It
takes a still again if the stylesheet was missing or changed while the still was
being taken. Both lists are in `report.json` under `styles`. In this run no
still was taken twice and nothing was unstyled.

## Document review page: floating controls

`scripts/document-review-qa/verify-floating-controls.mjs`, with
NEXUS_QA_DASHBOARD_DIR set to a scratch copy of this branch's dashboard (real
node_modules, sources compared file by file with the worktree):

- desktop cases (`NEXUS_QA_ONLY='^desktop'`, 8 window sizes and scales): 251 OK, RESULT PASS
- phone cases (`NEXUS_QA_ONLY='^phone'`, upright, scaled and landscape): 92 OK, RESULT PASS

Shots from those runs: `review-page-desktop-1440x900-controls.png`,
`review-page-desktop-1209x389-2x-controls.png`,
`review-page-phone-390x844-controls.png` and
`review-page-phone-landscape-844x390-controls.png`. The status dock reads
Offline in them because that check's isolated API (`api.cjs`) serves no socket
and no Praxis stream.

## Tactical dispatch flight (from bf889b8a)

`node dashboard/scripts/tactical-flight-browser-check.mjs`: 158 CHECK_OK,
CHECK_RESULT pass.

## Ops graphic

`node dashboard/scripts/ops-graphic-browser-check.mjs`: 185 CHECK_OK and 2
CHECK_FAIL, "desktop delayed" and "phone delayed: the Ops graphic shows the
scenario" (`data-live=false data-runs=0`). The same check run against a
`git archive` of the merge base 10a92454 (CHECK_DASHBOARD) gives the same 185
CHECK_OK and the same 2 failures with the same values, so they predate this
task.

## Test suites and build

- dashboard `npm test`: 1610 of 1610 pass, and again 1610 of 1610 after the
  stylesheet guard went into the browser check (the browser check scripts are
  not part of the suite); `tsc --noEmit`: clean
- dashboard production build, `NEXT_DIST_DIR=.next-verify npm run build` in the
  scratch copy `/Volumes/Projects/.scratch-488d899a/TheNexus/dashboard`
  (removed afterwards): exit 0, compiled, TypeScript passed, 31 of 31 pages
- server jest (praxis-stream, praxis-stream-reconnect, ai-chat-praxis-stream,
  praxis-run-steps-proxy): 4 suites, 32 tests pass
- Praxis, its checkout for this task: `npm test` on the 17 suites that cover
  runs, steps, redaction and the stream: 333 tests pass; `tsc --noEmit` clean;
  `npm run check:encoding` passed on the changed files
