# TheNexus map

## Role

TheNexus is the cockpit, not the orchestration runtime: it exposes the SQLite
task board and Praxis activity through an Express API and Next.js dashboard.
The adjacent Praxis runtime owns scheduling, dispatch, and production process
supervision; keep new orchestration there unless the change is specifically a
cockpit surface.

Fleet system map (generated, read-only): `/Volumes/Projects/shared-mind/system-map/SYSTEM-MAP.md`
shows the components, routes, scheduled jobs and cross-repo calls found in source
(its limits are listed in the map); rebuild it with
`npm run system-map` in Praxis, and keep TheNexus purpose lines in `system-map-notes.json`.

## Load-bearing map

- `server/server.js` — Express + Socket.IO entry point; mounts API routes and
  starts on `PORT` or `4000`.
- `server/routes/tasks.js`, `server/routes/projects.js`, and
  `server/routes/dispatches.js` — task-board, project, and dispatch APIs.
  `server/routes/praxis-stream.js` and the small proxy routes are the cockpit's
  seams to Praxis.
- `server/services/model-registry.js` — reads the model registry Praxis writes
  (`Praxis/data/model-registry.json`): the one list of models the Claude Code,
  Codex and Antigravity CLIs offer. Model pickers, effort tiers and the
  `/codex-models`, `/antigravity-models` and `/available-models` routes use it;
  do not add hand-kept model lists. Tests point `PRAXIS_MODEL_REGISTRY_PATH` at
  a fixture (`server/__tests__/fixtures/model-registry.js`). Model prices and
  the free OpenRouter list come the same way, from
  `Praxis/data/openrouter-catalog.json` via `server/services/model-prices.js`
  (no hand-kept price tables; tests use `fixtures/openrouter-catalog.json`).
  The role picker offers the registry's `cli:` models, the local model and the
  free OpenRouter rows that `syncModelSources()` keeps in `models`.
- `db/index.js` — SQLite facade (not a raw `better-sqlite3` connection), using
  `NEXUS_DB_PATH` or `nexus.db` and WAL mode. Route code needing raw SQL should
  follow `server/routes/fleet.js` and open its own connection.
- `dashboard/src/app/` — App Router pages; `dashboard/src/components/` is the
  UI; `dashboard/src/lib/` and `dashboard/src/hooks/` hold client data logic.
  `dashboard/next.config.ts` proxies `/api/*` to `NEXT_PUBLIC_API_URL` or
  `http://127.0.0.1:4000` (legacy HTTP localhost overrides are normalized through
  `@praxis/contract`; remote/TLS overrides are preserved).
- `services/praxis-mind-mcp/stdio.js` — stdio MCP entry point spawned per MCP
  client. Tools are grouped in `tools/{identity,vault,memory,brain,nexus}.js`;
  `lib/config.js` holds its backend and local-state configuration.
- `services/vault-watcher/index.js` — launchd-run daemon for
  `/Volumes/Projects/shared-mind`: regenerates vault projections/indexes and
  performs hourly git-sync checks. `node services/vault-watcher/index.js --once`
  regenerates once without watching.
- `@praxis/contract` is the sibling repo `../nexus-shared` (one copy). Both the
  root server (`file:../nexus-shared`) and the dashboard (`file:../../nexus-shared`)
  resolve it from there; after a contract change run `npm run build` in
  `nexus-shared` so consumers see the new `dist/`. The dashboard installs it
  as a real copy, not a symlink (`dashboard/.npmrc` sets `install-links=true`
  because turbopack refuses to resolve a symlink whose target is outside the
  repo), and npm does not refresh that copy on a plain install: after the
  rebuild also run `rm -rf node_modules/@praxis && npm install` in `dashboard/`.

## Runtime and commands

- API: from repo root, `npm start` (`node server/server.js`) serves :4000.
  `npm run dev` uses nodemon for local API iteration.
- Dashboard development: `cd dashboard && npm run dev` runs `next dev` on
  :3000 with development hot reload.
- Supervised dashboard on :3000: the Praxis supervisor
  (`Praxis/src/supervisor/index.ts`, `dashboardChildSpec`) spawns `npm run dev`
  in `dashboard/` when `PRAXIS_DASHBOARD_DEV=1`, which
  `~/Library/LaunchAgents/com.praxis.bot.plist` sets, so the live :3000 is a
  hot-reloading `next dev` serving the working tree (verified 2026-09-07). With
  the flag unset the supervisor runs `npm run start` instead, and `next start`
  does **not** compile source: rebuild with `npm run build` and restart the child
  before expecting :3000 to show a change. Either way the supervisor respawns
  the child on exit; do not start a second server by hand. The dev server can
  serve a stale `globals.css` chunk after a save it missed; `touch` does not
  help, but appending a newline to `dashboard/src/app/globals.css`, waiting a few
  seconds, and restoring the exact bytes re-emits the chunk without a restart.
- Dashboard production build: `cd dashboard && npm run build && npm run start`.
  For an isolated build that does not replace the default `.next`, use
  `cd dashboard && NEXT_DIST_DIR=.next-verify npm run build` (Next also appends
  `.next-verify/types/**/*.ts` to `dashboard/tsconfig.json`; discard that
  rewrite). `dashboard/.gitignore` ignores every `.next-*/` dist dir so verify
  builds never enter `git status` or a QA diff.
- Fleet-shared secrets: `server/utils/fleet-env.js` (called first in
  `server/server.js`) loads `/Volumes/Projects/.fleet-env`
  (outside every repo; template `/Volumes/Projects/.fleet-env.example`) before
  the repo `.env`. `GOOGLE_API_KEY` and `CORTEX_GATEWAY_KEY` live there once,
  shared with Praxis and TheCortex. Precedence: process env > fleet file >
  repo `.env`. Override the path with `FLEET_ENV_PATH`.
- Server tests: `npm test`; scope a server area with `npx jest server/<area>`.
- Dashboard tests: `cd dashboard && npm test`.
- MCP smoke start: `cd services/praxis-mind-mcp && npm start`; it speaks
  JSON-RPC on stdout, so diagnostics must stay on stderr.

## Conventions and gotchas

- Treat API route modules as factories with injected dependencies; keep
  `server/server.js` as the mounting/startup layer.
- Do not call `db.exec` or `db.prepare` on the facade imported from `db/`.
- The dashboard is a consumer, not an alternate API: preserve its `/api/*`
  proxy seam rather than hard-coding a second backend path.
- Keep security-sensitive MCP changes covered by the existing server tests,
  especially `server/__tests__/mcp-boundary-security.test.js`,
  `server/__tests__/praxis-mind-stateless-conformance.test.js` and
  `server/__tests__/praxis-mind-board-governance.test.js`. The only MCP server
  in this repo is praxis-mind. The [archived Local Nexus server](/Volumes/Projects/Backup/TheNexus-server-mcp-2026-09-04/server/mcp.js) was retired 2026-09-04 (M-1).
- Follow `docs/verification-protocol.md` for task evidence and quality gates;
  point to deeper documentation instead of copying it into this preload map.
- The review surface (`server/routes/documents.js`, `db/document-reviews.js`,
  `dashboard/src/components/document-review/`) accepts Markdown, text, code,
  JSON, HTML prototypes, SVG, images, video, audio, PDF and `.design.json`
  design packages; media rules, asset routes, readiness and direct editing are
  in `docs/contracts/review-media-and-design-packages.md`, the media model in
  `server/services/review-media.js`. Binary revisions are copied into
  `data/review-blobs/` (`NEXUS_REVIEW_BLOB_DIR`).
