# Dispatch panel: live Local work, queue last (task 2ef98fde)

Internal QA evidence. Every screen uses the isolated fixture stack in
`dashboard/scripts/ops-graphic-browser-check.mjs`; no live job was started and no service was restarted.

| Command | Result |
| --- | --- |
| `node scripts/ops-graphic-browser-check.mjs` (in `dashboard/`) | 784 checks pass, 0 fail (`browser-check-output.txt`) |
| `npm test` (in `dashboard/`) | 1821 pass, 0 fail (1816 pass before the change) |
| `node node_modules/typescript/lib/tsc.js --noEmit -p .` (in `dashboard/`) | clean |
| `npx jest --runInBand server/__tests__/ingestion-control-route.test.js` | 3 pass |

Stills, left to right:

- `queue-states-desktop.png`: idle, delayed signal, occupied queue, executor trouble.
- `local-work-desktop.png`: overnight item on the local model; three concurrent rows (overnight item with a long
  title, a job that is not ingestion, a direct call); overnight item on a step with no local call; worker paused
  while finishing an item; spillover only (no row).
- `local-work-768-1024-1920.png`: overnight and concurrent at 768, concurrent at 1024 and 1920.
- `live-transition-desktop.png`: one open page, never reloaded: overnight, no local call, between items, concurrent, idle.
- `local-work-phone.png`: idle, overnight, no local call, between items, delayed.
