# Evidence for task 571aff43: allowance tracker holds its shape without its stylesheet

## Start here

| What | File |
| --- | --- |
| Styled desktop, at rest | `after/live-desktop-praxis-core.png` |
| Styled desktop, one detail open | `after/live-desktop-detail-claude.png` |
| Brand, yellow and red for all three providers | `after/colour-states-desktop.png` (phone: `after/colour-states-phone.png`) |
| Styled phone, at rest and open | `after/live-phone-praxis-core.png`, `after/live-phone-detail-claude.png` |
| Tracker rules absent, at rest | `after/live-desktop-unstyled-praxis-core.png`, `after/live-phone-unstyled-praxis-core.png` |
| The same pass on the merge c4722f71 | `before/live-desktop-unstyled-praxis-core.png` (the three black discs and the spilled detail text) |
| Over pace by a fraction of a point (repair round) | `repair-1/after/fraction-desktop-detail-claude.png`, `repair-1/after/fraction-phone-praxis-core.png` |

## Repair round 1: fractional overruns

The first round took "over pace" from the whole-point figure the label shows, so a dial less than half a point
ahead of the week stayed in its brand colour. The warning now goes by the unrounded shares: any margin ahead is
yellow, or red once the lead over pace is more than the allowance left. Such a dial reads "<1 pt over pace".

- `repair-1/reviewer-boundary-probe-output.txt`: the reviewer's probe, all six rows now matching.
- `repair-1/after/browser-check-output.txt`: the full pass on the repaired branch. 2005 checks, 0 failed.
  It adds a `fraction` scenario: Claude at 50.4% half way through the week (yellow), Codex at 99.95% (red) and
  Antigravity at 99.7% (yellow) with 99.6% of the week gone.
- `repair-1/before/`: the baseline pass on c4722f71 run again, so the new scenario has its own baseline heights.
- `repair-1/build-output.txt`, `repair-1/dashboard-test-summary.txt`: build exit 0 in the scratch copy; `npm test`
  1577 of 1577 in the worktree, and the typecheck.
- The other screenshots in `after/` are from round 1 and were not retaken; the repaired run's measurements for
  every scenario are in `repair-1/after/report.json`.

## Runs

Everything comes from `dashboard/scripts/allowance-tracker-browser-check.mjs`, run from a scratch copy on the
Projects volume against an isolated stack (stand-in Praxis, throwaway API on an empty database, its own `next dev`,
headless Chrome). Nothing here touched the live :3000 or :4000.

- `before/browser-check-output.txt`: the baseline pass on c4722f71 (records heights and the unstyled view; exit 0).
- `after/browser-check-output.txt`: the round 1 pass on this branch. 1768 checks, 0 failed, `CHECK_RESULT pass (after)`.
- `after/report.json`, `before/report.json`: every measurement behind the checks.
- `usage-state-*.json` in each folder: the usage state the stand-in Praxis served for each scenario.
- `build-output.txt`: `NEXT_DIST_DIR=.next-verify npm run build` in the scratch copy, exit 0.
- `dashboard-test-summary.txt`: round 1 `npm test` in the worktree, 1576 of 1576, and the typecheck.

## Scenarios

`live` (the figures this Mac's CLIs reported when the run started), `mixed` (stale, secondary windows, no reset
time), `unreported` (no weekly meter), `expired`, `unavailable` (usage state unreachable), three colour
scenarios with every dial half way through its week: `under` (20, 35, 50), `ahead` (60, 70, 74) and `far`
(80, 90, 100), and `fraction` (above). Each runs at desktop and phone width, and each ends with a pass in which
every style rule naming an `.allowance-` class is deleted from the page before the tracker is measured and
photographed again.
