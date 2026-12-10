# Antigravity parity: cross-surface inventory

Task f7c2a738 ("Offer Antigravity wherever Nexus offers Claude and Codex"), 2026-12-10.

- TheNexus: this worktree, QA baseline `3b08cb02`.
- Praxis: `/Volumes/Projects/.praxis-worktrees/f7c2a738-ac8b-4959-8297-2d1cc252a38c/Praxis`, starting head `3a07bf6a4`.

Unless a path says otherwise, `dashboard/...` and `server/...` paths are TheNexus and `src/...` and `tests/...` paths are Praxis. Line numbers are at the task's last commit.

## The rule

Wherever Nexus lets the operator choose between Claude Code and Codex, it also offers Antigravity, run through the agy CLI and not the Gemini API. Where hosted Gemini was already a choice (the agent backend's `gemini`, provider `google` in roles), it stays a separate choice with its own name.

## Where the Antigravity models come from

- One list for every picker: `/Volumes/Projects/Praxis/data/model-registry.json`, which Praxis writes from `agy models`. Read on 2026-12-10: agy 1.5.27, generated 2026-12-10T13:00:07.804Z, 10 models (fields `executors.antigravity.version`, `.source`, `.models`). There is no hand-kept list.
- agy lists each thinking level as its own model. `gemini-4-neon` lists High, Medium and Low, each with its own display name ("Gemini 4 Neon (High)"). 5 of the 10 list no levels at all: `gemini-4-neon-xhigh`, `gemini-4-hydrogen-xhigh` and the three orchestrators. Pickers show the display names, so a model and its level are picked together.
- Praxis rewrites the file daily at 5:15 AM ET (`src/maintenance/executor-discovery.ts:960`, cron `15 5 * * *`, America/New_York), on boot when it is missing or older than 24 hours (`src/models/registry.ts:565`, `ensureModelRegistry(maxAgeMs = 24 * 3_600_000)`), and on `POST http://127.0.0.1:54322/api/models/available/refresh` (loopback only).
- Nexus serves it at `GET /api/model-control/available-models` (`server/routes/model-control.js:498`); the dashboard reads it through `useAvailableModels` (`dashboard/src/hooks/use-available-models.ts`).
  - A registry with every list fresh is read once and reused. A stale or expired list is read again the next time a picker appears, and whenever the window comes back into view while a picker is on screen (`watchForReturn`, `dashboard/src/hooks/use-available-models.ts:57`; 9d7eb27b).
  - A list's age is judged at the moment it was read (`readAt`), not at render, so a page left open does not age a list it has not re-read.
  - If Praxis writes the file while the route is answering, the route serves the new file rather than a 404 with no reason (e7c2e14b).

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
- **Reaches agy.** `src/executors/antigravity-cli.ts:968-976` resolves the picked display name against the registry, and `:324` passes it as `--model`. No `--effort` is sent: the level is in the name. `tests/antigravity_ladder_process.test.ts:122` (fadcc7004) dispatches "Claude Opus 5.5 (High)" and reads exactly that after `--model` in the stand-in agy's arguments.
- **Added by this task.**
  - A note when the agy list is stale or missing (fbcee125).
  - Run rows that name the CLI and the model (f81ddc8c).
  - For an agy run, a note in place of the follow-up box (f81ddc8c). Praxis refuses agy follow-ups (`src/routes/dispatch.ts:329-332`: "antigravity (agy) has no session resume").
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
- **Saves through.** `PUT /api/model-control/chat-config` (`server/routes/model-control.js:561`). Praxis picks the change up on the next turn; the header control says so.
- **Reopens.** `GET /api/model-control/chat-config` (`:552`). A change in either view repaints the other.
- **Reaches agy.** `src/chat-cli-session.ts:3057` calls the agy runner, `runAgyTurn` (`src/executors/agy-turn.ts:77` resolves the model, `:94` passes `--model`, `:95` sends no `--effort` for a pinned variant). Default sends no level; `resolveAgyModelSelection` (`src/models/registry.ts:469`) then picks Medium, or the nearest lower level the model lists, or else its lowest level (`fitEffort`, `:185`).
- **Added by this task.**
  - Wording that names which model runs and where agy's level lives (fe6dbbb4).
  - An Antigravity thinking note in settings, whose example variant is read from the registry (`agyVariantExample`), and the stale or missing list note (fbcee125).
  - The settings note says what Default runs for a model with no level at or below Medium: its lowest level (`dashboard/src/components/chat-settings-section.tsx:211`; e47bd85c).
  - Both views suggest current models only, so a CLI whose list holds only older models gets the note too, naming that case (`chat-settings-section.tsx:177`, `dashboard/src/components/bridge/chat-model-control.tsx:244`; 9d7eb27b).
- **Tests.** `chat-model-control.test.mjs` (16 tests).

## 4. Agent backend and fallback

- **Where.** Model Control, "Praxis Agent Backend" (`dashboard/src/app/model-control/page.tsx:704-743`). Desktop and phone.
- **Status.** Already offered, as primary and as fallback. `AGENT_BACKENDS` (`dashboard/src/lib/model-control.ts:188`) is codex, claude-code, antigravity, gemini. `gemini` is the hosted Gemini API and stays its own choice.
- **Saves through.** `PUT /api/model-control/agent-backend` (`server/routes/model-control.js:604`).
  - An Antigravity primary saves no fallbacks.
  - Another primary saves its chosen fallback (Antigravity allowed), then the rest of the list without Antigravity (`page.tsx:323-325`), so agy only runs where it was picked.
- **Reopens.** `GET /api/model-control/agent-backend` (`server/routes/model-control.js:595`).
- **Reaches agy.** `buildBackendChain` (`src/agent-dispatch.ts:127`) keeps an Antigravity primary on agy alone. It runs through `runAgyTurn` with the Antigravity default model (entry 5).
- **Added by this task.** Wording only (fe6dbbb4): an Antigravity primary has no fallback, and a failed agy run is reported as failed.

## 5. CLI default models

- **Where.** Model Control, the Claude Code, Codex and Antigravity default sections. Desktop and phone.
- **Status.** Already offered. Routes `/api/model-control/claude-default`, `codex-default` and `antigravity-default` (`server/routes/model-control.js:381-410`; the last two come from one table at `:409-410`).
- **Reaches agy.** `getAntigravityDefaultModel` (`src/executors/antigravity-cli.ts:409`).
- **Added by this task.** A stale or missing list note at the end of each section (fbcee125).
- **Tests.** `server/__tests__/model-control-route.test.js`.

## 6. Model ladder

- **Where.** Model Control, ladder card (`dashboard/src/components/model-ladder-settings.tsx`). Desktop and phone.
- **Status.** Added.
  - Nexus 6d89e4d3 offers agy models on each position.
  - Praxis 6125fff63 accepts them (`src/routing/ladder-settings.ts`, `src/routing/model-router.ts`, `src/scheduler/model.ts`).
  - This replaces the 2026-10-30 rule that kept Antigravity off the ladder, on Robert's 2026-12-10 request.
- **Saves through.** `PUT /api/praxis/models/ladder-settings` (`server/routes/praxis-stream.js:644`), then Praxis `/api/models/ladder-settings`.
- **Reopens.** `GET` of the same route (`:643`). `tests/antigravity_ladder.test.ts:178`: an Antigravity first choice and fallback save, reload from the file and resolve.
- **Reaches agy.** `tests/antigravity_ladder_process.test.ts:81` (fadcc7004): a dispatch pinned to Antigravity starts agy with the ladder model's variant for the position's level.
- **Older values.**
  - A pick agy stops listing runs the starting assignment, with a notice (`tests/antigravity_ladder.test.ts:201`).
  - The morning model check never moves a pick onto or off Antigravity (`:219`).
- **Stale or missing list.** The card names the CLI whose list is stale or missing, with the next step (6f472bb0).
- **Fallback.** A position's fallback must run on a different CLI from its first choice. With three CLIs, a first choice moved onto a third CLI keeps its chosen fallback; only a first choice moved onto the fallback's own CLI resets the fallback to auto (`dashboard/src/components/model-ladder-settings.tsx:133-134`; 87dbfc2d).
- **Tests.** `model-ladder-settings.test.mjs`; Praxis `tests/antigravity_ladder.test.ts`, `tests/mid_light_ladder.test.ts`, `tests/frontier_policy.test.ts`.

## 7. Model Status board

- **Where.** Model Control, Model Status (`dashboard/src/components/model-status-panel.tsx`, `dashboard/src/lib/model-status.ts`). Desktop and phone.
- **Status.** Added.
  - Nexus 532a6b0b shows agy positions, its circuit, quota holds and Release.
  - Praxis 854d0d353 reports Antigravity on the board and lets Release close its circuit (`src/usage/model-status.ts`, `src/usage/quota-restore.ts`).
  - Praxis f6b76a89d names a missing agy quota reading.
  - Nexus eb10d919: while agy cannot take a position's work, the Antigravity card says what runs there right now: the model and CLI the ladder runs instead, or that the position cannot dispatch (`whatPositionsRunNow`, `dashboard/src/lib/model-status.ts:227`). agy is drawn in fuchsia `#e879f9` (`:170`), its colour on LLM Activity, and a model agy lists without levels reads "no level" (`:180`).
- **Saves through.** Release sends `POST /api/praxis/usage/clear-limit` (`server/routes/praxis-stream.js:724`).
- **Reopens.** `GET /api/praxis/models/status` (`:722`).
- **Tests.** `model-status-antigravity.test.mjs`; Praxis `tests/model_status_board.test.ts`, `tests/usage_quota_pools.test.ts`.

## 8. Council seats and arbiter

- **Where.**
  - Seats: `CouncilBenchControls` (`dashboard/src/components/council-bench-controls.tsx`), on Model Control and on `/council`.
  - Arbiter pin: the dispatch station (`dashboard/src/components/bridge/dispatch-station.tsx`), on `/` and `/ops`.
  - Desktop and phone.
- **Status.**
  - Seats: already offered. A seat can be any `cli:` model, `cli:antigravity` included (`dashboard/src/lib/council.ts`, seat names).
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
- **Saves through.** `PUT /api/model-control/roles/:role` (`server/routes/model-control.js:958`), as `cli:antigravity/<model>@<level>`.
- **Reopens.** `GET /api/model-control/roles` (`:928`). A saved role reopens as its model and its level.
- **Reaches agy.** `tests/antigravity_role_process.test.ts:73` (8107e0b07): a role on `gemini-4-neon` at High starts agy with `--model gemini-4-neon-high` and no `--effort`.
- **Older values.**
  - A saved model the CLI no longer offers shows as saved.
  - A saved level the model does not list stays selected and reads "(model does not list it)" (`model-role-manager.tsx:184`).
- **Stale or missing list.** The card names the CLI whose list is stale or missing, with the next step (6f472bb0). The group offers current models only, so a CLI whose list holds only older models is named too (`model-role-manager.tsx:131`; 9d7eb27b).
- **Tests.** `model-role-manager.test.mjs`, `server/__tests__/model-roles.test.js` (an Antigravity role keeps its model and level apart from a hosted Gemini role).

## 10. Per-model thinking level

- **Where.** Model Control, per-model thinking level (`dashboard/src/app/model-control/page.tsx`).
- **Status.** Claude Code and Codex only, by design.
  - agy has no separate level for a pinned model: each level is its own model in `agy models`.
  - Praxis sends no `--effort` with a pinned variant (`src/executors/agy-turn.ts:71`, `:95`), and the dispatch path sends none at all (`src/executors/antigravity-cli.ts:314-326`).
  - An Antigravity row here would be a second control for what every agy picker already sets with the model.
- **The page says so** (`page.tsx:854`, fe6dbbb4), with an example variant read from the registry.

## 11. Reviewer

- **Where.** No Nexus control picks a reviewer, for Claude Code or Codex either, so there is no picker to extend. Praxis picks the reviewer.
- **Praxis.**
  - `QA_ASSIGNED_REVIEWER_POOL` (`src/orchestrator/qa-dispatch.ts:496`) is codex, claude-code, antigravity. It is used when `PRAXIS_EXECUTOR_ASSIGNMENT` is `on` or `reviewers` (`src/routing/executor-assignment.ts:58-65`); the live Praxis `.env` sets `reviewers`.
  - A task's declared reviewer may be antigravity (`src/orchestrator/task-facts.ts:34`).
- **Shown in Nexus.**
  - The QA review panel and the evidence dossier on the task page name the reviewer's CLI and model (f81ddc8c).
  - `server/services/task-evidence.js` takes a reviewer's model only from the run bound to that reviewer's CLI.
  - Praxis QA records hold the CLI but not the model, so those reviews read "model not recorded".
  - The evidence dossier says "model not recorded" only when the record has the field and it is empty. An older API that sends no model field gets no model clause, rather than a claim about the record (`dashboard/src/components/task-view/evidence-dossier-panel.tsx:48`; 9676cdb6).
- **Tests.** `reviewer-identity.test.mjs`, `server/__tests__/task-evidence.test.js`.

## 12. Run history

- **Surfaces.**
  - Ops: `dashboard/src/app/ops/page.tsx`, `RunModelLabel`, which wraps a long name rather than cutting it.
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

- **Usage panel** on Model Control (`dashboard/src/components/usage-routing-panel.tsx`). It has an Executor column. When the agy quota probe has no reading, it says which case applies (probe unavailable, or nothing observed yet) and what happens next (30d39c37).
- **Allowance dial** in the bridge core (`dashboard/src/components/bridge/allowance-tracker.tsx`, `measuredGap`) and **token usage** (`dashboard/src/app/api/token-usage/token-usage-service.ts`, `signalMissing`; `dashboard/src/lib/token-usage.ts`, `antigravityTokenGap`). A missing Antigravity token count reads as a named gap, not as zero.
- **Power station** on the bridge (`dashboard/src/components/bridge/power-station.tsx:68`; b21e28ac). Antigravity's token figure reads 0 when the body says agy was idle (`antigravity: null`: the ledger was read and no run happened today), `~N` when the count is estimated, and "Unknown" when there is no signal (`fmtTokens`, `dashboard/src/lib/token-usage.ts:50`). Its colour is fuchsia, as on LLM Activity.
- **Running dev servers.** The token-usage service is shared across hot reloads under a versioned key. The key moved to v4 so a running `next dev` starts a fresh service that knows `signalMissing`, rather than keep one built before it (`token-usage-service.ts:872`; 6073994f).
- **Tests.** `usage-antigravity-quota.test.mjs`, `usage-routing-risk.test.mjs`, `allowance-antigravity-tokens.test.mjs`, `power-station-antigravity-tokens.test.mjs`, `dashboard/src/lib/__tests__/token-usage-antigravity.test.ts`, `dashboard/src/app/api/token-usage/__tests__/token-usage-service.test.ts`.

## Actionable states (criterion 3)

| State | Where it shows | What it tells the operator | Source |
| --- | --- | --- | --- |
| Expired catalog | Every picker of CLI models: dispatch console, schedule card, chat settings and header, CLI default sections, call-site roles, ladder, council seats (entries 1 to 3, 5, 6, 8, 9) | Which CLI's list is stale and why, when it was last read, that Praxis reads it again daily at 5:15 AM ET, and the refresh command | `ModelCatalogNote` and, for the pickers offering every CLI at once, `ModelCatalogNotes` (`dashboard/src/components/model-catalog-note.tsx`; fbcee125, 6f472bb0). Expired after 26 h (`dashboard/src/hooks/use-available-models.ts:190`; 9d7eb27b). Praxis rewrites the file on boot once it is 24 h old (`src/models/registry.ts:565`), and the daily write at 5:15 AM ET can land more than 24 h after the last: the day clocks fall back is 25 h long, and the check waits up to 15 minutes for busy CLIs (`src/maintenance/executor-discovery.ts:601`) before it writes (`:686`). An older file means a daily check did not write it |
| Older models only | Chat settings and header suggestions; call-site roles (entries 3, 9), which offer current models only | That the registry lists only older models for that CLI, which this picker does not offer, and Praxis's refresh problem when there is one | `modelCatalogStatus(..., { currentOnly: true })` (`dashboard/src/hooks/use-available-models.ts:237`; 9d7eb27b) |
| Missing catalog | The same pickers as an expired catalog | The server's reason (no file yet, or unreadable) and the command that builds it now. A failed request points at the Nexus API instead, and says the dashboard asks again when a picker next appears or the window comes back into view. A picker offering every CLI says a registry-wide reason once | `server/services/model-registry.js:50`, returned by `server/routes/model-control.js:501-502`; `model-catalog-note.test.mjs`; `dashboard/src/hooks/__tests__/use-available-models.test.mjs` |
| Unavailable model | Council seats and aggregator; call-site roles; ladder | Seat flagged before a save is refused; a free aggregator flagged as one Praxis will refuse; a saved model shown as saved; "(model does not list it)" for a level; the ladder runs the starting assignment and says so | ae8e3aa9, 12b0cd8d; `model-role-manager.tsx:184`; `tests/antigravity_ladder.test.ts:201` |
| Model not reported | Records: dispatch console run rows, QA review panel, evidence dossier, usage panel, LLM Activity. Live runs: Ops, executor drill-down | Records say "model not recorded" when the record holds no model; a record from an API that sends no model field gets no model clause. Live runs say "model not reported" with the reason (the CLI has not reported it yet, or did not for this run) and, for agy, why the level is unknown | f81ddc8c, fbcee125, 9676cdb6; `dashboard/src/lib/run-model-line.ts` |
| Missing usage signal | Model Status board; usage panel; allowance dial; token usage; power station | Which case applies and what comes next, instead of zero. The power station reads 0 only when Praxis says agy was idle today, and "Unknown" without a signal | f6b76a89d, 30d39c37, b21e28ac |

## Older saved values

- **Chat.** A saved chat model stays in the picker even when the current list no longer offers it (`chatModelChoices`, `dashboard/src/lib/chat-config-store.ts:47`; `chat-model-control.test.mjs:427`, `:449`).
- **Roles.** A saved role reopens as its model and its level. A saved assignment the picker does not offer stays visible as saved (`model-role-manager.test.mjs:134`, `:191`, `:203`).
- **Council.** A seat whose model is no longer offered is flagged, not dropped. A free aggregator saved before this task stays selected and visible, flagged as one Praxis refuses (`council-bench-unavailable-seat.test.mjs`).
- **Ladder fallback.** A saved fallback survives a first-choice change unless the new first choice runs on the fallback's own CLI (entry 6).
- **Ladder.**
  - Saved Claude Code and Codex picks stay choices: each menu keeps every model it offered before and gains the agy models at the end (`tests/frontier_policy.test.ts:108-116`, `tests/mid_light_ladder.test.ts:78-90`).
  - The starting assignment never picks an Antigravity model (`tests/frontier_policy.test.ts:155-156`).
  - An agy pick that agy stops listing runs the starting assignment, with a notice (`tests/antigravity_ladder.test.ts:201`).
  - Older ladder shapes are read as before, with their notices (`src/routing/ladder-settings.ts:503-535`, unchanged code).
- **Agent backend.** The save rule (`dashboard/src/app/model-control/page.tsx:318-327`) and `buildBackendChain` (`src/agent-dispatch.ts:127`) are as at the baseline, so saved settings without Antigravity run as before.

## Not applicable

- `/codex`: a static page describing the three CLI crews; no pickers.
- `/agents`: no executor pickers.
- `/council`: lists sessions; its bench controls are entry 8.
- `dashboard/src/components/bridge/crew-flow.tsx`: imported by nothing (`dashboard/src/components/bridge/dispatch-map.tsx` is the live graphic).
- `dashboard/src/components/llm-activity-widget.tsx`: mounted nowhere. Its Antigravity colour was still set to fuchsia, so it matches if it comes back.
- The Tauri desktop pages and the retired native mobile screens: not reachable from the shipped apps, which host the dashboard.
- agy follow-up replies: Praxis has no agy session resume (entry 1), so the console says so instead of offering a reply box.
