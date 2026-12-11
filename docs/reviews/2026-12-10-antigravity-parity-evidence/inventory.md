# Antigravity parity: cross-surface inventory

Task f7c2a738 ("Offer Antigravity wherever Nexus offers Claude and Codex"), 2026-12-10.

- TheNexus: this worktree, QA baseline `3b08cb02`.
- Praxis: `/Volumes/Projects/.praxis-worktrees/f7c2a738-ac8b-4959-8297-2d1cc252a38c/Praxis`, starting head `3a07bf6a4`.

Unless a path says otherwise, `dashboard/...` and `server/...` paths are TheNexus and `src/...` and `tests/...` paths are Praxis. Line numbers are at the task's last commit.

## The rule

Wherever Nexus lets the operator choose between Claude Code and Codex, it also offers Antigravity, run through the agy CLI and not the Gemini API. Where hosted Gemini was already a choice (the agent backend's `gemini`, provider `google` in roles), it stays a separate choice with its own name.

- **Shared types.** `@praxis/contract`'s `ExecutorNameSchema` lists `antigravity` as an executor, and hosted Gemini is not an executor at all (`/Volumes/Projects/nexus-shared/src/entities/executor.ts:3`, unchanged by this task).
- **Agent backend.** `antigravity` and `gemini` are separate values (`server/routes/model-control.js:252`, `dashboard/src/lib/model-control.ts:188`), and each saves and reads back as itself, as primary and as fallback (`server/__tests__/model-control-route.test.js:358`; 9db64bb4). The chat backends have no Gemini (`dashboard/src/lib/model-control.ts:202`), and the route refuses one (`server/__tests__/model-control-route.test.js:325`).
- **Roles.** An Antigravity role is saved as `cli:antigravity/<model>@<level>`, apart from a hosted Gemini model of provider `google` (entry 9).

## Where the Antigravity models come from

- One list for every picker: `/Volumes/Projects/Praxis/data/model-registry.json`, which Praxis writes from `agy models`. Read on 2026-12-10: agy 1.5.27, generated 2026-12-10T13:00:07.804Z, 10 models (fields `executors.antigravity.cliVersion`, `.source`, `.fetchedAt`, `.models`). There is no hand-kept list.
- agy lists each thinking level as its own model. `gemini-4-neon` lists High, Medium and Low, each with its own display name ("Gemini 4 Neon (High)"). 5 of the 10 list no levels at all: `gemini-4-neon-xhigh`, `gemini-4-hydrogen-xhigh` and the three orchestrators.
- Most pickers show the display names, so a model and its level are picked together: the dispatch console, the schedule card, the chat views and the Antigravity default (entries 1 to 3 and 5). Three take the level elsewhere: a call-site role has its own level select (entry 9), a ladder position runs the level its position sets (entry 6), and a council seat names the model alone (entry 8).
- Praxis rewrites the file daily at 5:15 AM ET (`src/maintenance/executor-discovery.ts:960`, cron `15 5 * * *`, America/New_York), and on `POST http://127.0.0.1:54322/api/models/available/refresh` (loopback only). On boot it rewrites the file unless the file is under 24 hours old and its agy entry carries a `checkedAt` time and is not marked stale (`ensureModelRegistry`, `src/models/registry.ts:565`, the test at `:568`). The live file was written at 13:00 UTC, before Praxis main 8558cf761 (13:48 UTC) added that field, so its agy entry has none and the next Praxis boot rewrites it (which also folds agy's XHigh rows, entry 6).
- Nexus serves it at `GET /api/model-control/available-models` (`server/routes/model-control.js:498`); the dashboard reads it through `useAvailableModels` (`dashboard/src/hooks/use-available-models.ts`).
  - A registry with every list fresh is read once and reused. A stale or expired list is read again the next time a picker appears, and whenever the window comes back into view while a picker is on screen (`watchForReturn`, `dashboard/src/hooks/use-available-models.ts:57`; 9d7eb27b). So is a list that holds only older models, which the current-only pickers (entries 3 and 9) note (`needsAnotherRead`, `:277`; 9b0ca93a).
  - A list's age is judged at the moment it was read (`readAt`), not at render, so a page left open does not age a list it has not re-read.
  - Praxis writes the file under a temporary name and renames it into place (`writeModelRegistry`, `src/models/registry.ts:377-381`), so a read finds the old file or the new one, never part of one. If the file appears while the route is answering, the route serves it rather than a 404 with no reason (e7c2e14b). The route's 503 for a file that was readable a moment ago and is not now (`server/routes/model-control.js:510`; 9b0ca93a) is a guard that a rename does not reach in practice; the dashboard would treat it as a failed read and keep the list on screen.
  - A file that is missing or cannot be opened gets a 404 with the reason (`registryMissingReason`, `server/services/model-registry.js:50`). The dashboard then drops the list it showed and the pickers say what is missing, with the step that builds it (`dashboard/src/hooks/use-available-models.ts:102-103`).

## Clients

- Desktop: the dashboard in a browser or in the Mac app (localhost:3000). The browser check uses 1440x900.
- Phone: the Android app is a WebView shell around the same dashboard pages, so the phone surface is the dashboard at phone width. The browser check uses 390x844.
- The Tauri desktop shell hosts the dashboard and has no pickers of its own.

## How to read each entry

- **Status.** "Already offered" means the control offered Antigravity at the baseline: this task proved it end to end and changed only what the entry names. "Added" names the commits that added it.
- **Saves through.** The request a save sends, then the Praxis code that applies it.
- **Reopens.** How a reload shows the saved value.
- **Reaches agy.** Where the saved value becomes the agy command line, and the Praxis test that runs a stand-in agy and reads the arguments it was started with.
- **Tests.** Dashboard tests are under `dashboard/src/components/__tests__/` unless a path is given. The browser check is in `browser/` beside this file.

## 1. Task dispatch console

- **Where.** Task page `/task/<id>`, `TaskDispatchConsole` (`dashboard/src/components/task-view/dispatch-console.tsx`). Desktop and phone.
- **Status.** Already offered. `EXECUTOR_OPTIONS` (`dashboard/src/hooks/use-executor-models.ts:37`) is antigravity, codex, claude-code, openrouter, at the baseline and now.
- **Model and level.** agy display names from the registry, one per level, from `useExecutorModelOptions().optionsFor("antigravity")`.
- **Saves through.** `POST /api/praxis/dispatch/task` (`server/routes/praxis-stream.js:742`: operator proof, route check, model check), then Praxis `POST /api/dispatch/task`.
- **Reopens.** A dispatch is an action, not a setting. Its run appears in the console's run list with the CLI and the model the run reported, or "model not recorded" (f81ddc8c).
- **Reaches agy.** `src/executors/antigravity-cli.ts:968-976` resolves the picked display name against the registry, and `:324` passes it as `--model`. No `--effort` is sent: the level is in the name. `tests/antigravity_ladder_process.test.ts:123` (fadcc7004) dispatches "Claude Opus 5.5 (High)" and reads exactly that after `--model` in the stand-in agy's arguments.
- **Added by this task.**
  - A note when the agy list is stale or missing (f81ddc8c, `dashboard/src/components/task-view/dispatch-console.tsx:712`), from the list state `useExecutorModelOptions` gives each CLI (fbcee125).
  - Run rows that name the CLI and the model (f81ddc8c).
  - For an agy run, a note in place of the follow-up box that says why and what to do instead (f81ddc8c; its reason corrected in d30d5a7f). Praxis takes follow-up replies only for Claude Code and Codex runs (`FOLLOW_UP_EXECUTORS`, `src/executors/follow-up.ts:60`), and its follow-up route refuses any other executor (`src/routes/dispatch.ts:330-333`). The words of that refusal, and the comment at `src/executors/follow-up.ts:20`, say the agy CLI has no session resume; that is out of date, since Praxis's council continues agy conversations with `agy --conversation` (`src/council/cli-seat.ts:877`, `:1029`). Both are Praxis main's, unchanged by this task.
- **Tests.** `dispatch-console-antigravity-runs.test.mjs`, `dashboard/src/hooks/__tests__/use-executor-models.test.mjs`.

## 2. Schedule approval card

- **Where.** Inbox, `ScheduleHitlCard` (`dashboard/src/components/schedule-hitl-card.tsx`, mounted by `dashboard/src/components/hitl-card.tsx`). Desktop and phone.
- **Status.** Already offered. Each slot's executor select maps `EXECUTOR_OPTIONS` (`schedule-hitl-card.tsx:549`); its model select uses `modelOptionsFor(executor)` (`:556`).
- **Saves through.** `scheduleOverrides` (executors, models) in `POST /api/praxis/hitl/:id/resolve` (`server/routes/praxis-stream.js:599`), then Praxis `src/scheduler/approval.ts`:
  - the executor is checked against `ExecutorNameSchema.options` (`:934`, `:970`);
  - a new executor drops a router or task-lane model that no longer fits (`:981-985`);
  - a picked model becomes `slot.modelOverride` with `modelSource "human"` (`:1003-1004`).
- **Reopens.** The approved slot keeps `modelOverride` and `modelSource` (`approval.ts:888-890`). The slot's dispatch takes the same agy path as entry 1.
- **Added by this task.** Below the slots table, a note for each worker CLI currently chosen for a slot whose list is stale or missing (`schedule-hitl-card.tsx:790`; fbcee125, 708e4f3f). A reason shared by those CLIs, such as no registry file, is said once and names each of them.
- **Tests.** `schedule-card-model-catalog.test.mjs`.

## 3. Primary chat: settings and header

- **Where.**
  - Settings > Praxis Terminal: `ChatSettingsSection` (`dashboard/src/components/chat-settings-section.tsx`).
  - The main viewer header picker: `ChatModelControl` (`dashboard/src/components/bridge/chat-model-control.tsx`, mounted by `dashboard/src/components/bridge/praxis-core.tsx`).
  - Both read and write one store (`dashboard/src/lib/chat-config-store.ts`). Desktop and phone.
- **Status.** Already offered. `CHAT_BACKENDS` (`dashboard/src/lib/model-control.ts:202`) is claude-code, codex, antigravity, off, the same list as Praxis `src/chat-cli-session.ts:109`.
- **Model and level.** `antigravityModel` comes from the agy list. Thinking choices come from `agyChatThinkingTiers` (`server/routes/model-control.js:146`): only Default for a model picked with its level, otherwise Default plus the levels the model lists.
- **Saves through.** `PUT /api/model-control/chat-config` (`server/routes/model-control.js:564`). Praxis reads the chat executor and the chat model through 60-second caches (`src/chat-cli-session.ts:165`, `:256`), so a change applies from the first turn after its cached copy runs out, within a minute. Both views say so ("Applies on the next chat turn", `dashboard/src/lib/chat-config-store.ts:76`).
- **Reopens.** `GET /api/model-control/chat-config` (`server/routes/model-control.js:555`). A change in either view repaints the other.
- **Reaches agy.** `src/chat-cli-session.ts:3057` calls the agy runner, `runAgyTurn` (`src/executors/agy-turn.ts:77` resolves the model, `:94` passes `--model`, `:95` sends no `--effort` for a pinned variant). Default sends no level; `resolveAgyModelSelection` (`src/models/registry.ts:469`) then picks Medium, or the nearest lower level the model lists, or else its lowest level (`fitEffort`, `:185`).
- **Added by this task.**
  - On Model Control, the Antigravity default section says it also serves Antigravity chat unless chat settings name a model (`dashboard/src/app/model-control/page.tsx:821`; fe6dbbb4, which changed only that page).
  - An Antigravity thinking note in settings, whose example variant is read from the registry (`agyVariantExample`), and the stale or missing list note (fbcee125).
  - The settings note says what Default runs for a model with no level at or below Medium: its lowest level (`dashboard/src/components/chat-settings-section.tsx:211`; e47bd85c).
  - Both views suggest current models only, so a CLI whose list holds only older models gets the note too, naming that case (`chat-settings-section.tsx:177`, `dashboard/src/components/bridge/chat-model-control.tsx:270`; 9d7eb27b).
  - On a phone the header popover opens inside the window on both sides and scrolls rather than run past the bottom (`popoverPlacement`, `dashboard/src/components/bridge/chat-model-control.tsx:56`; ea9fba13). Its model buttons wrap a long name rather than cut it, because an agy name ends in its level ("Gemini 4 Carbon (High)") and a phone has no hover title (`:283`; 027b4bbb).
- **Tests.** `chat-model-control.test.mjs`.

## 4. Agent backend and fallback

- **Where.** Model Control, "Praxis Agent Backend" (`dashboard/src/app/model-control/page.tsx:704-743`). Desktop and phone.
- **Status.** Already offered, as primary and as fallback. `AGENT_BACKENDS` (`dashboard/src/lib/model-control.ts:188`) is codex, claude-code, antigravity, gemini. `gemini` is the hosted Gemini API and stays its own choice.
- **Saves through.** `PUT /api/model-control/agent-backend` (`server/routes/model-control.js:607`).
  - An Antigravity primary saves no fallbacks.
  - Another primary saves its chosen fallback (Antigravity allowed), then the rest of the list without Antigravity (`page.tsx:323-325`), so agy only runs where it was picked.
- **Reopens.** `GET /api/model-control/agent-backend` (`server/routes/model-control.js:598`).
- **Reaches agy.** `buildBackendChain` (`src/agent-dispatch.ts:127`) keeps an Antigravity primary on agy alone. It runs through `runAgyTurn` with the Antigravity default model (entry 5).
- **Added by this task.** Wording (fe6dbbb4): an Antigravity primary has no fallback, and a failed agy run is reported as failed. Beside that longer text the card's icon could shrink to a dot, so every Model Control card icon now keeps the 22 px it is drawn at (`size={22}`, 6c6c1547); step A2 of the browser evidence measures all seven at both widths.
- **Tests.** `server/__tests__/model-control-route.test.js:330` (an Antigravity primary round-trips) and `:358` (Antigravity and hosted Gemini each save as themselves; 9db64bb4); Praxis `tests/antigravity_agent_backend.test.ts:18` (an agy primary keeps its saved fallbacks and runs on agy alone); browser step A1.

## 5. CLI default models

- **Where.** Model Control, the Claude Code, Codex and Antigravity default sections. Desktop and phone.
- **Status.** Already offered. Routes `/api/model-control/claude-default`, `codex-default` and `antigravity-default` (`server/routes/model-control.js:381-410`; the last two come from one table at `:409-410`).
- **Reaches agy.** `getAntigravityDefaultModel` (`src/executors/antigravity-cli.ts:409`).
- **Added by this task.** A stale or missing list note at the end of each section (fbcee125). Its refresh command wraps only at a space or after a slash, so a phone never splits a word of it (6c6c1547).
- **Tests.** `server/__tests__/model-control-route.test.js`; `dashboard/src/components/__tests__/model-catalog-note.test.mjs` for the note.

## 6. Model ladder

- **Where.** Model Control, ladder card (`dashboard/src/components/model-ladder-settings.tsx`). Desktop and phone.
- **Status.** Added.
  - Nexus 6d89e4d3 offers agy models on each position.
  - Praxis 6125fff63 accepts them (`src/routing/ladder-settings.ts`, `src/routing/model-router.ts`, `src/scheduler/model.ts`).
  - This replaces the 2026-10-30 rule that kept Antigravity off the ladder, on Robert's 2026-12-10 request.
- **Saves through.** `PUT /api/praxis/models/ladder-settings` (`server/routes/praxis-stream.js:644`), then Praxis `/api/models/ladder-settings`.
- **Reopens.** `GET` of the same route (`:643`). `tests/antigravity_ladder.test.ts:221`: an Antigravity first choice and fallback save, reload from the file and resolve.
- **Reaches agy.** `tests/antigravity_ladder_process.test.ts:81` (fadcc7004): a dispatch pinned to Antigravity starts agy with the ladder model's variant for the position's level.
- **Older values.**
  - A pick agy stops listing runs the starting assignment, with a notice (`tests/antigravity_ladder.test.ts:245`).
  - The morning model check never moves a pick onto or off Antigravity (`:305`), and keeps a hand-picked Antigravity fallback when it moves the position's first choice, even one agy does not list that day (`:317`; `src/routing/ladder-settings.ts:919`).
- **Stale or missing list.** The card names the CLI whose list is stale or missing, with the next step (6f472bb0).
- **Fallback.** A position's fallback must run on a different CLI from its first choice. With three CLIs, a first choice moved onto a third CLI keeps its chosen fallback; only a first choice moved onto the fallback's own CLI resets the fallback to auto (`dashboard/src/components/model-ladder-settings.tsx:157-158`; 87dbfc2d).
- **Automatic behind an Antigravity first choice** is the newest version of the model the position starts on, so the fallback keeps the position's class (`currentStartingModel`, `src/routing/ladder-settings.ts:365`, which `automaticLadderFallback` calls, `:404`; Praxis a761104ca, 6b5a60a8e).
  - Positions 1 and 2 start on the newest light and mid model a CLI lists (Claude Code first), so those are what Automatic names there.
  - Positions 3 to 5 start on Opus 5.5, Opus 5.5 and GPT-6 Astra. Automatic names the newest version of that line on the same CLI, else that CLI's newest flagship, else the other CLI's, and the fixed model only when neither CLI lists a flagship.
  - With the live registry that is Haiku 5.5, Sonnet 5.5, Opus 5.5, Opus 5.5 and GPT-6.2 Astra (`stand-in-fidelity/compare-output.txt`, every case).
  - Before a761104ca it looked for the agy model's class on Claude Code, then Codex, and most Gemini ids read as flagships, which put Opus behind an agy pick at position 1. Until 6b5a60a8e positions 3 to 5 named their fixed models, so at position 5 Automatic named GPT-6 Astra, which the menus stopped offering once Codex listed GPT-6.2 Astra (`tests/antigravity_ladder.test.ts:279`).
  - Praxis serves it per position as `antigravityAutomaticFallbacks` (`src/routes/ops.ts:84`), and the card's Automatic option names it (`automaticFallbackFor`, `dashboard/src/components/model-ladder-settings.tsx:99`; Nexus 5a0d67ea changed the card's words to match).
  - Praxis main, before this task, offers no agy model on the ladder, and against it the card says nothing about Antigravity (`offersAntigravity`, `dashboard/src/components/model-ladder-settings.tsx:169`, used at `:180`; d30d5a7f; `model-ladder-settings.test.mjs:245`, on a reply in the shape main's `src/routes/ops.ts` serves). That includes agy's list: a stale or empty one changes nothing on main's ladder, so the card names it only for a Praxis that offers an agy model or serves `antigravityAutomaticFallbacks`, which a Praxis from a761104ca sends even while agy's list is empty and it offers no agy model; there the note says why (`ladderTakesAntigravity`, `model-ladder-settings.tsx:174`; 0879669c; `model-ladder-settings.test.mjs:420`, `:431`, `:442`). This task's Praxis commits from 6125fff63 to before a761104ca offer agy models but no per-position map; against one of those the card shows the per-model value it serves and says Automatic looks on Claude Code, then Codex.
- **Routing and ranks at an Antigravity position** (Praxis a761104ca, `src/routing/model-router.ts:263`).
  - The position's Claude Code and Codex slots hold its one Claude Code or Codex model and that model's own Automatic on the other CLI. A dispatch pinned to Claude Code or Codex there runs that position's model rather than another position's (`tests/antigravity_ladder.test.ts:457`).
  - An agy model ranks at the positions that name it, under any name an agy run records ("Gemini 4 Neon (High)", `gemini-4-neon`), so a delegated hop off an agy run is bounded like one off a Claude Code or Codex run (`ladderTiersForModel`, `src/routing/model-router.ts:359`; `tests/antigravity_ladder.test.ts:479`).
  - An agy pick goes on the request as the agy display name of the variant the position's level selects ("Claude Sonnet 5.5 (Medium)"), the name a day-plan slot already stores (`antigravityDispatchModel`, `src/executors/index.ts:687`, used at `:788`; Praxis 0a56d6d09). agy also lists `claude-` ids that are Claude Code's (it lists no `gpt-` ids), and a check that reads the bare id without the executor took agy's Claude Sonnet for Claude Code's: a correction hop off an agy run of it was refused as above its parent's ceiling. It now runs on agy, under the display name (`tests/antigravity_ladder.test.ts:617`). The routing ledger keeps the bare agy id.
- **The variant a hop runs.** A delegated or dispatched agy hop resolves the variant its own level names (`gemini-4-neon` at high is "Gemini 4 Neon (High)"), as the agy executor does with the same two values (`src/executors/destination-lanes.ts:106`, `src/executors/delegation-monotonicity.ts:1124`; `tests/antigravity_ladder.test.ts:544`).
- **Retries, hops and holds on Antigravity** (Praxis 3a0bec1d3). These follow the rules a Claude Code or Codex pin already had.
  - A retry or a delegated hop pinned to Antigravity never climbs above its position. It runs the nearest agy model at or below the position. When no position at or below names an agy model, it holds on the nearest one and does not run it (`antigravityModelForPosition(..., { atOrBelow: true })`, `src/routing/model-router.ts:1666`, used at `:2129`; `tests/antigravity_ladder.test.ts:413`, and a correction hop off an agy run, `:692`). A first attempt still takes the nearest agy model above when none is at the position (same test). Before, a retry could run a higher position's agy model, and a correction hop that picked one was refused as above its parent's ceiling.
  - The executor seam holds an agy pick that cannot start: agy parked, the model's quota group spent according to agy, or a pin with nothing at or below the position. The hold names the agy model by its display name, the reset when one is known, and the reason (`antigravityRoutingHold`, `src/executors/index.ts:475`, reached from `:434`; `tests/antigravity_ladder.test.ts:717`). The task dispatch path then saves a resume and opens an alert, as it does for a Claude Code or Codex hold (`src/antigravity/antigravity-tools.ts:3188-3204`, unchanged). Before, the seam held only Claude Code and Codex picks, so an agy pick that could not start was passed on to agy.
  - The saved resume waits on the quota agy reports for the held model, not on the Claude pool that an agy "Claude ..." name reads as (`src/executors/usage-limit-resume.ts:285`; `tests/usage_limit_availability_wait.test.ts:105`).
- **agy's XHigh rows.** Praxis main (8558cf761, before this task) reads `gemini-4-neon-xhigh` in `agy models` as Neon's `xhigh` level rather than a model of its own (`tests/antigravity_ladder.test.ts:168`). The live registry was written before that change and still lists the separate XHigh rows, so the menus offer them until Praxis next writes the file. Once it does, a pick saved on one of those rows runs the starting assignment with the notice above, and the same model is offered as "Gemini 4 Neon", which then runs at xhigh at positions 4 and 5.
- **Tests.** `model-ladder-settings.test.mjs`; Praxis `tests/antigravity_ladder.test.ts`, `tests/state_doc.test.ts`, `tests/mid_light_ladder.test.ts`, `tests/frontier_policy.test.ts`.

## 7. Model Status board

- **Where.** Model Control, Model Status (`dashboard/src/components/model-status-panel.tsx`, `dashboard/src/lib/model-status.ts`). Desktop and phone.
- **Status.** Added.
  - Nexus 532a6b0b shows agy positions, its circuit, quota holds and Release.
  - Praxis 854d0d353 reports Antigravity on the board and lets Release close its circuit (`src/usage/model-status.ts`, `src/usage/quota-restore.ts`).
  - Praxis f6b76a89d names a missing agy quota reading.
  - Nexus eb10d919: while agy cannot take a position's work, the Antigravity card says what runs there right now: the model and CLI the ladder runs instead, or that the position cannot dispatch (`whatPositionsRunNow`, `dashboard/src/lib/model-status.ts:230`). agy is drawn in fuchsia `#e879f9` (`:173`), its colour on LLM Activity, and a model agy lists without levels reads "no level" (`:183`).
  - Since Praxis a761104ca an Antigravity position's rung fills both CLI slots (entry 6), so what the board says the ladder names there lists the position's Claude Code and Codex models and the agy model, marked; an empty slot is left out, as an older Praxis's unnamed slot was (`nominalText`, `dashboard/src/lib/model-status.ts:193`; Nexus 58e8a643 changed only its comments). Praxis's state document names the same slots, with "none (no fallback of this class)" for an empty one (`src/memory/state-doc.ts:591`; `tests/state_doc.test.ts`).
- **Saves through.** Release sends `POST /api/praxis/usage/clear-limit` (`server/routes/praxis-stream.js:724`).
- **Reopens.** `GET /api/praxis/models/status` (`:722`).
- **Tests.** `model-status-antigravity.test.mjs`; Praxis `tests/model_status_board.test.ts`, `tests/usage_quota_pools.test.ts`.

## 8. Council seats and arbiter

- **Where.**
  - Seats: `CouncilBenchControls` (`dashboard/src/components/council-bench-controls.tsx`), on Model Control and on `/council`.
  - Arbiter pin: the dispatch station (`dashboard/src/components/bridge/dispatch-station.tsx`), on `/` and `/ops`.
  - Desktop and phone.
- **Status.**
  - Seats: already offered, from the seat list Praxis serves. Praxis's council policy decides which CLI models can sit (`isCouncilSeatEligible`, `src/council/bench-config.ts:88`, by the lines in `COUNCIL_LINES`, `:81`): Codex's Astra line (GPT-6 or newer), Claude Code's Opus (5 or newer) and Fable (5.1 or newer), and agy's Gemini lines other than Flash and Lite (version 4 or newer), each only while its CLI lists the model. The seat list is that policy applied to the registry, Codex first, then Claude Code, then agy, plus the seats saved benches use (`cliSeatMenu`, `:106`), and a save is held to the same rule (`assertSeatIsReachable`, `:192`).
  - With the live registry that is 11 of the 31 models the three CLIs list (Claude Code 13, Codex 8, agy 10), 5 of them agy's (`stand-in-fidelity/compare-output.txt`, council seats). agy's orchestrators and its Claude models are not seats, and neither is a bare `cli:antigravity` with no model (`:90`). Praxis main's policy, unchanged by this task.
  - Arbiter pin: added. Nexus 100e703c; Praxis 689238e73, where `src/council/arbiter.ts:23` lists `cli:antigravity` among the seats that can be pinned. The automatic rotation (`:27`) stays Claude Code and Codex, as before.
- **Saves through.** Seats: `POST /api/praxis/council/benches/:name` (`server/routes/praxis-stream.js:652`). Arbiter: `POST /api/praxis/council/arbiter` (`:647`), then Praxis `src/routes/council.ts`.
- **Reopens.** `GET /api/praxis/council/benches` (`server/routes/praxis-stream.js:651`) and `GET /api/praxis/council/arbiter` (`server/routes/praxis-stream.js:646`).
- **Reaches agy.** An Antigravity seat runs through `runAgyTurn` (`src/council/cli-seat.ts`).
- **Unavailable model.** A seat whose CLI no longer offers its model is flagged before a save is refused (ae8e3aa9).
- **Aggregator.** It lists only the subscription CLI seats, Antigravity among them, because Praxis refuses any other aggregator: best-free by name (`src/council/bench-config.ts:195-196`) and an OpenRouter slug through the seat check (`:200-203`). A bench saved earlier with a free aggregator keeps it visible, with a warning that Praxis will refuse to save the bench until a CLI seat is picked (`dashboard/src/components/council-bench-controls.tsx:164`, `:268`; 12b0cd8d). Free models stay offered as reference seats.
- **Stale or missing list.** The card names the CLI whose list is stale or missing, with the next step (6f472bb0).
- **Tests.** `council-bench-unavailable-seat.test.mjs`, `dispatch-station-arbiter.test.mjs`; Praxis `tests/council_arbiter.test.ts`.

## 9. Call-site roles

- **Where.** Model Control, Call-site roles (`dashboard/src/components/model-role-manager.tsx`). Desktop and phone.
- **Status.**
  - Models: already offered. The "Subscription CLIs" group comes from `cliAssignmentOptions()` (`server/services/model-registry.js`), which includes antigravity at the baseline.
  - Level select: added by 0e7eb147, for Claude Code, Codex and Antigravity.
- **Saves through.** `PUT /api/model-control/roles/:role` (`server/routes/model-control.js:961`), as `cli:antigravity/<model>@<level>`.
- **Reopens.** `GET /api/model-control/roles` (`:931`). A saved role reopens as its model and its level.
- **Reaches agy.** `tests/antigravity_role_process.test.ts:73` (8107e0b07): a role on `gemini-4-neon` at High starts agy with `--model gemini-4-neon-high` and no `--effort`.
- **Older values.**
  - A saved model the CLI no longer offers shows as saved.
  - A saved level the model does not list stays selected and reads "(model does not list it)" (`model-role-manager.tsx:187`).
  - A save from the picker keeps the role's description and creation time. The picker sends only the assignment, and at the baseline the save wrote over both, so every model or level change wiped the description; the browser check's A3 stills showed it. Fixed in a71f4b9c (`upsertModelRole`, `db/index.js:2088`; `server/__tests__/model-role-save.test.js:55`). A save that names a description still replaces it, and an explicit null still clears it (`:81`).
- **Stale or missing list.** The card names the CLI whose list is stale or missing, with the next step (6f472bb0). The group offers current models only, so a CLI whose list holds only older models is named too (`model-role-manager.tsx:131`; 9d7eb27b).
- **Phone.** When a role's name and both selects do not fit on one line, the selects wrap below the name, which stays whole; before, the level select squeezed the name to 0px wide (`model-role-manager.tsx:148`; ea9fba13). The line under the name, the lane a role resolves to and its description, wraps too: a CLI lane label ("CLI lane · antigravity · gemini-4-neon · high thinking") left no room for the description, which the line cut off with an ellipsis (`model-role-manager.tsx:153`; af47cb52).
- **Tests.** `model-role-manager.test.mjs`, `server/__tests__/model-roles.test.js` (an Antigravity role keeps its model and level apart from a hosted Gemini role).

## 10. Per-model thinking level

- **Where.** Model Control, per-model thinking level (`dashboard/src/app/model-control/page.tsx`).
- **Status.** Claude Code and Codex only, by design.
  - agy has no separate level for a pinned model: each level is its own model in `agy models`.
  - Praxis sends no `--effort` with a pinned variant (`src/executors/agy-turn.ts:71`, `:95`), and the dispatch path sends none at all (`src/executors/antigravity-cli.ts:314-326`).
  - An Antigravity row here would be a second control for what every agy picker already sets with the model.
- **The page says so** (`page.tsx:852`; fe6dbbb4, worded more plainly in 19875657), with an example variant read from the registry.

## 11. Reviewer

- **Where.** No Nexus control picks a reviewer, for Claude Code or Codex either, so there is no picker to extend. Praxis picks the reviewer.
- **Praxis.**
  - `QA_ASSIGNED_REVIEWER_POOL` (`src/orchestrator/qa-dispatch.ts:496`) is codex, claude-code, antigravity. It is used when `PRAXIS_EXECUTOR_ASSIGNMENT` is `on` or `reviewers` (`src/routing/executor-assignment.ts:58-65`); the live Praxis `.env` sets `reviewers`.
  - A task's declared reviewer may be antigravity (`src/orchestrator/task-facts.ts:34`).
- **Shown in Nexus.**
  - The QA review panel on the task page lists the reviewer's runs, the `task_dispatches` rows under `qa--<task id>`, each with its CLI and the model the row holds (`dashboard/src/components/task-view/qa-review-panel.tsx:127-143`; f81ddc8c). Those rows carry the model. In the live `nexus.db` on 2026-12-10, all 1703 QA runs started after 2026-08-21T20:45Z hold one (agy 151, Claude Code 458, Codex 1094); the 482 that hold none all started then or earlier. "model not recorded" is shown for such a row.
  - The evidence dossier's QA verdict comes from Praxis's verification record, which names the reviewer's CLI and not its model. `server/services/task-evidence.js` takes the model from the reviewer run the record binds to, and only when that run is the named reviewer's (`:340-345`); with no such run the dossier says "model not recorded".
  - The dossier says "model not recorded" only when the record has the field and it is empty. An older API that sends no model field gets no model clause, rather than a claim about the record (`dashboard/src/components/task-view/evidence-dossier-panel.tsx:48`; 9676cdb6).
  - The counts, read-only: `sqlite3 -readonly nexus.db "select executor, count(*), sum(model is null or trim(model)='') from task_dispatches where task_id like 'qa--%' group by executor"`, with `and started_at > '2026-08-21T20:45:22.454Z'` for the later runs.
- **Tests.** `reviewer-identity.test.mjs`, `server/__tests__/task-evidence.test.js`.

## 12. Run history

- **Surfaces.**
  - Ops: `dashboard/src/app/ops/page.tsx`, `RunModelLabel`, which wraps a long name rather than cutting it. On a phone a run row wraps its title to the next line, so the chips, model line, title and time stay inside the row (`dashboard/src/app/ops/page.tsx:348`; ea9fba13). The title itself keeps the one-line cut it had at the baseline, with the full title or summary in its hover title (`:362`).
  - The executor drill-down: `dashboard/src/components/bridge/executor-detail.tsx`, opened from the dispatch station.
  - The dispatch map: `dashboard/src/components/bridge/dispatch-map.tsx`.
  - LLM Activity: `dashboard/src/app/llm-activity/page.tsx`, Antigravity in fuchsia `#e879f9`.
  - Commit attribution: `server/routes/projects.js`, "Antigravity" instead of "Gemini" (23abca4a).
- **The model line** (`dashboard/src/lib/run-model-line.ts`) shows the model a run reported.
  - For an agy name without a level, it says the run's level was not recorded.
  - For a model agy lists without levels ("Gemini 4 Neon (XHigh)"), it says the name is all there is to know about the level.
  - The requested model's label adds a level only when the registry confirms it: the level in the requested variant's name, or a stamped level the requested model lists. It never adds a level twice and never prints Praxis's "default" stamp as a level (`antigravityRequestedLevel`, `dashboard/src/lib/run-model-line.ts:156`; 4a212a76).
- **Tests.** `run-model-labels.test.mjs`, `dispatch-map.test.mjs`, `llm-activity-antigravity.test.mjs`, `dashboard/src/lib/__tests__/run-model-line.test.ts`, `server/__tests__/activity-attribution.test.js`.

## 13. Quota and tokens

- **Usage panel** on Model Control (`dashboard/src/components/usage-routing-panel.tsx`). It has an Executor column. When the agy quota probe has no reading, it says which case applies (probe unavailable, or nothing observed yet) and what happens next (30d39c37), with `agy usage --json` set as one code span that does not break across lines (c378ca1d).
- **Allowance dial** in the bridge core (`dashboard/src/components/bridge/allowance-tracker.tsx`, `measuredGap`) and **token usage** (`dashboard/src/app/api/token-usage/token-usage-service.ts`, `signalMissing`; `dashboard/src/lib/token-usage.ts`, `antigravityTokenGap`). A missing Antigravity token count reads as a named gap, not as zero.
- **Power station** on the bridge (`dashboard/src/components/bridge/power-station.tsx:68`; b21e28ac). Antigravity's token figure reads 0 when the body says agy was idle (`antigravity: null`: the ledger was read and no run happened today), `~N` when the count is estimated, and "Unknown" when there is no signal (`fmtTokens`, `dashboard/src/lib/token-usage.ts:50`). Its colour is fuchsia, as on LLM Activity.
- **Running dev servers.** The token-usage service is shared across hot reloads under a versioned key. The key moved to v4 so a running `next dev` starts a fresh service that knows `signalMissing`, rather than keep one built before it (`token-usage-service.ts:872`; 6073994f).
- **Tests.** `usage-antigravity-quota.test.mjs`, `usage-routing-risk.test.mjs`, `allowance-antigravity-tokens.test.mjs`, `power-station-antigravity-tokens.test.mjs`, `dashboard/src/lib/__tests__/token-usage-antigravity.test.ts`, `dashboard/src/app/api/token-usage/__tests__/token-usage-service.test.ts`.

## Actionable states (criterion 3)

| State | Where it shows | What it tells the operator | Source |
| --- | --- | --- | --- |
| Expired catalog | Every picker of CLI models: dispatch console, schedule card, chat settings and header, CLI default sections, call-site roles, ladder, council seats (entries 1 to 3, 5, 6, 8, 9) | Which CLI's list is stale and why, when it was last read, that Praxis reads it again daily at 5:15 AM ET, and the refresh command, which wraps only at a space or after a slash | `ModelCatalogNote` and, for the pickers offering every CLI at once, `ModelCatalogNotes` (`dashboard/src/components/model-catalog-note.tsx`; fbcee125, 6f472bb0, 6c6c1547). Expired after 26 h (`dashboard/src/hooks/use-available-models.ts:201`; 9d7eb27b). Praxis rewrites the file on boot once it is 24 h old, or when its agy entry has no `checkedAt` time or is marked stale (`src/models/registry.ts:565`, `:568`), and the daily write at 5:15 AM ET can land more than 24 h after the last: the day clocks fall back is 25 h long, and the check waits up to 15 minutes for busy CLIs (`src/maintenance/executor-discovery.ts:601`) before it writes (`:686`). An older file means a daily check did not write it |
| Older models only | Chat settings and header suggestions; call-site roles (entries 3, 9), which offer current models only | That the registry lists only older models for that CLI, which this picker does not offer, and Praxis's refresh problem when there is one | `modelCatalogStatus(..., { currentOnly: true })` (`dashboard/src/hooks/use-available-models.ts:248`; 9d7eb27b) |
| Missing catalog | The same pickers as an expired catalog | The server's reason (no file yet, or unreadable) and the command that builds it now. A failed request points at the Nexus API instead, and says the dashboard asks again when a picker next appears or the window comes back into view. A picker offering every CLI says a registry-wide reason once | `server/services/model-registry.js:50`, returned by `server/routes/model-control.js:501-502`; `model-catalog-note.test.mjs`; `dashboard/src/hooks/__tests__/use-available-models.test.mjs` |
| Unavailable model | Council seats and aggregator; call-site roles; ladder | Seat flagged before a save is refused; a free aggregator flagged as one Praxis will refuse; a saved model shown as saved; "(model does not list it)" for a level; the ladder runs the starting assignment and says so | ae8e3aa9, 12b0cd8d; `model-role-manager.tsx:187`; `tests/antigravity_ladder.test.ts:245` |
| Antigravity model cannot start | Inbox, as the executor alert Praxis already raises for a held Claude Code or Codex dispatch ("Hold or transfer in Inbox", `dashboard/src/lib/alert-action.ts:132`) | The dispatch is held, not started. The alert names Antigravity and the held model's display name ("Original Executor: Antigravity / Claude Opus 5.5 (High)"), why it cannot run ("Token quota exhausted." when agy reports the model's quota group spent, otherwise the hold's reason, such as agy parked or a retry with no agy model at or below its position), the expected restoration time or "Unknown", and offers to hold or transfer. A held dispatch resumes once agy is back and agy reports the model's quota group usable. The alert is filed under agy's own quota pool whatever model it holds, so an agy alert on a Claude model neither takes over Claude Code's quota notice nor keeps one from opening | Praxis 3a0bec1d3: `antigravityRoutingHold` (`src/executors/index.ts:475`; `tests/antigravity_ladder.test.ts:692`, `:717`) and the resume wait (`src/executors/usage-limit-resume.ts:285`; `tests/usage_limit_availability_wait.test.ts:105`). The path a hold feeds is unchanged (`src/antigravity/antigravity-tools.ts:3188-3204`). Praxis f2586ddcd: the pool, `antigravity:unknown` for every agy alert (`quotaAlertPool`, `src/quota-yellow-alert.ts:69`; `tests/quota_yellow_alert.test.ts:126`, `:136`; `tests/yellow_alert.test.ts:146`), where reading the model's name had put an agy "Claude ..." alert in Claude Code's pool; and the executor's name in the alert, "Antigravity" where it said "antigravity" (`src/yellow-alert.ts:83`) |
| Model not reported | Records: dispatch console run rows, QA review panel, evidence dossier, usage panel, LLM Activity. Live runs: Ops, executor drill-down | Records say "model not recorded" when the record holds no model; a record from an API that sends no model field gets no model clause. Live runs say "model not reported" with the reason (the CLI has not reported it yet, or did not for this run) and, for agy, why the level is unknown | f81ddc8c, fbcee125, 9676cdb6; `dashboard/src/lib/run-model-line.ts` |
| Missing usage signal | Model Status board; usage panel; allowance dial; token usage; power station | Which case applies and what comes next, instead of zero. The power station reads 0 only when Praxis says agy was idle today, and "Unknown" without a signal | f6b76a89d, 30d39c37, b21e28ac |

## Older saved values

- **Chat.** A saved chat model stays in the picker even when the current list no longer offers it (`chatModelChoices`, `dashboard/src/lib/chat-config-store.ts:47`; `chat-model-control.test.mjs:427`, `:449`).
- **Roles.** A saved role reopens as its model and its level. A saved assignment the picker does not offer stays visible as saved (`model-role-manager.test.mjs:134`, `:191`, `:203`). A save from the picker keeps the role's description and creation time (entry 9; a71f4b9c).
- **Council.** A seat whose model is no longer offered is flagged, not dropped. A free aggregator saved before this task stays selected and visible, flagged as one Praxis refuses (`council-bench-unavailable-seat.test.mjs`).
- **Ladder fallback.** A saved fallback survives a first-choice change unless the new first choice runs on the fallback's own CLI (entry 6).
- **Ladder.**
  - Saved Claude Code and Codex picks stay choices: each menu keeps every model it offered before and gains the agy models at the end (`tests/frontier_policy.test.ts:108-116`, `tests/mid_light_ladder.test.ts:78-90`).
  - The starting assignment never picks an Antigravity model (`tests/frontier_policy.test.ts:155-156`).
  - An agy pick that agy stops listing runs the starting assignment, with a notice (`tests/antigravity_ladder.test.ts:245`).
  - A hand-picked Antigravity fallback stays saved when the morning model check moves the position's first choice (entry 6).
  - Older ladder shapes are read as before, with their notices (`parseLadderFile`, `src/routing/ladder-settings.ts:535-574`, the same code as at 3a07bf6a4).
- **Agent backend.** The save rule (`dashboard/src/app/model-control/page.tsx:318-327`) and `buildBackendChain` (`src/agent-dispatch.ts:127`) are as at the baseline, so saved settings without Antigravity run as before.

## Browser evidence

- **Script.** `dashboard/scripts/antigravity-parity-browser-check.mjs`, with its isolated API and stand-in Praxis in `dashboard/scripts/antigravity-parity-check-api.cjs`. Run it from `dashboard/` with `node scripts/antigravity-parity-browser-check.mjs`; it takes about 70 seconds and removes everything it starts and writes, except the evidence in `browser/`.
- **What is real.** The dashboard pages of this worktree (a second `next dev` on its own port, in headless Chrome), the Nexus routers those pages call (on a temporary SQLite database) and a copy of Praxis's model registry stamped fresh.
- **What stands in.** Praxis itself: each route answers in the shape the real one serves, and the source of each shape is named beside its handler. The operator proof for a task dispatch is a synthetic signer; the dispatch gate after it is the real code. No request reached a live service port, and no CLI or dialog was started (`browser/report.json`, `isolation`).
- **How closely the stand-in follows Praxis.**
  - The replies steps A4, A5 and A6 read are checked against Praxis itself: the ladder (read and save), Model Status, the usage reply's Antigravity family and the council seat list. `stand-in-fidelity/compare.mjs` runs the stand-in and Praxis's own functions (`stand-in-fidelity/praxis-side.mts`) on the same registry, sends both the same ladder save, and compares the 20 groups of fields the dashboard reads from those replies. Run from the repo root with `node docs/reviews/2026-12-10-antigravity-parity-evidence/stand-in-fidelity/compare.mjs`.
  - Both sides start from the stand-in's state: no ladder saved, the last agy quota read failed a minute ago with no reading current, and an OpenRouter catalog that names no free model.
  - Its five cases: a ladder never saved, with every position marked as on its starting assignment; an agy first choice; a Codex list with no light model, so a position has no automatic fallback; an agy hand-picked fallback; and a save naming one position, which both refuse in the same words. A save sends all five positions, as the card does.
  - The replies are identical in all five, against Praxis 3a0bec1d3 and Nexus a7eedff7, with the stand-in, the Praxis side and the compare script as committed there (`stand-in-fidelity/compare-output.txt` names each file's git blob).
  - Nexus a7eedff7 brought the stand-in in line with what the review found. Before it, the stand-in's ladder began as a saved one, so no position was marked as on its starting assignment; it took a save naming only some positions; its agy row had no quota note where Praxis shows one; and its seat list put Claude Code first and left out the older models Praxis offers (Fable 5.1, Opus 5). Nexus d5d084ce had earlier matched its Automatic fallbacks, its reason for a missing one, and its Model Status rows.
  - Not modelled: runs recorded today (the board has no "ran today" rows, and the token figures are synthetic), a quota reading agy did report, the installed CLI versions Praxis checks a model against, and Praxis routes the checked pages do not call.
- **Widths.** 1440x900 for desktop and 390x844 for phone, where the Android app shows these same pages.
- **Result.** 2026-12-11 00:33:30 to 00:34:41 UTC: 553 checks passed and 0 failed, with 50 stills, each taken with the stylesheet applied and none taken again (`browser/check-output.txt`; every request is in `browser/requests.txt`). The run's tree was Nexus 819fd5ae with no uncommitted changes (`provenance` in `browser/report.json`).
- **Stills.** Each still's subject lies inside the window, and the sticky page header covers no part of its top edge: a subject centred under the header is moved below it first. The run history still also shows the row header that names the run (`inside` and `uncovered` per still in `browser/report.json`).
- **Nothing painted over a subject.** On a grid of 9 by 5 points laid 2 px inside each still's subject, no fixed or sticky element (the page header, the docks) is on top at any point. A point beyond the subject's rounded corners is not part of it, so it is listed rather than counted (`clear` per still in `browser/report.json`). Step D shows the check finds what does cover a subject: a transparent fixed probe planted over the left half of the header chat dialog is named over 23 of the 45 points, the count its 8 px corners leave, and without the probe nothing is named.
- **Steps**, each at both widths:
  - A1, the agent backend with Antigravity as primary, then as fallback (entry 4).
  - A2, the Antigravity default model, and every Model Control card icon at its 22 px (entries 4 and 5).
  - A3, a call-site role on an agy model at a level, kept across a reload, with the role name drawn whole and its description kept through both saves (entry 9).
  - A4, ladder position 4 on Antigravity, with Automatic naming the newest version of the model the position starts on (Opus 5.5, the newest Opus the registry copy lists), saved through the relay and kept (entry 6). Before the save every position says it runs its starting assignment; after it none does, since a save writes all five.
  - A5, an Antigravity council seat and aggregator, and the warning for a free aggregator (entry 8).
  - A6, the Antigravity card on Model Status, with the quota note Praxis writes when its last `agy usage --json` read failed and what to run, and the usage panel's quota gap (entries 7 and 13).
  - A7, the stale list note: one per card, none when the list is fresh, and its refresh command wrapping only at a space or after a slash (actionable states).
  - B, the task page's dispatch bar, run history (with the note on why an agy run takes no follow-up reply) and QA review (entries 1, 11 and 12).
  - C, a morning plan slot moved to Antigravity and approved (entry 2).
  - D, the chat settings and the header control, and the overlay check's planted probe (entry 3).
  - E, the Ops run's model line and the Antigravity arbiter pin (entries 8 and 12).
- **Not exercised here.** The agy process itself: the Praxis process tests named in entries 1, 6 and 9 start a stand-in agy and read its arguments. Also the real Praxis, which its own tests cover, the Mac and Android app shells, which host these pages, and Cloudflare Access.

## Not applicable

- `/codex`: a static page describing the three CLI crews; no pickers.
- `/agents`: no executor pickers.
- `/council`: lists sessions; its bench controls are entry 8.
- `dashboard/src/components/bridge/crew-flow.tsx`: imported by nothing (`dashboard/src/components/bridge/dispatch-map.tsx` is the live graphic).
- `dashboard/src/components/llm-activity-widget.tsx`: mounted nowhere. Its Antigravity colour was still set to fuchsia, so it matches if it comes back.
- The Tauri desktop pages and the retired native mobile screens: not reachable from the shipped apps, which host the dashboard.
- agy follow-up replies: Praxis takes follow-up replies only for Claude Code and Codex runs (entry 1), so for an agy run the console says so, and says to dispatch the task again, instead of offering a reply box.
