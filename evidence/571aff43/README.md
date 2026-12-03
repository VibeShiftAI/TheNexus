# Evidence for task 571aff43: allowance tracker holds its shape without its stylesheet

All of it comes from `dashboard/scripts/allowance-tracker-browser-check.mjs`, run from a scratch copy on the
Projects volume against an isolated stack (stand-in Praxis, throwaway API on an empty database, its own `next dev`,
headless Chrome). Nothing here touched the live :3000 or :4000.

## Start here

| What | File |
| --- | --- |
| Styled desktop, at rest | `after/live-desktop-praxis-core.png` |
| Styled desktop, one detail open | `after/live-desktop-detail-claude.png` |
| Brand, yellow and red for all three providers | `after/colour-states-desktop.png` (phone: `after/colour-states-phone.png`) |
| Styled phone, at rest and open | `after/live-phone-praxis-core.png`, `after/live-phone-detail-claude.png` |
| Tracker rules absent, at rest | `after/live-desktop-unstyled-praxis-core.png`, `after/live-phone-unstyled-praxis-core.png` |
| The same pass on the merge c4722f71 | `before/live-desktop-unstyled-praxis-core.png` (the three black discs and the spilled detail text) |

## Runs

- `before/browser-check-output.txt`: the baseline pass on c4722f71 (records heights and the unstyled view; exit 0).
- `after/browser-check-output.txt`: the pass on this branch. 1768 checks, 0 failed, `CHECK_RESULT pass (after)`.
- `after/report.json`, `before/report.json`: every measurement behind the checks.
- `usage-state-*.json` in each folder: the usage state the stand-in Praxis served for each scenario.
- `build-output.txt`: `NEXT_DIST_DIR=.next-verify npm run build` in the scratch copy, exit 0.
- `dashboard-test-summary.txt`: `npm test` in the worktree, 1576 of 1576, and the typecheck.

## Scenarios

`live` (the figures this Mac's CLIs reported when the run started), `mixed` (stale, secondary windows, no reset
time), `unreported` (no weekly meter), `expired`, `unavailable` (usage state unreachable), and three colour
scenarios with every dial half way through its week: `under` (20, 35, 50), `ahead` (60, 70, 74) and `far`
(80, 90, 100). Each runs at desktop and phone width, and each ends with a pass in which every style rule naming an
`.allowance-` class is deleted from the page before the tracker is measured and photographed again.
