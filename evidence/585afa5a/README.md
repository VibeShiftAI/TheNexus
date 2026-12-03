# Evidence: weekly allowance tracker redrawn as dials (task 585afa5a)

Produced by `dashboard/scripts/allowance-tracker-browser-check.mjs` on 2026-12-03.

- `before/`: the tree at main `fde8ab8d` (a `git archive` copy), same script with
  `CHECK_LABEL=before CHECK_DASHBOARD=<copy>/dashboard`. No assertions; it photographs the
  panel and records its heights and text.
- `after/`: this branch. 582 checks, all passing (`after/browser-check-output.txt`).

Each folder holds, for the scenarios live, mixed, unreported, expired and unavailable, at
desktop (1440x900) and phone (390x844):

- `<scenario>-<width>-praxis-core.png`: the Praxis Core panel at rest.
- `usage-state-<scenario>-<width>.json`: the usage state answer the page was showing in that
  screenshot. In the live scenario this is the real Praxis usage state, relayed to the page and
  saved in the same step.
- `report.json`: everything measured on the page, the expected figures worked out from the
  usage state, and (after only) the before and after heights per scenario under `heights`.

After only:

- `<scenario>-<width>-detail-<provider>.png`: the panel with that provider's dial focused, so
  its detail is showing (live, mixed and expired; all three providers).
- `live-<width>-activity-modal.png`: the orb's activity modal.

Phone heights, before to after (from `after/report.json`): the Praxis Core section went from
1007px to 769px in the live and mixed scenarios, 857px to 769px in unreported and unavailable,
and 911px to 769px in expired.

`test-summary.txt` is the tail of `cd dashboard && npm test`. `build-output.txt` is
`cd dashboard && NEXT_DIST_DIR=.next-verify npm run build`, run in a copy of this branch with
a real `node_modules` folder: in the Praxis worktree itself `dashboard/node_modules` is a
symlink out of the tree and Turbopack refuses it before compiling anything.
