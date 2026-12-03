# Evidence: weekly allowance tracker redrawn as dials (task 585afa5a)

Produced by `dashboard/scripts/allowance-tracker-browser-check.mjs` on 2026-12-03.

- `before/`: the tree at main `fde8ab8d` (a `git archive` copy), same script with
  `CHECK_LABEL=before CHECK_DASHBOARD=<copy>/dashboard`. No assertions; it photographs the
  panel and records its heights and text.
- `after/`: this branch, rerun after Robert's ruling of 2026-12-03 ("Lets get more dial, less
  bar"): each instrument now has a needle on a hub, a graduated scale and its figure in a window
  at the foot of the dial. 899 checks, all passing (`after/browser-check-output.txt`). Earlier
  reruns on this branch covered the QA repairs (exact percentages and the focused dial's
  accessible reading; the capture of the accessibility tree made single-pass).

How to read a dial in the after screenshots: the needle and the coloured arc both stand at the
share of the weekly allowance used; the white pin with a round head on the rim stands at the
share of the week gone. Needle past the pin is over pace (and the arc between them is drawn
wider); needle short of the pin is under pace. An outlined needle over a segmented arc is a
stale reading; a dotted scale with no pin has no reported reset time; a dashed empty scale with
a reset glyph and no needle is a window that has reset; a thin dashed ring with no scale is a
provider with no meter. Thinner arcs inside are the further weekly windows.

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

What assistive technology is given (after only), in `after/report.json`:

- `scenarios["<width> <scenario>"].spoken.ax`: the dials and meters as Chrome computed them
  (`Accessibility.getFullAXTree`): each dial's role, name and description, each meter's name and
  value. `spoken.dom` is the page's own statement of the same render (the elements each dial's
  `aria-describedby` names, and the meters' attributes).
- `scenarios[...].details.<provider>.accessible.focused`: the focused node in that tree while
  the dial has focus.
- Each capture of the tree is taken once, with the DOM's words read before and after it. There
  is no retry: `consistent` (on `spoken` and on `details.<provider>.accessible`) says whether the
  two DOM reads agreed, and when they do not the check fails and both reads are kept
  (`domBefore`, `dom`). In this run all 30 captures were consistent.
- `accessibilityControl`: a one-element control page read first. Chrome 158 reports a meter's
  value in single precision (37.917240142822266 for 37.91723847389221) and an empty value text
  whatever `aria-valuetext` says. So the meters' value text is proved as the attribute the page
  set, and the same words are proved from the tree as the focused dial's description.

Phone heights, before to after (from `after/report.json`): the Praxis Core section went from
1007px to 769px in the live and mixed scenarios, 857px to 769px in unreported and unavailable,
and 911px to 769px in expired.

`test-summary.txt` is the tail of `cd dashboard && npm test`. `build-output.txt` is
`cd dashboard && NEXT_DIST_DIR=.next-verify npm run build`, run in a copy of this branch with
a real `node_modules` folder: in the Praxis worktree itself `dashboard/node_modules` is a
symlink out of the tree and Turbopack refuses it before compiling anything.
