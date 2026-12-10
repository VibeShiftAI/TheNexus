/**
 * SQLite Database Client for TheNexus
 * 
 * Local SQLite database via better-sqlite3.
 * Replaces the previous Supabase (PostgreSQL) client.
 * All operations are synchronous under the hood but wrapped
 * in async functions to preserve the existing API contract.
 */

const Database = require('better-sqlite3');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const { normalizeTaskBoardStatus, isTaskDone, MemberMemoryInputSchema } = require('@praxis/contract');
const { isDeepStrictEqual } = require('node:util');
const { prepareProjectPatch, projectQuestionRespondents, invalid: invalidProject, timestamp: projectTimestamp } = require('./project-data');
const { routeKnowledgeChangeWork } = require('./knowledge-change-work');
const { initializeProjectScopeDecisions, createProjectScopeDecisions } = require('./project-scope-decisions');
const { initializeProjectIntake, createProjectIntakeStore, fenceExternalIntakeChange } = require('./project-intake');
const { applyCheckpointTransition, applyCheckpointReopen, applyCheckpointTarget } = require('./project-checkpoints');
const { initializeMemberMemory, createMemberMemoryLedger } = require('./member-memory');
const { initializeMemberProfileProposals, createMemberProfileProposals } = require('./member-profile-proposals');
const { captureMemberDirectoryChange } = require('./member-directory-memory');
const { createMemberEvidence } = require('./member-evidence');
const { createMemberCommitments } = require('./member-commitments');
const { migrateUsageStats } = require('./usage-stats-migration');
const { initializeStakeholderPolicy, createStakeholderPolicy } = require('./stakeholder-policy');
const { createAgentReviewStore } = require('./document-agent-reviews');
const { initializeDocumentReviews, createDocumentReviewStore } = require('./document-reviews');
const { initializeClientAccess, createClientAccess } = require('./client-access');
const { initializeWorkAdmission, createWorkAdmission } = require('./work-admission');
const { guardTaskTypeUpdate } = require('./task-type-authority');
const { initializeActivityEvents, recordActivityEvent, readActivityEvents } = require('./activity-events');
const { upsertTaskCalendarEvent, projectBoardStatus } = require('./task-calendar');
const { isActivityOnlyChatMessage, isChatVisibleMessage, chatMessageActivityEvent } = require('./chat-message-policy');

/**
 * Write-side backstop for the canonical task-status enum (@praxis/contract
 * TaskBoardStatusSchema, unified 2026-07-05). Every task write funnels
 * through here: legacy synonyms (complete/done/ready/in-progress/…) are
 * silently normalized so mixed-version writers can never re-fragment the
 * board; genuinely unknown values are logged and passed through unchanged
 * (the API layer rejects them with a 400 — this backstop must not turn a
 * direct db-layer call into silent data loss).
 */
function normalizeTaskStatusField(task, context) {
    if (!task || task.status === undefined || task.status === null) return task;
    const canonical = normalizeTaskBoardStatus(task.status);
    if (canonical === null) {
        console.warn(`[Database] Unknown task status "${task.status}" in ${context} — storing as-is (API validation should have caught this)`);
        return task;
    }
    if (canonical !== task.status) task.status = canonical;
    return task;
}

// ---------------------------------------------------------------------------
// Database initialisation
// ---------------------------------------------------------------------------

const DB_PATH = process.env.NEXUS_DB_PATH
    || path.resolve(__dirname, '../nexus.db');

let db;
let writeLeases = null;
let memberMemory;
let memberProfileProposals;
let memberEvidence;
let memberCommitments;
let documentReviews;
let agentReviews;
let clientAccess;
let stakeholderPolicy;
let workAdmission;
let projectIntake;
let projectScopeDecisions;
try {
    db = new Database(DB_PATH);
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    db.function('chat_visible', { deterministic: true }, (role, metadata) => Number(isChatVisibleMessage({ role, metadata })));
    db.function('chat_activity_only', { deterministic: true }, (role, metadata) => Number(isActivityOnlyChatMessage({ role, metadata })));

    // Auto-create tables if the DB is brand new
    const schemaPath = path.resolve(__dirname, 'schema-sqlite.sql');
    if (fs.existsSync(schemaPath)) {
        db.exec(fs.readFileSync(schemaPath, 'utf8'));
    }

    // Persist the revision invariant in SQLite so archive/reorder, migrations,
    // and other raw SQL writers participate in optimistic locking too.
    if (!db.prepare('PRAGMA table_info(tasks)').all().some(c => c.name === 'version')) {
        db.exec('ALTER TABLE tasks ADD COLUMN version INTEGER NOT NULL DEFAULT 0');
    }
    db.exec(`CREATE TRIGGER IF NOT EXISTS tasks_bump_version
        AFTER UPDATE ON tasks WHEN NEW.version = OLD.version
        BEGIN UPDATE tasks SET version = OLD.version + 1 WHERE id = NEW.id; END`);

    runModelControlMigrations(db);
    ensureColumn(db, 'calendar_events', 'task_start_source', 'TEXT');
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_calendar_managed_task ON calendar_events(task_id) WHERE task_start_source IS NOT NULL');
    runContactsMigrations(db);
    initializeMemberMemory(db);
    memberMemory = createMemberMemoryLedger(db);
    initializeMemberProfileProposals(db);
    memberProfileProposals = createMemberProfileProposals(db, memberMemory);
    memberEvidence = createMemberEvidence(db, memberMemory);
    memberCommitments = createMemberCommitments(db);
    runStakeholderMigrations(db);
    initializeStakeholderPolicy(db);
    stakeholderPolicy = createStakeholderPolicy(db);
    initializeDocumentReviews(db);
    documentReviews = createDocumentReviewStore(db);
    agentReviews = createAgentReviewStore(db);
    // Client project access: entitlement + version-review ledger (db/client-access.js, 2026-10-02).
    initializeClientAccess(db);
    clientAccess = createClientAccess(db);
    initializeWorkAdmission(db);
    workAdmission = createWorkAdmission(db);
    initializeProjectIntake(db);
    projectIntake = createProjectIntakeStore(db, { deserialize: deserRow,
        refreshKnowledgeWork: (current, patch) => routeKnowledgeChangeWork({ db, current, patch, createTask, updateTask, allowCreate: false,
            readTask: id => deserRow(db.prepare('SELECT * FROM tasks WHERE id = ?').get(id)) }),
        // record_backlog files its proposals inside the intake transaction, under the board
        // lease operateProjectIntake already holds: the unleased batch create, not the facade's.
        batchCreateTasks,
    });
    // Priority is advertised by the canonical project API; older schemas
    // omitted the column, making an otherwise valid metadata update fail.
    if (!db.prepare('PRAGMA table_info(projects)').all().some(c => c.name === 'priority')) db.exec('ALTER TABLE projects ADD COLUMN priority INTEGER DEFAULT 0');
    initializeProjectScopeDecisions(db);
    projectScopeDecisions = createProjectScopeDecisions(db, { deserialize: deserRow, writeProject });
    initializeActivityEvents(db);
    // Archive legacy operational receipts before conversation-only reads hide them.
    archiveBackgroundChatMessages();

    // Canonical-status sweep (2026-07-05 unification): idempotent, runs every
    // boot. Writers normalize at createTask/updateTask, but a process still on
    // pre-unification code can slip a legacy synonym in — this heals it on the
    // next restart instead of letting the board re-fragment.
    try {
        const legacyMap = require('@praxis/contract').LEGACY_TASK_STATUS_MAP;
        let healed = 0;
        for (const [legacy, canonical] of Object.entries(legacyMap)) {
            for (const col of ['status', 'pre_archive_status']) {
                healed += db.prepare(`UPDATE tasks SET ${col} = ? WHERE lower(trim(${col})) = ?`).run(canonical, legacy).changes;
            }
        }
        if (healed > 0) console.log(`[Database] Status sweep: normalized ${healed} legacy task status value(s)`);
    } catch (err) {
        console.warn('[Database] Canonical-status sweep skipped:', err.message);
    }

    // A source index cannot override SQLite's old date/model table constraint.
    // Fail database initialization if the transaction cannot establish the new
    // identity; accepting writes against the legacy schema loses usage records.
    migrateUsageStats(db);

    // Migration: project/task archival (see db/migrations/027_project_archival.sql)
    // projects.status already supports 'archived' (migration 024). Here we add the
    // timestamp/restore columns needed to archive a project and its tasks reversibly.
    try {
        const projCols = db.prepare("PRAGMA table_info(projects)").all();
        if (projCols.length > 0 && !projCols.find(c => c.name === 'archived_at')) {
            db.exec("ALTER TABLE projects ADD COLUMN archived_at TEXT");
            console.log('[Database] Migration: added archived_at column to projects');
        }
        const taskCols = db.prepare("PRAGMA table_info(tasks)").all();
        if (taskCols.length > 0 && !taskCols.find(c => c.name === 'archived_at')) {
            db.exec("ALTER TABLE tasks ADD COLUMN archived_at TEXT");
            console.log('[Database] Migration: added archived_at column to tasks');
        }
        if (taskCols.length > 0 && !taskCols.find(c => c.name === 'pre_archive_status')) {
            db.exec("ALTER TABLE tasks ADD COLUMN pre_archive_status TEXT");
            console.log('[Database] Migration: added pre_archive_status column to tasks');
        }
    } catch (err) {
        console.warn('[Database] project archival migration skipped:', err.message);
    }

    // Migration: knowledge-need tags on projects (task abdf62d0). A JSON array of
    // kebab-case tags (e.g. 'board-game-accessibility') written by Praxis's
    // project-tagger; the knowledge graph binds them to topic nodes. Stored as a
    // JSON TEXT column with DEFAULT '[]' so projects created before this migration
    // read back an empty array rather than NULL. Deserialised via JSON_COLS below.
    try {
        const tagCols = db.prepare("PRAGMA table_info(projects)").all();
        if (tagCols.length > 0 && !tagCols.find(c => c.name === 'tags')) {
            db.exec("ALTER TABLE projects ADD COLUMN tags TEXT DEFAULT '[]'");
            console.log('[Database] Migration: added tags column to projects');
        }
    } catch (err) {
        console.warn('[Database] projects tags migration skipped:', err.message);
    }

    // Migration: project data system — upgrade posture, needs registry, and
    // evolving end states. `upgrade_posture` gates autonomous improvement
    // filings (auto/propose/off — see @praxis/contract UpgradePostureSchema).
    // `needs` is a JSON array of ProjectNeed rows (what the project is missing
    // on the way to its end state). `end_state_history` is the append-only
    // revision log for end_state (newest entry mirrors the live value; the
    // append happens in updateProject so every writer — dashboard, Praxis,
    // MCP — gets versioning for free). Existing end_states are seeded as the
    // first revision so history never starts empty for a project that has one.
    try {
        const pdCols = db.prepare("PRAGMA table_info(projects)").all();
        if (pdCols.length > 0) {
            if (!pdCols.find(c => c.name === 'upgrade_posture')) {
                db.exec("ALTER TABLE projects ADD COLUMN upgrade_posture TEXT DEFAULT 'auto'");
                console.log('[Database] Migration: added upgrade_posture column to projects');
            }
            if (!pdCols.find(c => c.name === 'needs')) {
                db.exec("ALTER TABLE projects ADD COLUMN needs TEXT DEFAULT '[]'");
                console.log('[Database] Migration: added needs column to projects');
            }
            if (!pdCols.find(c => c.name === 'end_state_updated_at')) {
                db.exec("ALTER TABLE projects ADD COLUMN end_state_updated_at TEXT");
                console.log('[Database] Migration: added end_state_updated_at column to projects');
            }
            if (!pdCols.find(c => c.name === 'end_state_criteria')) {
                db.exec("ALTER TABLE projects ADD COLUMN end_state_criteria TEXT DEFAULT '[]'");
                console.log('[Database] Migration: added end_state_criteria column to projects');
            }
            // `checkpoints` (2026-09-15): ordered checkpoint plan under the long-term end_state
            // (docs/project-checkpoints.md). NULL = no plan, which every existing project keeps.
            for (const column of ['endpoint', 'end_state_assessment', 'checkpoints']) {
                if (!pdCols.some(c => c.name === column)) db.exec(`ALTER TABLE projects ADD COLUMN ${column} TEXT`);
            }
            if (!pdCols.find(c => c.name === 'end_state_history')) {
                db.exec("ALTER TABLE projects ADD COLUMN end_state_history TEXT DEFAULT '[]'");
                const seedTs = new Date().toISOString();
                const withEndState = db.prepare(
                    "SELECT id, end_state, updated_at FROM projects WHERE end_state IS NOT NULL AND trim(end_state) != ''"
                ).all();
                const seedStmt = db.prepare(
                    'UPDATE projects SET end_state_history = ?, end_state_updated_at = COALESCE(end_state_updated_at, ?) WHERE id = ?'
                );
                for (const p of withEndState) {
                    const revision = [{ end_state: p.end_state, at: p.updated_at || seedTs, source: 'backfill' }];
                    seedStmt.run(JSON.stringify(revision), p.updated_at || seedTs, p.id);
                }
                console.log(`[Database] Migration: added end_state_history column to projects (seeded ${withEndState.length} existing end state(s))`);
            }
        }
    } catch (err) {
        console.warn('[Database] project data system migration skipped:', err.message);
    }

    require('./question-audience-backfill').backfillQuestionAudience(db);
    // Once: the retired report wording rules' last result, as starting values Robert can change.
    require('./report-audience-inherited').carryOverReportAudience(db);

    // Migration: real-activity timestamp for the Board Groundskeeper (task
    // 02f3c8a7). Seeded from created_at, deliberately NOT updated_at — the
    // daily sweeps have touched updated_at on every row, so it carries no
    // signal. Old ideas therefore surface as stale immediately, which is the
    // point; all Groundskeeper proposals are human-gated.
    try {
        const activityCols = db.prepare("PRAGMA table_info(tasks)").all();
        if (activityCols.length > 0 && !activityCols.find(c => c.name === 'last_activity_at')) {
            db.exec("ALTER TABLE tasks ADD COLUMN last_activity_at TEXT");
            db.exec("UPDATE tasks SET last_activity_at = created_at WHERE last_activity_at IS NULL");
            console.log('[Database] Migration: added last_activity_at column to tasks (seeded from created_at)');
        }
    } catch (err) {
        console.warn('[Database] last_activity_at migration skipped:', err.message);
    }

    // Migration: task sequencing. Predecessors already live in `dependencies`
    // (JSON array of task ids, migration 023 — all must complete before this
    // task starts). successor_id is the single task to start immediately
    // after this one completes.
    try {
        const seqCols = db.prepare("PRAGMA table_info(tasks)").all();
        if (seqCols.length > 0 && !seqCols.find(c => c.name === 'successor_id')) {
            db.exec("ALTER TABLE tasks ADD COLUMN successor_id TEXT");
            console.log('[Database] Migration: added successor_id column to tasks');
        }
    } catch (err) {
        console.warn('[Database] successor_id migration skipped:', err.message);
    }

    // Migration: per-task dispatch defaults (task-screen dispatch console
    // auto-save). The console persists the operator's chosen Worker, Model, and
    // standing instructions onto the task so they survive reloads, ride every
    // dispatch, and are reusable by scheduling. Deliberately NOT activity fields
    // (see server/lib/task-activity.js) — saving a default must not make a stale
    // task look freshly active.
    try {
        const dispatchCols = db.prepare("PRAGMA table_info(tasks)").all();
        if (dispatchCols.length > 0) {
            for (const col of ['default_executor', 'default_model', 'dispatch_instructions']) {
                if (!dispatchCols.find(c => c.name === col)) {
                    db.exec(`ALTER TABLE tasks ADD COLUMN ${col} TEXT`);
                    console.log(`[Database] Migration: added ${col} column to tasks`);
                }
            }
        }
    } catch (err) {
        console.warn('[Database] dispatch defaults migration skipped:', err.message);
    }

    console.log(`[Database] Connected to SQLite: ${DB_PATH}`);
} catch (err) {
    console.error('[Database] Failed to open SQLite database:', err.message);
    db = null;
}

// Auth removed — single-user local app. No Supabase dependency at runtime.

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function uuid() { return crypto.randomUUID(); }
function now() { return new Date().toISOString(); }

/** Serialise a value for SQLite TEXT column (JSON objects/arrays → string) */
function ser(val) {
    if (val === undefined) return null;
    if (val === null) return null;
    if (typeof val === 'boolean') return val ? 1 : 0;
    if (typeof val === 'object') return JSON.stringify(val);
    return val;
}

// Shared with the read-only board worker: no database initialization here.
const { deser, deserializeRow, JSON_COLS } = require('./row-serialization');
function deserRow(row) {
    row = deserializeRow(row);
    if (!row) return row;
    // Admission remains authoritative in its receipt table.
    if (workAdmission && 'project_id' in row && 'name' in row && 'version' in row) {
        const receipt = workAdmission.readReceipt(row.id);
        row.metadata = row.metadata && typeof row.metadata === 'object' ? row.metadata : {};
        if (receipt) row.metadata.work_admission = receipt;
        else delete row.metadata.work_admission;
    }
    return row;
}
function deserRows(rows) { return (rows || []).map(deserRow); }

function tableExists(sqlite, tableName) {
    return !!sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(tableName);
}

function columnExists(sqlite, tableName, columnName) {
    if (!tableExists(sqlite, tableName)) return false;
    return sqlite.prepare(`PRAGMA table_info("${tableName}")`).all().some(c => c.name === columnName);
}

function ensureColumn(sqlite, tableName, columnName, definition) {
    if (!tableExists(sqlite, tableName)) return;
    if (!columnExists(sqlite, tableName, columnName)) {
        sqlite.exec(`ALTER TABLE "${tableName}" ADD COLUMN "${columnName}" ${definition}`);
    }
}

/**
 * One-time: mark the retired per-token API model rows inactive. Keyed in
 * model_control_settings like cli_lane_roles_v1, and records what it changed.
 */
function applyStaleApiModelRowsV1(sqlite) {
    const done = sqlite
        .prepare("SELECT key FROM model_control_settings WHERE key = 'stale_api_model_rows_v1'")
        .get();
    if (done) return;

    const candidates = [
        'google-gemini-pro', 'google-gemini-flash', 'openai-gpt', 'openai-gpt-6-astra', 'xai-grok',
        'openrouter-ox-alpha', 'openrouter-minimax-m3', 'openrouter-glm',
        ...sqlite.prepare("SELECT id FROM models WHERE id LIKE 'anthropic-%'").all().map(r => r.id),
    ];

    const roleAssignments = sqlite.prepare('SELECT assignment FROM model_roles').all().map(r => String(r.assignment || ''));
    const aliases = sqlite.prepare('SELECT alias, target FROM model_aliases').all();
    const usedAliases = new Set(roleAssignments.filter(a => a.startsWith('alias:')).map(a => a.slice('alias:'.length)));
    const named = new Set(roleAssignments.filter(a => a.startsWith('model:')).map(a => a.slice('model:'.length)));
    for (const a of aliases) {
        if (usedAliases.has(a.alias) && String(a.target).startsWith('model:')) named.add(String(a.target).slice('model:'.length));
    }
    if (tableExists(sqlite, 'project_model_aliases')) {
        for (const row of sqlite.prepare('SELECT target FROM project_model_aliases').all()) {
            if (String(row.target).startsWith('model:')) named.add(String(row.target).slice('model:'.length));
        }
    }
    if (tableExists(sqlite, 'tasks') && columnExists(sqlite, 'tasks', 'model_assignment')) {
        const open = sqlite.prepare(
            "SELECT DISTINCT model_assignment AS a FROM tasks WHERE model_assignment IS NOT NULL AND model_assignment != '' " +
            "AND COALESCE(status, '') NOT IN ('completed', 'done', 'archived', 'cancelled', 'canceled', 'failed')"
        ).all().map(r => String(r.a));
        for (const a of open) {
            if (a.startsWith('model:')) named.add(a.slice('model:'.length));
            if (a.startsWith('alias:')) usedAliases.add(a.slice('alias:'.length));
        }
        for (const a of aliases) {
            if (usedAliases.has(a.alias) && String(a.target).startsWith('model:')) named.add(String(a.target).slice('model:'.length));
        }
    }

    const deactivateModel = sqlite.prepare("UPDATE models SET is_active = 0, updated_at = datetime('now') WHERE id = ? AND is_active != 0");
    const deactivated = [];
    const kept = [];
    for (const id of candidates) {
        if (named.has(id)) { kept.push(id); continue; }
        if (deactivateModel.run(id).changes) deactivated.push(id);
    }

    const deactivateAlias = sqlite.prepare("UPDATE model_aliases SET is_active = 0, updated_at = datetime('now') WHERE alias = ? AND is_active != 0");
    const retiredAliases = [];
    const retired = new Set(candidates.filter(id => !named.has(id)));
    for (const a of aliases) {
        if (usedAliases.has(a.alias) || !String(a.target).startsWith('model:')) continue;
        if (retired.has(String(a.target).slice('model:'.length)) && deactivateAlias.run(a.alias).changes) retiredAliases.push(a.alias);
    }

    sqlite.prepare(
        "INSERT OR IGNORE INTO model_control_settings (key, value) VALUES ('stale_api_model_rows_v1', ?)"
    ).run(JSON.stringify({ appliedAt: new Date().toISOString(), deactivated, retiredAliases, kept }));
    if (deactivated.length || retiredAliases.length) {
        console.log(`[Database] Retired API model rows: ${deactivated.join(', ') || 'none'}; aliases: ${retiredAliases.join(', ') || 'none'}`);
    }
}

function runModelControlMigrations(sqlite) {
    try {
        [
            ['models', 'api_model_id', 'TEXT'],
            ['models', 'display_name', 'TEXT'],
            ['models', 'default_parameters', "TEXT DEFAULT '{}'"],
            ['models', 'version_sort', 'TEXT'],
            ['models', 'discovered_at', 'TEXT'],
            ['models', 'last_seen_at', 'TEXT'],
            ['models', 'availability_status', "TEXT DEFAULT 'unknown'"],
            ['tasks', 'model_assignment', 'TEXT'],
            ['calendar_events', 'model_assignment', 'TEXT'],
            ['project_workflows', 'model_assignment', 'TEXT'],
            ['workflow_templates', 'model_assignment', 'TEXT'],
        ].forEach(([table, column, definition]) => ensureColumn(sqlite, table, column, definition));

        sqlite.exec(`
            CREATE TABLE IF NOT EXISTS model_aliases (
                alias TEXT PRIMARY KEY,
                target TEXT NOT NULL,
                description TEXT,
                is_active INTEGER DEFAULT 1,
                created_at TEXT DEFAULT (datetime('now')),
                updated_at TEXT DEFAULT (datetime('now'))
            );

            -- Named call-site roles (e.g. "ingestion.extract", "agent.interactive").
            -- assignment uses the same grammar as model_aliases.target:
            -- "alias:<name>" | "model:<id>" | "family:<name>" | "capability:<cap>".
            -- Lets every Praxis LLM call resolve its model from one controllable place.
            CREATE TABLE IF NOT EXISTS model_roles (
                role TEXT PRIMARY KEY,
                assignment TEXT NOT NULL,
                description TEXT,
                is_active INTEGER DEFAULT 1,
                created_at TEXT DEFAULT (datetime('now')),
                updated_at TEXT DEFAULT (datetime('now'))
            );

            CREATE TABLE IF NOT EXISTS project_model_aliases (
                project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                alias TEXT NOT NULL,
                target TEXT NOT NULL,
                description TEXT,
                created_at TEXT DEFAULT (datetime('now')),
                updated_at TEXT DEFAULT (datetime('now')),
                PRIMARY KEY (project_id, alias)
            );

            CREATE TABLE IF NOT EXISTS model_control_settings (
                key TEXT PRIMARY KEY,
                value TEXT DEFAULT '{}',
                updated_at TEXT DEFAULT (datetime('now'))
            );

            -- Every choice of local model made under Model Control (task
            -- fa032fc0): what it replaced, from which surface, and whether and
            -- when it took effect. server/services/local-model-selection.js.
            -- status: waiting (chosen, not in effect yet), applied, replaced
            -- (a newer choice came first). Models are LM Studio keys.
            CREATE TABLE IF NOT EXISTS local_model_switches (
                id TEXT PRIMARY KEY,
                selection_id TEXT NOT NULL,
                action TEXT NOT NULL,
                from_model TEXT,
                from_label TEXT,
                to_model TEXT NOT NULL,
                to_label TEXT,
                surface TEXT NOT NULL,
                requested_at TEXT NOT NULL,
                status TEXT NOT NULL,
                applied_at TEXT,
                replaced_at TEXT,
                details TEXT DEFAULT '{}'
            );
            CREATE INDEX IF NOT EXISTS idx_local_model_switches_requested ON local_model_switches(requested_at);

            CREATE TABLE IF NOT EXISTS project_model_control_settings (
                project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                key TEXT NOT NULL,
                value TEXT DEFAULT '{}',
                updated_at TEXT DEFAULT (datetime('now')),
                PRIMARY KEY (project_id, key)
            );

            CREATE TABLE IF NOT EXISTS model_execution_snapshots (
                id TEXT PRIMARY KEY,
                requested_assignment TEXT,
                resolved_model_id TEXT,
                provider TEXT,
                api_model_id TEXT,
                parameters_summary TEXT DEFAULT '{}',
                source TEXT,
                local_only_active INTEGER DEFAULT 0,
                local_only_reason TEXT,
                fallback_used INTEGER DEFAULT 0,
                fallback_reason TEXT,
                project_id TEXT,
                task_id TEXT,
                calendar_event_id TEXT,
                workflow_id TEXT,
                workflow_run_id TEXT,
                node_id TEXT,
                conversation_id TEXT,
                message_id TEXT,
                command_id TEXT,
                created_at TEXT DEFAULT (datetime('now'))
            );
        `);

        // Seed the rows Praxis can serve as `model:` assignments: the local
        // model and the free OpenRouter lane. Refreshed 2026-10-30 from
        // Praxis's free roster checked against OpenRouter's catalog; after
        // boot, syncModelSources() keeps the OpenRouter rows current from
        // Praxis/data/openrouter-catalog.json. Subscription CLI models are
        // `cli:` assignments from the model registry, not rows.
        //
        // `default_parameters.max_tokens` is deliberately generous and is NOT a
        // cap: these are reasoning models that emit their thinking into a
        // separate field while OpenRouter bills it as completion tokens.
        // Measured 2026-08-25 on stealth/ox-alpha: a one-sentence prompt at
        // max_tokens 128 returned empty content with finish_reason "length",
        // and answered normally at 256. Tune it here rather than in code.
        // Its one consumer is Praxis (src/llm/manager.ts, via model-control
        // resolve), which only RAISES a caller's smaller budget to it; a call
        // with no max_tokens stays uncapped. Nothing in The Nexus caps with it:
        // callAI ignores resolved parameters and sends no max_tokens by default.
        //
        // INSERT OR IGNORE, so re-seeding never clobbers operator tuning.
        //
        // Inkling 2 Mini is listed beside Gemma and selected by nothing:
        // local_default still names Gemma, and its lower version_sort keeps
        // Gemma first wherever local rows are ordered by version.
        sqlite.exec(`
            INSERT OR IGNORE INTO models
              (id, name, provider, api_model_id, display_name, family, version_sort,
               is_active, availability_status, sort_order, capabilities, default_parameters) VALUES
              ('local-gemma-4-31b', 'Gemma 4 31B QAT', 'local', 'google/gemma-4-31b-qat',
               'Gemma 4 31B QAT (local)', 'Gemma', '4', 1, 'available', 0,
               '{"chat":true,"reasoning":true,"local":true}', '{}'),
              ('local-inkling-2-mini', 'Inkling 2 Mini', 'local', 'thinkingmachines/inkling-2-mini',
               'Inkling 2 Mini (local)', 'Inkling', '2', 1, 'available', 1,
               '{"chat":true,"reasoning":true,"local":true}', '{}'),
              ('openrouter-nemotron-ultra', 'Nemotron 3 Ultra', 'openrouter',
               'nvidia/nemotron-3-ultra-550b-a55b:free', 'Nemotron 3 Ultra 550B (free)',
               'Nemotron', '3.0', 1, 'available', 11,
               '{"reasoning":true,"tools":true,"contextWindow":1000000}',
               '{"max_tokens":4096}'),
              ('openrouter-laguna-s', 'Laguna S 2.1', 'openrouter', 'poolside/laguna-s-2.1:free',
               'Laguna S 2.1 (free)', 'Laguna', '2.1', 1, 'available', 12,
               '{"tools":true,"contextWindow":262144}',
               '{"max_tokens":4096}'),
              ('openrouter-north-mini-code', 'North Mini Code', 'openrouter', 'cohere/north-mini-code:free',
               'North Mini Code (free)', 'North', '1.0', 1, 'available', 13,
               '{"tools":true,"contextWindow":256000}',
               '{"max_tokens":4096}'),
              ('openrouter-auto-free', 'OpenRouter Auto', 'openrouter', 'openrouter/free',
               'OpenRouter Auto (free)', 'OpenRouter', '1.0', 1, 'available', 14,
               '{"tools":true,"contextWindow":200000}',
               '{"max_tokens":4096}');
        `);

        // Seed the local alias and the canonical call-site roles as they stand
        // (2026-10-30): bulk and background roles on the local model, the rest
        // on the subscription CLIs. INSERT OR IGNORE never clobbers a value the
        // operator has tuned through PUT /roles. The two cortex.* roles (Praxis
        // src/llm/roles.ts, task 342192c1) and ingestion.graphiti's local
        // default were added 2026-11-07 (task 42706754); an existing database
        // keeps whatever its rows already say.
        sqlite.exec(`
            INSERT OR IGNORE INTO model_aliases (alias, target, description) VALUES
              ('local_default', 'model:local-gemma-4-31b', 'Local model (LM Studio) for bulk and background roles');

            INSERT OR IGNORE INTO model_roles (role, assignment, description) VALUES
              ('ingestion.extract',       'cli:antigravity/gemini-4-argon@high', 'Nightly Pass-1 entity/factoid extraction'),
              ('ingestion.refine',        'cli:antigravity/gemini-4-argon@high', 'Pass-2 refinement'),
              ('ingestion.journal',       'alias:local_default',  'Overnight journal reflection'),
              ('ingestion.graphiti',      'alias:local_default',  'TheCortex Graphiti memory extraction via the Praxis /v1/llm gateway on the local model, reloaded on demand (Robert 2026-11-07: Switch to local)'),
              ('cortex.query_expand',     'alias:local_default',  'TheCortex search-query expansion (QueryExpander) via the Praxis /v1/llm gateway, reloaded on demand'),
              ('cortex.entity_extract',   'alias:local_default',  'TheCortex per-search entity/keyword extraction via the Praxis /v1/llm gateway, reloaded on demand'),
              ('ingestion.summary',       'cli:antigravity/gemini-4-argon@high', 'Nightly AI-intelligence briefing narrative'),
              ('ingestion.evidence',      'cli:antigravity/gemini-4-argon@high', 'Full-source evidence extraction prepared overnight with source checkpoints'),
              ('report.upload',           'alias:local_default',  'Report-upload chunk summaries'),
              ('maintenance.synthesis',   'alias:local_default',  'Nightly synthesis'),
              ('maintenance.lars',        'alias:local_default',  'LARS analysis'),
              ('memory.evolve',           'alias:local_default',  'Conversation-evolve extraction'),
              ('memory.synthesize',       'alias:local_default',  'Session synthesizer'),
              ('morning.rank',            'alias:local_default',  'Morning task ranking'),
              ('morning.commentary',      'alias:local_default',  'Morning planning commentary'),
              ('morning.goalgen',         'alias:local_default',  'Morning goal regression'),
              ('morning.self_assess',     'alias:local_default',  'Morning self-assessment'),
              ('morning.archive_audit',   'alias:local_default',  'Morning archive audit (obsolete/done task recommendations)'),
              ('youtube.research',        'alias:local_default',  'YouTube story research'),
              ('agent.consolidate',       'alias:local_default',  'Tool-output fusion / compression'),
              ('rag.counter_query',       'alias:local_default',  'Counter-evidence query rewrite'),
              ('memory.prune',            'alias:local_default',  'Conversation context summarization'),
              ('agent.interactive',       'cli:claude-code/claude-sonnet-5-5@low',    'Human-facing interactive chat replies'),
              ('agent.intermediate_eval', 'cli:claude-code/claude-haiku-5-5@low',     'Agent intermediate rubric self-check'),
              ('agent.skill_rank',        'cli:claude-code/claude-haiku-5-5@low',     'Skill ranking / selection'),
              ('memory.multimodal',       'cli:claude-code/claude-sonnet-5-5@low',    'Image description (vision; image paths ride the CLI seat)'),
              ('research.deep',           'cli:claude-code/claude-opus-5-5@high',     'Deep-research worker (SOTA reasoning)'),
              ('agent.self_consistency',  'cli:claude-code/claude-sonnet-5-5@medium', 'Multi-path reasoning sampler (CLI lane since 2026-08-06: no per-token APIs)'),
              ('agent.epistemic',         'cli:claude-code/claude-sonnet-5-5@medium', 'Trust-gap / epistemic evaluation (CLI lane since 2026-08-06: no per-token APIs)'),
              ('brain.chat',              'cli:claude-code/claude-opus-5-5@high',     'External reasoning offload (praxis-mind brain_chat + Nexus ai-service relays)'),
              ('router.classify',         'cli:claude-code/claude-haiku-5-5@low',     'Turn classifier (fast; low = CLI effort floor, latency-guarded)'),
              ('context.plan',            'cli:claude-code/claude-haiku-5-5@low',     'Context planner (fast; low = CLI effort floor, latency-guarded)'),
              ('feedback.triage',            'alias:local_default',  'Feedback gateway: classify + route an end-user submission'),
              ('feedback.council_voice',     'cli:codex/gpt-6-astra@high', 'Feedback gateway: council voice deliberation (vision; reads the marked-up screenshot off disk)'),
              ('feedback.council_synthesis', 'cli:codex/gpt-6-astra@high', 'Feedback gateway: fuse council theses into an implementation plan'),
              ('feedback.reply',             'cli:claude-code/claude-sonnet-5-5@low',  'Feedback gateway: compose outbound email prose to submitters');
        `);

        // 2026-07-18 (task 0a62d8a6): one-time migration of the Gemini-allowlist
        // roles onto the subscription CLI lane. The INSERT OR IGNORE seed above
        // only covers fresh databases; existing rows still carry their old
        // gemini_default/gemini_fast assignments, so update them ONCE — keyed in
        // model_control_settings so later operator tuning via PUT /roles is
        // never clobbered by a restart. agent.epistemic and agent.self_consistency
        // deliberately stay on the Gemini API (Robert's call: they fire many
        // fast parallel samples, which a CLI session handles poorly).
        const cliLaneMigrated = sqlite
            .prepare("SELECT key FROM model_control_settings WHERE key = 'cli_lane_roles_v1'")
            .get();
        if (!cliLaneMigrated) {
            const CLI_LANE_ROLES_V1 = {
                'agent.interactive':          'cli:claude-code/claude-sonnet-5@low',
                'agent.intermediate_eval':    'cli:claude-code/claude-haiku-4-5@low',
                'agent.skill_rank':           'cli:claude-code/claude-haiku-4-5@low',
                'router.classify':            'cli:claude-code/claude-haiku-4-5@low',
                'context.plan':               'cli:claude-code/claude-haiku-4-5@low',
                'memory.multimodal':          'cli:claude-code/claude-sonnet-5@low',
                'research.deep':              'cli:claude-code/claude-opus-5@high',
                'brain.chat':                 'cli:claude-code/claude-opus-5@high',
                'ingestion.summary':          'cli:claude-code/claude-sonnet-5@medium',
                'feedback.council_synthesis': 'cli:claude-code/claude-sonnet-5@high',
                'feedback.reply':             'cli:claude-code/claude-sonnet-5@low',
            };
            // Value-guarded since 2026-10-30: it only moves rows still on the old
            // Gemini aliases, so a fresh database keeps the current seeds above.
            const updateRole = sqlite.prepare(
                "UPDATE model_roles SET assignment = ?, updated_at = datetime('now') WHERE role = ? AND assignment LIKE 'alias:gemini_%'"
            );
            for (const [role, assignment] of Object.entries(CLI_LANE_ROLES_V1)) {
                updateRole.run(assignment, role);
            }
            sqlite.prepare(
                "INSERT OR IGNORE INTO model_control_settings (key, value) VALUES ('cli_lane_roles_v1', ?)"
            ).run(JSON.stringify({ appliedAt: new Date().toISOString() }));
        }

        // 2026-07-25: Opus 5 (claude-opus-5) replaces Opus 4.8 as the default
        // Claude model (Robert's directive). Same keyed one-time pattern as
        // cli_lane_roles_v1, but value-guarded: only rows still carrying the
        // old Opus 4.8 default are upgraded, so operator tuning survives.
        const opus5Migrated = sqlite
            .prepare("SELECT key FROM model_control_settings WHERE key = 'opus5_default_roles_v1'")
            .get();
        if (!opus5Migrated) {
            const upgradeRole = sqlite.prepare(
                "UPDATE model_roles SET assignment = ?, updated_at = datetime('now') WHERE role = ? AND assignment = ?"
            );
            upgradeRole.run('cli:claude-code/claude-opus-5@high', 'research.deep', 'cli:claude-code/claude-opus-4-8@high');
            upgradeRole.run('cli:claude-code/claude-opus-5@high', 'brain.chat', 'cli:claude-code/claude-opus-4-8@high');
            sqlite.prepare(
                "INSERT OR IGNORE INTO model_control_settings (key, value) VALUES ('opus5_default_roles_v1', ?)"
            ).run(JSON.stringify({ appliedAt: new Date().toISOString() }));
        }

        // 2026-10-30: per-token API model rows retired. Praxis serves no OpenAI,
        // Anthropic or xAI provider any more, its "google" provider is the
        // Antigravity CLI (offered as cli:antigravity/...), and OpenRouter
        // withdrew three free seeds. Mark those rows inactive (reversible: set
        // is_active back to 1) so the role picker stops offering models a role
        // would silently fall back from. A row a role, a project alias, an
        // alias a role uses, or an open task still names is left alone. Aliases
        // that pointed only at rows retired here, and that no role uses, are
        // marked inactive too.
        applyStaleApiModelRowsV1(sqlite);
    } catch (err) {
        console.warn('[Database] model-control migration skipped:', err.message);
    }
}

/**
 * Members — the ONE shared people directory (contacts + council members were
 * unified 2026-07-16 on Robert's directive): humans AND AI council seats,
 * with per-project role links. Contract shapes: @praxis/contract
 * entities/contact.ts (Member = Contact). Praxis's feedback pipeline
 * auto-observes submitters here; the dashboard's project pages manage them;
 * the council reads claims/expertise + `seat_id` (its reputation-ledger key)
 * to decide WHO to ask for off-internet knowledge, and appends its own
 * interaction notes to `interaction_log`.
 */
function runContactsMigrations(sqlite) {
    try {
        sqlite.exec(`
            CREATE TABLE IF NOT EXISTS contacts (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                email TEXT,
                phone TEXT,
                relationship TEXT,
                notes TEXT,
                preferences TEXT DEFAULT '{}',
                expertise TEXT DEFAULT '[]',
                interests TEXT DEFAULT '[]',
                source TEXT DEFAULT 'operator',
                last_contact_at TEXT,
                created_at TEXT DEFAULT (datetime('now')),
                updated_at TEXT DEFAULT (datetime('now'))
            );
            CREATE UNIQUE INDEX IF NOT EXISTS idx_contacts_email
                ON contacts(lower(email)) WHERE email IS NOT NULL AND email != '';

            CREATE TABLE IF NOT EXISTS project_contacts (
                project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
                role TEXT,
                notes TEXT,
                added_at TEXT DEFAULT (datetime('now')),
                PRIMARY KEY (project_id, contact_id)
            );
            CREATE INDEX IF NOT EXISTS idx_project_contacts_contact
                ON project_contacts(contact_id);
        `);
    } catch (err) {
        console.warn('[Database] contacts migration skipped:', err.message);
    }
    // 2026-07-16 unification: member profile columns (additive, idempotent).
    const memberColumns = [
        ["kind", "TEXT DEFAULT 'human'"],
        ["seat_id", "TEXT"],
        ["birthday", "TEXT"],
        ["claims", "TEXT DEFAULT '[]'"],
        ["interaction_log", "TEXT DEFAULT '[]'"],
        ["status", "TEXT DEFAULT 'active'"],
    ];
    for (const [col, type] of memberColumns) {
        try {
            sqlite.exec(`ALTER TABLE contacts ADD COLUMN ${col} ${type}`);
        } catch (err) {
            if (!/duplicate column/i.test(err.message)) {
                console.warn(`[Database] contacts.${col} migration skipped:`, err.message);
            }
        }
    }
    try {
        sqlite.exec(`
            CREATE UNIQUE INDEX IF NOT EXISTS idx_contacts_seat
                ON contacts(seat_id) WHERE seat_id IS NOT NULL AND seat_id != '';
        `);
    } catch (err) {
        console.warn('[Database] contacts seat index skipped:', err.message);
    }
    // Backfill: pre-unification humans get their council seat key minted so
    // the reputation ledger can fold on them from day one.
    try {
        const unseated = sqlite.prepare(
            "SELECT id, name FROM contacts WHERE (seat_id IS NULL OR seat_id = '') AND kind != 'ai'"
        ).all();
        for (const row of unseated) {
            const slug = String(row.name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'member';
            let candidate = `human:${slug}`;
            for (let n = 2; n < 100; n++) {
                const taken = sqlite.prepare('SELECT 1 FROM contacts WHERE seat_id = ?').get(candidate);
                if (!taken) break;
                candidate = `human:${slug}-${n}`;
            }
            sqlite.prepare('UPDATE contacts SET seat_id = ? WHERE id = ?').run(candidate, row.id);
        }
        if (unseated.length > 0) {
            console.log(`[Database] Members unification: minted seat ids for ${unseated.length} existing contact(s)`);
        }
    } catch (err) {
        console.warn('[Database] contacts seat backfill skipped:', err.message);
    }
}

/**
 * Stakeholder governance (2026-08-22, Robert's directive): Primary Decision
 * Makers on project links, per-project communication settings + branded
 * status-report template, and review-meeting series on the calendar. Every
 * statement is additive and idempotent; shapes live in @praxis/contract
 * entities/stakeholders.ts.
 */
function runStakeholderMigrations(sqlite) {
    const addColumn = (table, col, type) => {
        try {
            sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${type}`);
            console.log(`[Database] Migration: added ${table}.${col}`);
        } catch (err) {
            if (!/duplicate column/i.test(err.message)) {
                console.warn(`[Database] ${table}.${col} migration skipped:`, err.message);
            }
        }
    };
    if (tableExists(sqlite, 'project_contacts')) {
        // 1 = this member is a Primary Decision Maker on the project.
        addColumn('project_contacts', 'decision_maker', 'INTEGER DEFAULT 0');
    }
    if (tableExists(sqlite, 'projects')) {
        addColumn('projects', 'comms_settings', "TEXT DEFAULT '{}'");
        addColumn('projects', 'report_template', "TEXT DEFAULT '{}'");
    }
    if (tableExists(sqlite, 'calendar_events')) {
        addColumn('calendar_events', 'series_id', 'TEXT');
        addColumn('calendar_events', 'recurrence', 'TEXT');
        addColumn('calendar_events', 'attendees', "TEXT DEFAULT '[]'");
        try {
            sqlite.exec('CREATE INDEX IF NOT EXISTS idx_calendar_events_series ON calendar_events(series_id)');
            sqlite.exec('CREATE INDEX IF NOT EXISTS idx_calendar_events_project ON calendar_events(project_id)');
        } catch (err) {
            console.warn('[Database] calendar series index skipped:', err.message);
        }
    }
}

/**
 * Build an INSERT or INSERT OR REPLACE from an object.
 * Returns { sql, params }.
 */
function buildInsert(table, obj, upsertConflict) {
    const keys = Object.keys(obj);
    const cols = keys.map(k => `"${k}"`).join(', ');
    const placeholders = keys.map(() => '?').join(', ');
    const values = keys.map(k => ser(obj[k]));

    let sql;
    if (upsertConflict) {
        const setClauses = keys
            .filter(k => !upsertConflict.split(',').map(c => c.trim()).includes(k))
            .map(k => `"${k}" = excluded."${k}"`)
            .join(', ');
        sql = `INSERT INTO "${table}" (${cols}) VALUES (${placeholders})
               ON CONFLICT(${upsertConflict}) DO UPDATE SET ${setClauses}`;
    } else {
        sql = `INSERT INTO "${table}" (${cols}) VALUES (${placeholders})`;
    }

    return { sql, values };
}

/**
 * Build an UPDATE from an object.
 * Returns { sql, params }.
 */
function buildUpdate(table, updates, whereCol, whereVal) {
    const keys = Object.keys(updates);
    if (!keys.includes('updated_at')) keys.push('updated_at');
    if (!updates.updated_at) updates.updated_at = now();

    const setClauses = keys.map(k => `"${k}" = ?`).join(', ');
    const values = keys.map(k => ser(updates[k]));
    values.push(whereVal);

    return {
        sql: `UPDATE "${table}" SET ${setClauses} WHERE "${whereCol}" = ?`,
        values
    };
}

// ============================================================================
// CORE
// ============================================================================

function isDatabaseEnabled() { return db !== null; }

async function testConnection() {
    if (!db) return { success: false, error: 'Database not configured' };
    try {
        db.prepare('SELECT 1').get();
        return { success: true };
    } catch (err) {
        return { success: false, error: err.message };
    }
}

// ============================================================================
// PROJECT OPERATIONS
// ============================================================================

/**
 * List projects. Archived projects are excluded by default so they drop out of
 * the dashboard list and any context-retrieval paths that feed project data to
 * the AI for analysis. Pass { includeArchived: true } for archive-management views.
 */
async function getProjects({ includeArchived = false } = {}) {
    if (!db) return [];
    try {
        const sql = includeArchived
            ? 'SELECT * FROM projects ORDER BY name'
            : "SELECT * FROM projects WHERE status IS NULL OR status != 'archived' ORDER BY name";
        return deserRows(db.prepare(sql).all());
    } catch (err) {
        console.error('[Database] Error fetching projects:', err.message);
        return [];
    }
}

async function getProject(identifier) {
    return readProject(identifier);
}

// Shared synchronous lookup keeps context projection and public reads on the
// same name-first / UUID-only-id rules, including best-effort lookup failure.
function readProject(identifier) {
    if (!db) return null;
    try {
        const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(identifier);
        let row = db.prepare('SELECT * FROM projects WHERE name = ?').get(identifier);
        if (!row && isUuid) {
            row = db.prepare('SELECT * FROM projects WHERE id = ?').get(identifier);
        }
        return deserRow(row) || null;
    } catch (err) {
        console.error('[Database] Error fetching project:', err.message);
        return null;
    }
}

async function getProjectByPath(projectPath) {
    if (!db || !projectPath?.trim()) return null;
    try {
        const row = db.prepare('SELECT * FROM projects WHERE path = ?').get(projectPath);
        return deserRow(row) || projectIntake.findWorkspaceOwner(projectPath, { onlyIntake: true }) || null;
    } catch (err) {
        console.error('[Database] Error fetching project by path:', err.message);
        return null;
    }
}

function upsertProject(project) {
    if (!db) return null;
    try {
        return db.transaction(() => {
            const existing = deserRow(db.prepare('SELECT * FROM projects WHERE id = ? OR name = ?').get(project.id || '', project.name));
            if (existing) return writeProject(existing.id, project);
            const input = { ...project, id: project.id || uuid(), created_at: project.created_at || now() };
            if (input.intake != null) fenceExternalIntakeChange({}, input);
            if (input.path) projectIntake.assertWorkspaceUnclaimed(input.path, null, { onlyIntake: true });
            const prepared = prepareProjectPatch({}, input);
            const { sql, values } = buildInsert('projects', prepared, 'name');
            db.prepare(sql).run(...values);
            return deserRow(db.prepare('SELECT * FROM projects WHERE id = ?').get(input.id));
        })();
    } catch (err) {
        if (err.status) throw err;
        console.error('[Database] Error upserting project:', err.message);
        return null;
    }
}

function writeProject(projectId, updates, options) {
    const current = deserRow(db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId));
    if (!current) return null;
    const respondents = updates.needs ? projectQuestionRespondents(db, current.id) : [];
    const patch = prepareProjectPatch(current, updates, { ...options, respondents });
    if (patch.path && patch.path !== current.path) projectIntake.assertWorkspaceUnclaimed(patch.path, current.id, { onlyIntake: true });
    fenceExternalIntakeChange(current, patch, updates);
    routeKnowledgeChangeWork({ db, current, patch, createTask, updateTask,
        readTask: id => deserRow(db.prepare('SELECT * FROM tasks WHERE id = ?').get(id)) });
    // Identity is stable even when a scanner upserts the same project by name.
    delete patch.id;
    const { sql, values } = buildUpdate('projects', patch, 'id', projectId);
    db.prepare(sql).run(...values);
    return deserRow(db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId));
}

function updateProject(projectId, updates) {
    if (!db) return null;
    try {
        return db.transaction(() => writeProject(projectId, updates))();
    } catch (err) {
        if (err.status) throw err;
        console.error('[Database] Error updating project:', err.message);
        return null;
    }
}

/** A single transaction owns the read/merge/write, including saved-answer guards. */
function updateProjectNeed(projectId, needId, updates) {
    if (!db) return null;
    try {
        return db.transaction(() => {
            const current = deserRow(db.prepare('SELECT * FROM projects WHERE id = ? OR name = ?').get(projectId, projectId));
            if (!current) return null;
            if (!Array.isArray(current.needs ?? [])) throw new Error('Invalid stored needs array');
            const needs = [...(current.needs || [])];
            const { expected, expected_knowledge_revision, append_evidence, record_application, ...patch } = updates;
            let mutationId = needId;
            if (needId) {
                const index = needs.findIndex(need => need.id === needId);
                if (index < 0) throw invalidProject('Need not found', 404);
                if (expected && ['status', 'notes', 'description', 'kind'].some(key =>
                    (needs[index][key] ?? '') !== (expected[key] ?? '')
                )) return { conflict: true };
                // These routing changes do not advance the verified answer revision.
                // A reply or correction based on an outdated assignment must conflict.
                if (expected?.knowledge && ['client_facing', 'resolution', 'deferred_until', 'deferred_reason', 'superseded_by'].some(
                    key => !isDeepStrictEqual(expected.knowledge[key], needs[index].knowledge?.[key])
                )) return { conflict: true };
                needs[index] = { ...needs[index], ...patch, id: needId };
            } else {
                mutationId = crypto.randomUUID().slice(0, 8);
                needs.push({ ...patch, id: mutationId });
            }
            const updated = writeProject(current.id, { needs }, { needMutation: { id: mutationId, input: updates, source: patch.source } });
            return { ...updated, success: true, need: needId ? updated.needs.find(need => need.id === needId) : updated.needs.at(-1) };
        }).immediate();
    } catch (err) {
        if (err.status) throw err;
        console.error('[Database] Error updating project need:', err.message);
        return null;
    }
}

/**
 * The single authoritative checkpoint advancement (docs/project-checkpoints.md).
 * Read, verdict and write happen in one BEGIN IMMEDIATE transaction, so two
 * evaluators racing on the same evidence cannot both advance: the first bumps
 * the plan revision and the second fails its expected_checkpoints_revision guard.
 * Returns `{ project, transition }`, or null when the project does not exist.
 */
function transitionProjectCheckpoint(projectId, input) {
    if (!db) return null;
    try {
        return db.transaction(() => {
            const current = deserRow(db.prepare('SELECT * FROM projects WHERE id = ? OR name = ?').get(projectId, projectId));
            if (!current) return null;
            const at = projectTimestamp(current.updated_at);
            const { plan, transition, changed } = applyCheckpointTransition(current, input, at);
            if (changed) {
                const { sql, values } = buildUpdate('projects', { checkpoints: plan, end_state_assessment: null, updated_at: at }, 'id', current.id);
                db.prepare(sql).run(...values);
            }
            return { project: deserRow(db.prepare('SELECT * FROM projects WHERE id = ?').get(current.id)), transition };
        }).immediate();
    } catch (err) {
        if (err.status) throw err;
        console.error('[Database] Error transitioning project checkpoint:', err.message);
        return null;
    }
}

/** Persist a target against the latest stored plan without invalidating a checkpoint assessment. */
function setProjectCheckpointTarget(projectId, checkpointId, input) {
    if (!db) throw invalidProject('Checkpoint storage unavailable', 503);
    return db.transaction(() => {
        const current = deserRow(db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId));
        if (!current) return null;
        const plan = applyCheckpointTarget(current.checkpoints, checkpointId, input);
        if (plan === current.checkpoints) return current;
        const updated_at = projectTimestamp(current.updated_at);
        const { sql, values } = buildUpdate('projects', { checkpoints: plan, updated_at }, 'id', current.id);
        db.prepare(sql).run(...values);
        return { ...current, checkpoints: plan, updated_at };
    }).immediate();
}

/** Operator-initiated reopen of a completed checkpoint; the completion stays in its history. */
function reopenProjectCheckpoint(projectId, checkpointId, input = {}) {
    if (!db) return null;
    try {
        return db.transaction(() => {
            const current = deserRow(db.prepare('SELECT * FROM projects WHERE id = ? OR name = ?').get(projectId, projectId));
            if (!current) return null;
            const at = projectTimestamp(current.updated_at);
            const { plan, current_checkpoint_id } = applyCheckpointReopen(current, checkpointId, input, at);
            const { sql, values } = buildUpdate('projects', { checkpoints: plan, end_state_assessment: null, updated_at: at }, 'id', current.id);
            db.prepare(sql).run(...values);
            return { project: deserRow(db.prepare('SELECT * FROM projects WHERE id = ?').get(current.id)), current_checkpoint_id };
        }).immediate();
    } catch (err) {
        if (err.status) throw err;
        console.error('[Database] Error reopening project checkpoint:', err.message);
        return null;
    }
}

function deleteProject(projectId) {
    if (!db) return false;
    try {
        db.prepare('DELETE FROM projects WHERE id = ?').run(projectId);
        return true;
    } catch (err) {
        console.error('[Database] Error deleting project:', err.message);
        return false;
    }
}

/**
 * Archive a project and all of its tasks. This is a soft, reversible operation
 * that NEVER touches project files on disk — only database state changes:
 *   - The project's status becomes 'archived' (drops it from the dashboard and
 *     from context-retrieval paths via getProjects/getBoardState filtering).
 *   - Every non-archived task gets status='archived', its prior status stashed in
 *     pre_archive_status, and an archived_at timestamp, so it can be restored.
 *
 * @returns {{ project: object, tasksArchived: number } | null}
 */
function archiveProject(projectId) {
    if (!db) return null;
    try {
        const ts = now();
        const run = db.transaction(() => {
            const tasks = db.prepare(
                "SELECT id, status FROM tasks WHERE project_id = ? AND (status IS NULL OR status != 'archived')"
            ).all(projectId);
            const updateTaskStmt = db.prepare(
                "UPDATE tasks SET pre_archive_status = ?, status = 'archived', archived_at = ?, updated_at = ? WHERE id = ?"
            );
            for (const t of tasks) {
                updateTaskStmt.run(t.status || null, ts, ts, t.id);
                projectBoardStatus(db, { id: t.id, status: 'archived', updated_at: ts }, t.status);
            }
            db.prepare(
                "UPDATE projects SET status = 'archived', archived_at = ?, updated_at = ? WHERE id = ?"
            ).run(ts, ts, projectId);
            return tasks.length;
        });
        const tasksArchived = run();
        const project = deserRow(db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId));
        return { project, tasksArchived };
    } catch (err) {
        console.error('[Database] Error archiving project:', err.message);
        return null;
    }
}

/**
 * Reverse archiveProject. Restores the project to 'active' and each archived task
 * to the status it held before archival (falling back to 'idea' if unknown).
 *
 * @returns {{ project: object, tasksRestored: number } | null}
 */
function unarchiveProject(projectId) {
    if (!db) return null;
    try {
        const ts = now();
        const run = db.transaction(() => {
            const tasks = db.prepare(
                "SELECT id, pre_archive_status FROM tasks WHERE project_id = ? AND status = 'archived'"
            ).all(projectId);
            const restoreTaskStmt = db.prepare(
                "UPDATE tasks SET status = ?, pre_archive_status = NULL, archived_at = NULL, updated_at = ? WHERE id = ?"
            );
            for (const t of tasks) {
                restoreTaskStmt.run(t.pre_archive_status || 'idea', ts, t.id);
            }
            db.prepare(
                "UPDATE projects SET status = 'active', archived_at = NULL, updated_at = ? WHERE id = ?"
            ).run(ts, projectId);
            return tasks.length;
        });
        const tasksRestored = run();
        const project = deserRow(db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId));
        return { project, tasksRestored };
    } catch (err) {
        console.error('[Database] Error unarchiving project:', err.message);
        return null;
    }
}

// ============================================================================
// CONTEXT OPERATIONS
// ============================================================================

async function getProjectContexts(projectId) {
    if (!db) return [];
    try {
        return deserRows(db.prepare('SELECT * FROM project_contexts WHERE project_id = ?').all(projectId));
    } catch (err) {
        console.error('[Database] Error fetching project contexts:', err.message);
        return [];
    }
}

function updateProjectContext(projectId, type, content, status, project) {
    if (!db) return null;
    const filepath = project?.path ? require('./context-path')(project.path, type) : null;

    // Write to local file for git backup
    try {
        if (project?.path) {
            const contextDir = path.join(project.path, '.context');
            if (!fs.existsSync(contextDir)) fs.mkdirSync(contextDir, { recursive: true });
            const fileContent = [
                '---', `context_type: ${type}`, `status: ${status || 'draft'}`,
                `updated_at: ${now()}`, '---', '', content || ''
            ].join('\n');
            fs.writeFileSync(filepath, fileContent, 'utf-8');
            console.log(`[Database] Wrote context to ${filepath}`);
        }
    } catch (fileErr) {
        console.warn('[Database] Could not write context file:', fileErr.message);
    }

    try {
        const row = {
            id: uuid(), project_id: projectId, context_type: type,
            content, status: status || 'draft', updated_at: now()
        };
        const { sql, values } = buildInsert('project_contexts', row, 'project_id,context_type');
        db.prepare(sql).run(...values);
        return deserRow(
            db.prepare('SELECT * FROM project_contexts WHERE project_id = ? AND context_type = ?')
                .get(projectId, type)
        );
    } catch (err) {
        console.error('[Database] Error updating project context:', err.message);
        return null;
    }
}

async function getContextStats() {
    if (!db) return {};
    try {
        const rows = db.prepare(
            "SELECT project_id, COUNT(*) as cnt FROM project_contexts WHERE status = 'review_pending' GROUP BY project_id"
        ).all();
        const stats = {};
        rows.forEach(r => { stats[r.project_id] = { pending_reviews: r.cnt }; });
        return stats;
    } catch (err) {
        console.error('[Database] Error fetching context stats:', err.message);
        return {};
    }
}

// ============================================================================
// TASK HELPERS
// ============================================================================

function parseTaskFields(task) {
    if (!task) return null;

    // Deserialise JSON columns
    task = deserRow(task);

    // Parse walkthrough if it's a string
    if (task.walkthrough && typeof task.walkthrough === 'string') {
        try { task.walkthrough = JSON.parse(task.walkthrough); }
        catch (e) {
            task.walkthrough = { content: task.walkthrough, error: 'Failed to parse JSON content' };
        }
    }

    // 1. Implementation Plan — merge plan_metadata + plan_output
    let plan = (typeof task.plan_metadata === 'string' ? deser(task.plan_metadata) : task.plan_metadata) || {};
    if (task.plan_output) {
        if (typeof task.plan_output === 'string') {
            if (task.plan_output.trim().startsWith('{')) {
                try { plan = { ...JSON.parse(task.plan_output), ...plan }; }
                catch { plan.content = task.plan_output; }
            } else { plan.content = task.plan_output; }
        } else { plan = { ...task.plan_output, ...plan }; }
    }
    if (Object.keys(plan).length > 0) {
        if (!plan.generatedAt) plan.generatedAt = task.updated_at;
        task.implementationPlan = plan;
    } else { task.implementationPlan = null; }

    // 2. Research Report — merge research_metadata + research_output
    let research = (typeof task.research_metadata === 'string' ? deser(task.research_metadata) : task.research_metadata) || {};
    if (task.research_output) {
        if (typeof task.research_output === 'string') {
            if (task.research_output.trim().startsWith('{')) {
                try { research = { ...JSON.parse(task.research_output), ...research }; }
                catch { research.content = task.research_output; }
            } else { research.content = task.research_output; }
        } else { research = { ...task.research_output, ...research }; }
    }
    if (Object.keys(research).length > 0) {
        if (!research.generatedAt) research.generatedAt = task.created_at;
        task.researchReport = research;
    } else { task.researchReport = null; }

    // 3. Metadata mapping
    task.metadata = task.metadata || {};
    if (task.initiative_validation) task.initiativeValidation = task.initiative_validation;
    if (task.supervisor_status) task.supervisorStatus = task.supervisor_status;
    if (task.supervisor_details) task.supervisorDetails = task.supervisor_details;

    return task;
}

// ============================================================================
// TASK OPERATIONS
// ============================================================================

async function getTasks(projectId) {
    if (!db) return [];
    try {
        const rows = db.prepare(
            'SELECT * FROM tasks WHERE project_id = ? ORDER BY priority DESC, created_at DESC'
        ).all(projectId);
        return rows.map(parseTaskFields);
    } catch (err) {
        console.error('[Database] Error fetching tasks:', err.message);
        return [];
    }
}

/**
 * Tasks on a project that carry a stakeholder approval gate
 * (metadata.stakeholder_gate — @praxis/contract StakeholderGateSchema).
 * The LIKE is a cheap pre-filter; the gate itself is read from the parsed
 * metadata so a task mentioning the key elsewhere is not miscounted.
 */
async function listStakeholderRequests(projectId, { status } = {}) {
    if (!db) return [];
    try {
        const rows = db.prepare(
            `SELECT * FROM tasks WHERE project_id = ? AND metadata LIKE '%"stakeholder_gate"%'
             ORDER BY created_at DESC`
        ).all(projectId).map(parseTaskFields);
        return rows.filter((t) => {
            const gate = t?.metadata?.stakeholder_gate;
            if (!gate || typeof gate !== 'object') return false;
            if (!status || status === 'all') return true;
            return gate.status === status;
        });
    } catch (err) {
        console.error('[Database] Error listing stakeholder requests:', err.message);
        return [];
    }
}

async function getTask(taskId) {
    if (!db) return null;
    try {
        return parseTaskFields(db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId));
    } catch (err) {
        console.error('[Database] Error fetching task:', err.message);
        return null;
    }
}

// Defer until all enclosing synchronous transactions have committed. Re-read
// so a rolled-back outer mutation cannot notify Praxis of nonexistent evidence.
function queueFollowupEvidenceChange(before, after) {
    const { materialTaskChanged, notifyTaskEvidenceChange } = require('../server/services/followup-activity');
    if (!materialTaskChanged(before, after)) return;
    queueMicrotask(() => {
        try {
            const current = deserRow(db.prepare('SELECT * FROM tasks WHERE id = ?').get(after.id));
            if (current && current.version >= after.version && materialTaskChanged(before, current)) {
                void notifyTaskEvidenceChange(before, current);
            }
        } catch { /* A closed database cannot publish an unconfirmed write. */ }
    });
}

function createTask(task, admissionOptions) {
    if (!db) return null;
    try {
        const prepared = normalizeTaskStatusField({ ...task, id: task.id || uuid(),
            created_at: task.created_at || now(), updated_at: now() }, 'createTask');
        let inserted = false;
        const admitted = workAdmission.admit(prepared, row => {
            const { sql, values } = buildInsert('tasks', row);
            db.prepare(sql).run(...values);
            inserted = true;
        }, admissionOptions);
        const createdTask = deserRow(db.prepare('SELECT * FROM tasks WHERE id = ?').get(admitted.id));
        if (inserted) queueFollowupEvidenceChange(null, createdTask);
        return createdTask;
    } catch (err) {
        if (err.code === 'work_admission_conflict' || err.code === 'PROJECT_INTAKE') throw err;
        console.error('[Database] Error creating task:', err.message);
        return null;
    }
}

/**
 * `context.origin` is the route's verified reading of who writes (see
 * server/services/contract-change-authority.js); the admission guard uses it
 * to tell Robert's own contract changes from executor or QA drift. Guard
 * refusals carry a status and code and surface to the caller unchanged.
 */
function updateTask(taskId, updates, expectedVersion, context = {}) {
    if (!db) return null;
    try {
        let existing;
        const updated = db.transaction(() => {
            existing = deserRow(db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId));
            if (!existing) {
                if (expectedVersion !== undefined) throw Object.assign(new Error('Task changed since it was read'), { code: 'task_version_conflict' });
                return null;
            }
            // Who may change the task's declared type (Robert, type-declaration B):
            // checked here, on the stored row and inside this transaction, for
            // every route and tool that writes a task (db/task-type-authority.js).
            const typed = guardTaskTypeUpdate(existing, normalizeTaskStatusField({ ...updates }, 'updateTask'),
                { origin: context.origin, openDispatches: workAdmission.openDispatches(taskId) });
            const normalized = workAdmission.guardUpdate(existing, typed, context);
            delete normalized.version; // revisions are owned by the database trigger
            const { sql, values } = buildUpdate('tasks', normalized, 'id', taskId);
            const result = expectedVersion === undefined
                ? db.prepare(sql).run(...values)
                : db.prepare(`${sql} AND version = ?`).run(...values, expectedVersion);
            if (expectedVersion !== undefined && result.changes === 0) {
                const error = new Error('Task changed since it was read');
                error.code = 'task_version_conflict';
                throw error;
            }
            if (normalized.status === 'cancelled' && normalizeTaskBoardStatus(existing.status) !== 'cancelled') {
                documentReviews.closeReplacementsForCancelledTask(taskId);
            }
            const task = deserRow(db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId));
            projectBoardStatus(db, task, normalizeTaskBoardStatus(existing.status));
            return task;
        })();
        queueFollowupEvidenceChange(existing, updated);
        return updated;
    } catch (err) {
        if (err.code === 'task_version_conflict' || (err.status && err.code)) throw err;
        console.error('[Database] Error updating task:', err.message);
        return null;
    }
}

// Read and merge canonical payload inside the same transaction as admission and CAS.
function applyTaskDelta(taskId, operation, input, context = {}) {
    if (!db) return null;
    return db.transaction(() => {
        const task = deserRow(db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId));
        if (!task) throw Object.assign(new Error('Task not found'), { status: 404, code: 'task_not_found' });
        const planner = require('./task-deltas')[operation];
        if (!['appendRuling', 'workspaceDelta'].includes(operation)) throw new Error('Unknown task delta');
        const payload = planner(task, input);
        if (input.expected_version !== undefined && input.expected_version !== task.version) {
            throw Object.assign(new Error('Task changed since it was read'), { status: 409, code: 'task_version_conflict' });
        }
        if (payload === null) return task;
        const timestamp = now();
        return updateTask(taskId, { antigravity_payload: payload, updated_at: timestamp, last_activity_at: timestamp }, task.version, context);
    })();
}

function deleteTask(taskId) {
    if (!db) return false;
    try {
        db.prepare('DELETE FROM tasks WHERE id = ?').run(taskId);
        workAdmission.forget(taskId);
        return true;
    } catch (err) {
        console.error('[Database] Error deleting task:', err.message);
        return false;
    }
}

// ============================================================================
// DUAL-PAYLOAD TASK OPERATIONS (Executive Planning)
// ============================================================================

/**
 * Batch-create tasks in a single SQLite transaction.
 * Each task supports the dual-payload structure:
 *   - human layer: name, description, status, priority
 *   - machine layer: antigravity_payload (JSON), dependencies (JSON array)
 *
 * @param {Array} tasks - Array of task objects
 * @returns {Array} Created tasks with IDs
 */
function batchCreateTasks(tasks, admissionOptions = []) {
    if (!db) return [];
    try {
        const insertMany = db.transaction((items) => {
            const results = [];
            const canonicalIds = new Map();
            for (const [index, task] of items.entries()) {
                const created = createTask(task, admissionOptions[index]);
                if (!created) throw new Error('Task admission or insertion failed');
                if (task.id) canonicalIds.set(task.id, created.id);
                results.push(created);
            }
            // Sibling edges must follow a reused owner, including forward
            // references. Never rewrite an existing canonical task on retry.
            for (let index = 0; index < results.length; index++) {
                const task = results[index], input = items[index];
                if (input.id && input.id !== task.id) continue;
                const dependencies = (task.dependencies || []).map(id => canonicalIds.get(id) || id);
                const successor_id = canonicalIds.get(task.successor_id) || task.successor_id;
                if (JSON.stringify(dependencies) !== JSON.stringify(task.dependencies || []) || successor_id !== task.successor_id) {
                    updateTask(task.id, { dependencies, ...(successor_id ? { successor_id } : {}) }, undefined,
                        { origin: { kind: 'system', authority: null, requester: 'batch_create_canonical_edges' } });
                }
            }
            return results.map(t => deserRow(db.prepare('SELECT * FROM tasks WHERE id = ?').get(t.id)));
        });
        return insertMany(tasks);
    } catch (err) {
        if (err.code === 'work_admission_conflict' || err.code === 'PROJECT_INTAKE') throw err;
        console.error('[Database] Error batch-creating tasks:', err.message);
        return [];
    }
}

/**
 * Get the "board state" — active projects with their tasks and unblocked status.
 * A task is "unblocked" if all task IDs in its `dependencies` array have status='complete'.
 *
 * @param {string} [projectId] - Optional filter by project ID
 * @returns {Array} Projects with tasks annotated with `is_unblocked` flag
 */
let boardReader;
async function getBoardState(projectId) {
    if (!db) throw new Error('Database unavailable');
    // In-memory databases are private to this connection (test/embedded usage).
    if (db.memory) return require('./board-state').readBoardState(db, projectId);
    boardReader ||= require('./board-reader').createBoardReader(DB_PATH);
    return boardReader.read(projectId);
}

async function getBoardStateResponse(projectId, options) {
    if (!db) throw new Error('Database unavailable');
    if (db.memory) return require('../server/services/board-response').encodeBoardResponse(await getBoardState(projectId), options);
    boardReader ||= require('./board-reader').createBoardReader(DB_PATH);
    return boardReader.readResponse(projectId, options);
}

/**
 * Reorder tasks within a project by updating sort_order values.
 * Accepts an array of { id, sort_order } pairs and updates them atomically.
 *
 * @param {Array} ordering - Array of { id: string, sort_order: number }
 * @returns {boolean} true if reorder succeeded
 */
function reorderTasks(ordering) {
    if (!db) return false;
    try {
        const reorder = db.transaction((items) => {
            const stmt = db.prepare('UPDATE tasks SET sort_order = ?, updated_at = ? WHERE id = ?');
            const timestamp = now();
            for (const item of items) {
                stmt.run(item.sort_order, timestamp, item.id);
            }
        });
        reorder(ordering);
        return true;
    } catch (err) {
        console.error('[Database] Error reordering tasks:', err.message);
        return false;
    }
}

// ============================================================================
// TRACK OPERATIONS
// ============================================================================

async function getTracks(taskId) {
    if (!db) return [];
    try {
        const tracks = deserRows(
            db.prepare('SELECT * FROM tracks WHERE task_id = ? ORDER BY created_at').all(taskId)
        );
        for (const track of tracks) {
            track.steps = deserRows(
                db.prepare('SELECT * FROM track_steps WHERE track_id = ? ORDER BY step_order').all(track.id)
            );
        }
        return tracks;
    } catch (err) {
        console.error('[Database] Error fetching tracks:', err.message);
        return [];
    }
}

async function createTrack(track) {
    if (!db) return null;
    try {
        if (!track.id) track.id = uuid();
        if (!track.created_at) track.created_at = now();
        track.updated_at = now();
        const { sql, values } = buildInsert('tracks', track);
        db.prepare(sql).run(...values);
        return deserRow(db.prepare('SELECT * FROM tracks WHERE id = ?').get(track.id));
    } catch (err) {
        console.error('[Database] Error creating track:', err.message);
        return null;
    }
}

async function createTrackSteps(steps) {
    if (!db) return null;
    try {
        const insertMany = db.transaction((items) => {
            const results = [];
            for (const step of items) {
                if (!step.id) step.id = uuid();
                if (!step.created_at) step.created_at = now();
                step.updated_at = now();
                const { sql, values } = buildInsert('track_steps', step);
                db.prepare(sql).run(...values);
                results.push(deserRow(db.prepare('SELECT * FROM track_steps WHERE id = ?').get(step.id)));
            }
            return results;
        });
        return insertMany(steps);
    } catch (err) {
        console.error('[Database] Error creating track steps:', err.message);
        return null;
    }
}

async function updateTrack(trackId, updates) {
    if (!db) return null;
    try {
        const { sql, values } = buildUpdate('tracks', { ...updates }, 'id', trackId);
        db.prepare(sql).run(...values);
        return deserRow(db.prepare('SELECT * FROM tracks WHERE id = ?').get(trackId));
    } catch (err) {
        console.error('[Database] Error updating track:', err.message);
        return null;
    }
}

// ============================================================================
// WORKFLOW OPERATIONS (React Flow visual editor)
// ============================================================================

async function getWorkflows(templatesOnly = false) {
    if (!db) return [];
    try {
        const sql = templatesOnly
            ? 'SELECT * FROM workflows WHERE is_template = 1 ORDER BY name'
            : 'SELECT * FROM workflows ORDER BY name';
        return deserRows(db.prepare(sql).all());
    } catch (err) {
        console.error('[Database] Error fetching workflows:', err.message);
        return [];
    }
}

async function saveWorkflow(workflow) {
    if (!db) return null;
    try {
        if (!workflow.id) workflow.id = uuid();
        workflow.updated_at = now();
        if (!workflow.created_at) workflow.created_at = now();
        const { sql, values } = buildInsert('workflows', workflow, 'id');
        db.prepare(sql).run(...values);
        return deserRow(db.prepare('SELECT * FROM workflows WHERE id = ?').get(workflow.id));
    } catch (err) {
        console.error('[Database] Error saving workflow:', err.message);
        return null;
    }
}

// ============================================================================
// DASHBOARD STATISTICS
// ============================================================================

async function getDashboardStats() {
    if (!db) return {
        tasksByStatus: {}, activeProjectWorkflows: 0,
        artifactsInReview: { total: 0, project: 0, task: 0, items: [] }
    };

    try {
        // Count through the status index; do not materialize historical artifacts.
        const tasksByStatus = Object.fromEntries(db.prepare(
            'SELECT status, COUNT(*) AS total FROM tasks GROUP BY status'
        ).all().map(row => [row.status, row.total]));
        // Apply the existing terminal/project exclusions before reading TEXT
        // payloads. This preserves unassigned tasks and legacy status aliases.
        const tasks = db.prepare(`
            SELECT t.id, t.project_id, t.name, t.status, t.research_output, t.plan_output,
                   t.walkthrough, t.research_metadata, t.plan_metadata, t.supervisor_status
            FROM tasks t
            WHERE lower(replace(COALESCE(t.status, ''), '-', '_'))
                NOT IN ('cancelled', 'canceled', 'complete', 'completed', 'done', 'archived')
              AND NOT EXISTS (SELECT 1 FROM projects p WHERE p.id = t.project_id AND p.status = 'archived')
        `).all();

        // Archived projects are retired — their artifacts should never appear in the review queue.
        const archivedProjectIds = new Set(
            db.prepare("SELECT id FROM projects WHERE status = 'archived'").all().map(r => r.id)
        );

        const reviewItems = [];
        tasks.forEach(task => {
            const parsed = parseTaskFields({ ...task });
            if (parsed.researchReport?.content && !parsed.researchReport.approvedAt && !parsed.researchReport.rejectedAt) {
                reviewItems.push({ type: 'task-research', id: task.id, projectId: task.project_id, name: `Research: ${task.name}`, level: 'Task' });
            }
            if (parsed.implementationPlan?.content && !parsed.implementationPlan.approvedAt && !parsed.implementationPlan.rejectedAt) {
                reviewItems.push({ type: 'task-plan', id: task.id, projectId: task.project_id, name: `Plan: ${task.name}`, level: 'Task' });
            }
            if (parsed.walkthrough?.content && !parsed.walkthrough.approvedAt && !parsed.walkthrough.rejectedAt) {
                reviewItems.push({ type: 'task-walkthrough', id: task.id, projectId: task.project_id, name: `Walkthrough: ${task.name}`, level: 'Task' });
            }
        });

        // 2. Project Workflows
        const workflows = db.prepare('SELECT id, project_id, name, status, current_stage FROM project_workflows').all();
        let activeWorkflows = 0;
        workflows.forEach(wf => {
            if (archivedProjectIds.has(wf.project_id)) return;
            if (wf.status === 'in_progress') activeWorkflows++;
            if (wf.status === 'review') {
                reviewItems.push({ type: 'project-workflow', id: wf.id, projectId: wf.project_id, name: `Workflow: ${wf.name}`, level: 'Project' });
            }
        });

        // 3. Context reviews
        const contexts = db.prepare("SELECT project_id, context_type, status FROM project_contexts WHERE status = 'review_pending'").all();
        contexts.forEach(ctx => {
            if (archivedProjectIds.has(ctx.project_id)) return;
            reviewItems.push({ type: 'project-context', id: `${ctx.project_id}-${ctx.context_type}`, projectId: ctx.project_id, name: `Context: ${ctx.context_type}`, level: 'Project' });
        });

        return {
            tasksByStatus, activeProjectWorkflows: activeWorkflows,
            artifactsInReview: {
                total: reviewItems.length,
                project: reviewItems.filter(i => i.level === 'Project').length,
                task: reviewItems.filter(i => i.level === 'Task').length,
                items: reviewItems
            }
        };
    } catch (error) {
        console.error('[Database] Error fetching dashboard stats:', error.message);
        return { tasksByStatus: {}, activeProjectWorkflows: 0, artifactsInReview: { total: 0, project: 0, task: 0, items: [] } };
    }
}

// ============================================================================
// USAGE TRACKING
// ============================================================================

async function recordUsage(model, inputTokens, outputTokens, source = 'unknown') {
    if (!db) return;
    try {
        const today = new Date().toISOString().split('T')[0];
        db.prepare(`
            INSERT INTO usage_stats
                (id, date, model, source, input_tokens, output_tokens, total_tokens, request_count)
            VALUES (?, ?, ?, ?, ?, ?, ?, 1)
            ON CONFLICT(date, model, source) DO UPDATE SET
                input_tokens = usage_stats.input_tokens + excluded.input_tokens,
                output_tokens = usage_stats.output_tokens + excluded.output_tokens,
                total_tokens = usage_stats.total_tokens + excluded.total_tokens,
                request_count = usage_stats.request_count + 1
        `).run(uuid(), today, model, source ?? 'unknown', inputTokens, outputTokens, inputTokens + outputTokens);
    } catch (err) {
        console.error('[Database] Error recording usage:', err.message);
    }
}

function normalizeNumber(value) {
    if (typeof value === 'string') {
        const parsed = parseInt(value, 10);
        return Number.isFinite(parsed) ? parsed : 0;
    }
    return Number.isFinite(value) ? value : 0;
}

async function getUsageStats(startDate, endDate) {
    if (!db) return [];
    try {
        const rows = db.prepare(
            'SELECT * FROM usage_stats WHERE date >= ? AND date <= ? ORDER BY date DESC LIMIT 100'
        ).all(startDate, endDate);
        return rows.map(row => ({
            ...row,
            input_tokens: normalizeNumber(row.input_tokens),
            output_tokens: normalizeNumber(row.output_tokens),
            total_tokens: normalizeNumber(row.total_tokens),
            request_count: normalizeNumber(row.request_count)
        }));
    } catch (err) {
        console.error('[Database] Error fetching usage stats:', err.message);
        return [];
    }
}

// ============================================================================
// DASHBOARD INITIATIVE OPERATIONS
// ============================================================================

async function getDashboardInitiatives(status = null) {
    if (!db) return [];
    try {
        const sql = status
            ? 'SELECT * FROM dashboard_initiatives WHERE status = ? ORDER BY created_at DESC'
            : 'SELECT * FROM dashboard_initiatives ORDER BY created_at DESC';
        return deserRows(status ? db.prepare(sql).all(status) : db.prepare(sql).all());
    } catch (err) {
        console.error('[Database] Error fetching dashboard initiatives:', err.message);
        return [];
    }
}

async function getDashboardInitiative(initiativeId) {
    if (!db) return null;
    try {
        return deserRow(db.prepare('SELECT * FROM dashboard_initiatives WHERE id = ?').get(initiativeId)) || null;
    } catch (err) {
        console.error('[Database] Error fetching dashboard initiative:', err.message);
        return null;
    }
}

async function createDashboardInitiative(initiative) {
    if (!db) return null;
    try {
        if (!initiative.id) initiative.id = uuid();
        if (!initiative.created_at) initiative.created_at = now();
        initiative.updated_at = now();
        const { sql, values } = buildInsert('dashboard_initiatives', initiative);
        db.prepare(sql).run(...values);
        return deserRow(db.prepare('SELECT * FROM dashboard_initiatives WHERE id = ?').get(initiative.id));
    } catch (err) {
        console.error('[Database] Error creating dashboard initiative:', err.message);
        return null;
    }
}

async function updateDashboardInitiative(initiativeId, updates) {
    if (!db) return null;
    try {
        const { sql, values } = buildUpdate('dashboard_initiatives', { ...updates }, 'id', initiativeId);
        db.prepare(sql).run(...values);
        return deserRow(db.prepare('SELECT * FROM dashboard_initiatives WHERE id = ?').get(initiativeId));
    } catch (err) {
        console.error('[Database] Error updating dashboard initiative:', err.message);
        return null;
    }
}

async function deleteDashboardInitiative(initiativeId) {
    if (!db) return false;
    try {
        db.prepare('DELETE FROM dashboard_initiatives WHERE id = ?').run(initiativeId);
        return true;
    } catch (err) {
        console.error('[Database] Error deleting dashboard initiative:', err.message);
        return false;
    }
}

async function getInitiativeProgress(initiativeId) {
    if (!db) return [];
    try {
        // Manual join: initiative_project_status + projects
        const rows = db.prepare(`
            SELECT ips.*, p.id as p_id, p.name as p_name, p.path as p_path
            FROM initiative_project_status ips
            LEFT JOIN projects p ON ips.project_id = p.id
            WHERE ips.initiative_id = ?
            ORDER BY ips.started_at DESC
        `).all(initiativeId);

        return deserRows(rows).map(row => ({
            ...row,
            project: row.p_id ? { id: row.p_id, name: row.p_name, path: row.p_path } : null,
            p_id: undefined, p_name: undefined, p_path: undefined
        }));
    } catch (err) {
        console.error('[Database] Error fetching initiative progress:', err.message);
        return [];
    }
}

async function updateInitiativeProjectStatus(initiativeId, projectId, statusUpdate) {
    if (!db) return null;
    try {
        const row = {
            id: uuid(),
            initiative_id: initiativeId,
            project_id: projectId,
            ...statusUpdate,
            updated_at: now()
        };
        const { sql, values } = buildInsert('initiative_project_status', row, 'initiative_id,project_id');
        db.prepare(sql).run(...values);
        return deserRow(
            db.prepare('SELECT * FROM initiative_project_status WHERE initiative_id = ? AND project_id = ?')
                .get(initiativeId, projectId)
        );
    } catch (err) {
        console.error('[Database] Error updating initiative project status:', err.message);
        return null;
    }
}

// ============================================================================
// PROJECT WORKFLOW OPERATIONS
// ============================================================================

async function getProjectWorkflows(projectId, status = null) {
    if (!db) return [];
    try {
        let sql = 'SELECT * FROM project_workflows WHERE project_id = ?';
        const params = [projectId];
        if (status) { sql += ' AND status = ?'; params.push(status); }
        sql += ' ORDER BY created_at DESC';
        return deserRows(db.prepare(sql).all(...params));
    } catch (err) {
        console.error('[Database] Error fetching project workflows:', err.message);
        return [];
    }
}

async function getProjectWorkflow(workflowId) {
    if (!db) return null;
    try {
        const row = db.prepare(`
            SELECT pw.*, p.id as p_id, p.name as p_name, p.path as p_path
            FROM project_workflows pw
            LEFT JOIN projects p ON pw.project_id = p.id
            WHERE pw.id = ?
        `).get(workflowId);
        if (!row) return null;
        const result = deserRow(row);
        result.project = row.p_id ? { id: row.p_id, name: row.p_name, path: row.p_path } : null;
        delete result.p_id; delete result.p_name; delete result.p_path;
        return result;
    } catch (err) {
        console.error('[Database] Error fetching project workflow:', err.message);
        return null;
    }
}

async function createProjectWorkflow(workflow) {
    if (!db) return null;
    try {
        if (!workflow.id) workflow.id = uuid();
        if (!workflow.created_at) workflow.created_at = now();
        workflow.updated_at = now();
        const { sql, values } = buildInsert('project_workflows', workflow);
        db.prepare(sql).run(...values);
        return deserRow(db.prepare('SELECT * FROM project_workflows WHERE id = ?').get(workflow.id));
    } catch (err) {
        console.error('[Database] Error creating project workflow:', err.message);
        return null;
    }
}

async function updateProjectWorkflow(workflowId, updates) {
    if (!db) return null;
    try {
        const { sql, values } = buildUpdate('project_workflows', { ...updates }, 'id', workflowId);
        db.prepare(sql).run(...values);
        return deserRow(db.prepare('SELECT * FROM project_workflows WHERE id = ?').get(workflowId));
    } catch (err) {
        console.error('[Database] Error updating project workflow:', err.message);
        return null;
    }
}

async function deleteProjectWorkflow(workflowId) {
    if (!db) return false;
    try {
        db.prepare('DELETE FROM project_workflows WHERE id = ?').run(workflowId);
        return true;
    } catch (err) {
        console.error('[Database] Error deleting project workflow:', err.message);
        return false;
    }
}

// ============================================================================
// MODEL OPERATIONS
// ============================================================================

async function getModels(activeOnly = true) {
    if (!db) throw new Error('Database connection required for models');
    try {
        const sql = activeOnly
            ? 'SELECT * FROM models WHERE is_active = 1 ORDER BY sort_order'
            : 'SELECT * FROM models ORDER BY sort_order';
        return deserRows(db.prepare(sql).all());
    } catch (err) {
        console.error('[Database] Error fetching models:', err.message);
        throw new Error(`Failed to fetch models: ${err.message}`);
    }
}

async function getModel(modelId) {
    if (!db) throw new Error('Database connection required for models');
    try {
        const row = db.prepare('SELECT * FROM models WHERE id = ?').get(modelId);
        return deserRow(row) || null;
    } catch (err) {
        console.error('[Database] Error fetching model:', err.message);
        throw new Error(`Failed to fetch model: ${err.message}`);
    }
}

async function upsertModel(model) {
    if (!db) throw new Error('Database connection required for models');
    try {
        model.updated_at = now();
        if (!model.created_at) model.created_at = now();
        const { sql, values } = buildInsert('models', model, 'id');
        db.prepare(sql).run(...values);
        return deserRow(db.prepare('SELECT * FROM models WHERE id = ?').get(model.id));
    } catch (err) {
        console.error('[Database] Error upserting model:', err.message);
        throw new Error(`Failed to upsert model: ${err.message}`);
    }
}

async function deleteModel(modelId) {
    if (!db) throw new Error('Database connection required for models');
    try {
        db.prepare('DELETE FROM models WHERE id = ?').run(modelId);
        return true;
    } catch (err) {
        console.error('[Database] Error deleting model:', err.message);
        throw new Error(`Failed to delete model: ${err.message}`);
    }
}

async function getDefaultModelForTask(taskType) {
    if (!db) throw new Error('Database connection required for models');
    try {
        const row = db.prepare(
            'SELECT * FROM models WHERE is_default_for_task = ? AND is_active = 1'
        ).get(taskType);
        return deserRow(row) || null;
    } catch (err) {
        console.error('[Database] Error fetching default model for task:', err.message);
        throw new Error(`Failed to fetch default model: ${err.message}`);
    }
}

async function upsertModelAlias(aliasRecord) {
    if (!db) throw new Error('Database connection required for model aliases');
    try {
        const record = {
            alias: aliasRecord.alias,
            target: aliasRecord.target,
            description: aliasRecord.description || null,
            is_active: aliasRecord.is_active === undefined ? 1 : aliasRecord.is_active,
            updated_at: now(),
            created_at: aliasRecord.created_at || now()
        };
        const { sql, values } = buildInsert('model_aliases', record, 'alias');
        db.prepare(sql).run(...values);
        return deserRow(db.prepare('SELECT * FROM model_aliases WHERE alias = ?').get(record.alias));
    } catch (err) {
        console.error('[Database] Error upserting model alias:', err.message);
        throw new Error(`Failed to upsert model alias: ${err.message}`);
    }
}

async function getModelAliases(activeOnly = true) {
    if (!db) throw new Error('Database connection required for model aliases');
    try {
        const sql = activeOnly
            ? 'SELECT * FROM model_aliases WHERE is_active = 1 ORDER BY alias'
            : 'SELECT * FROM model_aliases ORDER BY alias';
        return deserRows(db.prepare(sql).all());
    } catch (err) {
        console.error('[Database] Error fetching model aliases:', err.message);
        throw new Error(`Failed to fetch model aliases: ${err.message}`);
    }
}

async function upsertModelRole(roleRecord) {
    if (!db) throw new Error('Database connection required for model roles');
    try {
        // A save that names no description keeps the role's own: the Model Control
        // picker sends only the assignment. An update keeps when the row was made.
        const existing = db.prepare('SELECT description, created_at FROM model_roles WHERE role = ?').get(roleRecord.role);
        const record = {
            role: roleRecord.role,
            assignment: roleRecord.assignment,
            description: roleRecord.description === undefined
                ? (existing?.description ?? null)
                : (roleRecord.description || null),
            is_active: roleRecord.is_active === undefined ? 1 : roleRecord.is_active,
            updated_at: now(),
            created_at: roleRecord.created_at || existing?.created_at || now()
        };
        const { sql, values } = buildInsert('model_roles', record, 'role');
        db.prepare(sql).run(...values);
        return deserRow(db.prepare('SELECT * FROM model_roles WHERE role = ?').get(record.role));
    } catch (err) {
        console.error('[Database] Error upserting model role:', err.message);
        throw new Error(`Failed to upsert model role: ${err.message}`);
    }
}

async function getModelRoles(activeOnly = true) {
    if (!db) throw new Error('Database connection required for model roles');
    try {
        const sql = activeOnly
            ? 'SELECT * FROM model_roles WHERE is_active = 1 ORDER BY role'
            : 'SELECT * FROM model_roles ORDER BY role';
        return deserRows(db.prepare(sql).all());
    } catch (err) {
        console.error('[Database] Error fetching model roles:', err.message);
        throw new Error(`Failed to fetch model roles: ${err.message}`);
    }
}

async function getModelRole(role) {
    if (!db) throw new Error('Database connection required for model roles');
    try {
        return deserRow(db.prepare('SELECT * FROM model_roles WHERE role = ?').get(role)) || null;
    } catch (err) {
        console.error('[Database] Error fetching model role:', err.message);
        throw new Error(`Failed to fetch model role: ${err.message}`);
    }
}

/**
 * Remove one model-control role row. Returns the row as it was, or null when
 * no such role exists. A role listed in the fresh-database seed above is put
 * back by the next boot's INSERT OR IGNORE; deleting is for roles nothing
 * seeds any more (task 7266e9f3: the retired trading.council row).
 */
async function deleteModelRole(role) {
    if (!db) throw new Error('Database connection required for model roles');
    try {
        const existing = deserRow(db.prepare('SELECT * FROM model_roles WHERE role = ?').get(role)) || null;
        if (!existing) return null;
        db.prepare('DELETE FROM model_roles WHERE role = ?').run(role);
        return existing;
    } catch (err) {
        console.error('[Database] Error deleting model role:', err.message);
        throw new Error(`Failed to delete model role: ${err.message}`);
    }
}

async function upsertProjectModelAlias(projectId, aliasRecord) {
    if (!db) throw new Error('Database connection required for project model aliases');
    try {
        const record = {
            project_id: projectId,
            alias: aliasRecord.alias,
            target: aliasRecord.target,
            description: aliasRecord.description || null,
            updated_at: now(),
            created_at: aliasRecord.created_at || now()
        };
        const { sql, values } = buildInsert('project_model_aliases', record, 'project_id, alias');
        db.prepare(sql).run(...values);
        return deserRow(db.prepare('SELECT * FROM project_model_aliases WHERE project_id = ? AND alias = ?').get(projectId, record.alias));
    } catch (err) {
        console.error('[Database] Error upserting project model alias:', err.message);
        throw new Error(`Failed to upsert project model alias: ${err.message}`);
    }
}

async function getProjectModelAliases(projectId) {
    if (!db) throw new Error('Database connection required for project model aliases');
    try {
        return deserRows(db.prepare('SELECT * FROM project_model_aliases WHERE project_id = ? ORDER BY alias').all(projectId));
    } catch (err) {
        console.error('[Database] Error fetching project model aliases:', err.message);
        throw new Error(`Failed to fetch project model aliases: ${err.message}`);
    }
}

async function setModelControlSetting(key, value) {
    if (!db) throw new Error('Database connection required for model control settings');
    try {
        const record = { key, value, updated_at: now() };
        const { sql, values } = buildInsert('model_control_settings', record, 'key');
        db.prepare(sql).run(...values);
        return getModelControlSetting(key);
    } catch (err) {
        console.error('[Database] Error setting model control setting:', err.message);
        throw new Error(`Failed to set model control setting: ${err.message}`);
    }
}

async function getModelControlSetting(key) {
    if (!db) throw new Error('Database connection required for model control settings');
    try {
        const row = deserRow(db.prepare('SELECT * FROM model_control_settings WHERE key = ?').get(key));
        return row ? row.value : null;
    } catch (err) {
        console.error('[Database] Error fetching model control setting:', err.message);
        throw new Error(`Failed to fetch model control setting: ${err.message}`);
    }
}

// Local model switches (task fa032fc0): one row per choice of local model.
async function recordLocalModelSwitch(row) {
    if (!db) throw new Error('Database connection required for local model switches');
    try {
        const record = {
            id: row.id,
            selection_id: row.selection_id,
            action: row.action,
            from_model: row.from_model || null,
            from_label: row.from_label || null,
            to_model: row.to_model,
            to_label: row.to_label || null,
            surface: row.surface,
            requested_at: row.requested_at,
            status: row.status,
            applied_at: row.applied_at || null,
            replaced_at: row.replaced_at || null,
            details: row.details || {},
        };
        const { sql, values } = buildInsert('local_model_switches', record);
        db.prepare(sql).run(...values);
        return deserRow(db.prepare('SELECT * FROM local_model_switches WHERE id = ?').get(record.id));
    } catch (err) {
        console.error('[Database] Error recording local model switch:', err.message);
        throw new Error(`Failed to record local model switch: ${err.message}`);
    }
}

async function updateLocalModelSwitch(id, fields) {
    if (!db) throw new Error('Database connection required for local model switches');
    const allowed = ['status', 'applied_at', 'replaced_at', 'details'];
    const keys = Object.keys(fields || {}).filter(k => allowed.includes(k));
    if (!keys.length) return null;
    try {
        db.prepare(`UPDATE local_model_switches SET ${keys.map(k => `"${k}" = ?`).join(', ')} WHERE id = ?`)
            .run(...keys.map(k => ser(fields[k])), id);
        return deserRow(db.prepare('SELECT * FROM local_model_switches WHERE id = ?').get(id)) || null;
    } catch (err) {
        console.error('[Database] Error updating local model switch:', err.message);
        throw new Error(`Failed to update local model switch: ${err.message}`);
    }
}

/** Every recorded switch, newest first. */
async function getLocalModelSwitches() {
    if (!db) throw new Error('Database connection required for local model switches');
    try {
        return deserRows(db.prepare('SELECT * FROM local_model_switches ORDER BY requested_at DESC, rowid DESC').all());
    } catch (err) {
        console.error('[Database] Error fetching local model switches:', err.message);
        throw new Error(`Failed to fetch local model switches: ${err.message}`);
    }
}

async function setProjectModelControlSetting(projectId, key, value) {
    if (!db) throw new Error('Database connection required for project model control settings');
    try {
        const record = { project_id: projectId, key, value, updated_at: now() };
        const { sql, values } = buildInsert('project_model_control_settings', record, 'project_id, key');
        db.prepare(sql).run(...values);
        return getProjectModelControlSetting(projectId, key);
    } catch (err) {
        console.error('[Database] Error setting project model control setting:', err.message);
        throw new Error(`Failed to set project model control setting: ${err.message}`);
    }
}

async function getProjectModelControlSetting(projectId, key) {
    if (!db) throw new Error('Database connection required for project model control settings');
    try {
        const row = deserRow(db.prepare('SELECT * FROM project_model_control_settings WHERE project_id = ? AND key = ?').get(projectId, key));
        return row ? row.value : null;
    } catch (err) {
        console.error('[Database] Error fetching project model control setting:', err.message);
        throw new Error(`Failed to fetch project model control setting: ${err.message}`);
    }
}

async function createModelExecutionSnapshot(snapshot) {
    if (!db) throw new Error('Database connection required for model execution snapshots');
    try {
        const record = {
            id: snapshot.id || uuid(),
            ...snapshot,
            local_only_active: snapshot.local_only_active ? 1 : 0,
            fallback_used: snapshot.fallback_used ? 1 : 0,
            created_at: snapshot.created_at || now()
        };
        const { sql, values } = buildInsert('model_execution_snapshots', record);
        db.prepare(sql).run(...values);
        return deserRow(db.prepare('SELECT * FROM model_execution_snapshots WHERE id = ?').get(record.id));
    } catch (err) {
        console.error('[Database] Error creating model execution snapshot:', err.message);
        throw new Error(`Failed to create model execution snapshot: ${err.message}`);
    }
}

async function getModelExecutionSnapshots(filters = {}) {
    if (!db) throw new Error('Database connection required for model execution snapshots');
    try {
        const where = [];
        const values = [];
        const filterMap = {
            projectId: 'project_id',
            taskId: 'task_id',
            calendarEventId: 'calendar_event_id',
            workflowId: 'workflow_id',
            workflowRunId: 'workflow_run_id',
            nodeId: 'node_id',
            conversationId: 'conversation_id',
            messageId: 'message_id',
            commandId: 'command_id',
            provider: 'provider',
            resolvedModelId: 'resolved_model_id',
        };

        for (const [inputKey, column] of Object.entries(filterMap)) {
            if (filters[inputKey]) {
                where.push(`${column} = ?`);
                values.push(filters[inputKey]);
            }
        }

        if (filters.fallbackUsed !== undefined) {
            where.push('fallback_used = ?');
            values.push(filters.fallbackUsed ? 1 : 0);
        }
        if (filters.localOnlyActive !== undefined) {
            where.push('local_only_active = ?');
            values.push(filters.localOnlyActive ? 1 : 0);
        }

        const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
        const limit = Math.min(Math.max(Number(filters.limit) || 50, 1), 200);
        const offset = Math.max(Number(filters.offset) || 0, 0);

        const total = db.prepare(`SELECT COUNT(*) AS count FROM model_execution_snapshots ${whereSql}`).get(...values).count;
        const snapshots = deserRows(db.prepare(`
            SELECT *
            FROM model_execution_snapshots
            ${whereSql}
            ORDER BY created_at DESC
            LIMIT ? OFFSET ?
        `).all(...values, limit, offset));

        return { snapshots, total, limit, offset };
    } catch (err) {
        console.error('[Database] Error fetching model execution snapshots:', err.message);
        throw new Error(`Failed to fetch model execution snapshots: ${err.message}`);
    }
}

// ============================================================================
// NEW WRAPPER FUNCTIONS (for server consumers that used db.supabase directly)
// ============================================================================

// --- Audit Log ---
async function insertAuditLog(entry) {
    if (!db) return null;
    try {
        if (!entry.id) entry.id = uuid();
        if (!entry.created_at) entry.created_at = now();
        const { sql, values } = buildInsert('agent_audit_log', entry);
        db.prepare(sql).run(...values);
        return deserRow(db.prepare('SELECT * FROM agent_audit_log WHERE id = ?').get(entry.id));
    } catch (err) {
        console.error('[Database] Error inserting audit log:', err.message);
        return null;
    }
}

async function getAuditLogs(filters = {}) {
    if (!db) return [];
    try {
        let sql = 'SELECT * FROM agent_audit_log WHERE 1=1';
        const params = [];
        if (filters.action) { sql += ' AND action = ?'; params.push(filters.action); }
        if (filters.actor) { sql += ' AND actor = ?'; params.push(filters.actor); }
        if (filters.target_type) { sql += ' AND target_type = ?'; params.push(filters.target_type); }
        if (filters.target_id) { sql += ' AND target_id = ?'; params.push(filters.target_id); }
        sql += ' ORDER BY created_at DESC LIMIT ?';
        params.push(filters.limit || 100);
        return deserRows(db.prepare(sql).all(...params));
    } catch (err) {
        console.error('[Database] Error fetching audit logs:', err.message);
        return [];
    }
}

async function getAuditLogEntry(id) {
    if (!db) return null;
    try {
        return deserRow(db.prepare('SELECT * FROM agent_audit_log WHERE id = ?').get(id)) || null;
    } catch (err) {
        console.error('[Database] Error fetching audit log entry:', err.message);
        return null;
    }
}

// --- API Quotas ---
async function getQuota(endpoint, period = 'daily') {
    if (!db) return null;
    try {
        return deserRow(db.prepare('SELECT * FROM usage_quotas WHERE endpoint = ? AND period = ?').get(endpoint, period)) || null;
    } catch (err) {
        console.error('[Database] Error fetching quota:', err.message);
        return null;
    }
}

async function upsertQuota(quota) {
    if (!db) return null;
    try {
        if (!quota.id) quota.id = uuid();
        quota.updated_at = now();
        const { sql, values } = buildInsert('usage_quotas', quota, 'endpoint,period');
        db.prepare(sql).run(...values);
        return deserRow(
            db.prepare('SELECT * FROM usage_quotas WHERE endpoint = ? AND period = ?')
                .get(quota.endpoint, quota.period)
        );
    } catch (err) {
        console.error('[Database] Error upserting quota:', err.message);
        return null;
    }
}

async function updateQuota(id, updates) {
    if (!db) return null;
    try {
        const { sql, values } = buildUpdate('usage_quotas', { ...updates }, 'id', id);
        db.prepare(sql).run(...values);
        return deserRow(db.prepare('SELECT * FROM usage_quotas WHERE id = ?').get(id));
    } catch (err) {
        console.error('[Database] Error updating quota:', err.message);
        return null;
    }
}

// --- MCP Scopes ---
async function getMcpScopes() {
    if (!db) return [];
    try {
        return deserRows(db.prepare('SELECT * FROM mcp_server_scopes ORDER BY server_name').all());
    } catch (err) {
        console.error('[Database] Error fetching MCP scopes:', err.message);
        return [];
    }
}

async function upsertMcpScope(scope) {
    if (!db) return null;
    try {
        if (!scope.id) scope.id = uuid();
        scope.updated_at = now();
        if (!scope.created_at) scope.created_at = now();
        const { sql, values } = buildInsert('mcp_server_scopes', scope, 'server_name');
        db.prepare(sql).run(...values);
        return deserRow(
            db.prepare('SELECT * FROM mcp_server_scopes WHERE server_name = ?').get(scope.server_name)
        );
    } catch (err) {
        console.error('[Database] Error upserting MCP scope:', err.message);
        return null;
    }
}

async function deleteMcpScope(serverName) {
    if (!db) return false;
    try {
        db.prepare('DELETE FROM mcp_server_scopes WHERE server_name = ?').run(serverName);
        return true;
    } catch (err) {
        console.error('[Database] Error deleting MCP scope:', err.message);
        return false;
    }
}

// --- Execution Steps ---
async function getExecutionSteps(projectId, featureId) {
    if (!db) return [];
    try {
        let sql = 'SELECT * FROM execution_steps WHERE project_id = ?';
        const params = [projectId];
        if (featureId) { sql += ' AND task_id = ?'; params.push(featureId); }
        sql += ' ORDER BY created_at ASC';
        return deserRows(db.prepare(sql).all(...params));
    } catch (err) {
        console.error('[Database] Error fetching execution steps:', err.message);
        return [];
    }
}

async function insertExecutionStep(step) {
    if (!db) return null;
    try {
        if (!step.id) step.id = uuid();
        if (!step.created_at) step.created_at = now();
        const { sql, values } = buildInsert('execution_steps', step);
        db.prepare(sql).run(...values);
        return deserRow(db.prepare('SELECT * FROM execution_steps WHERE id = ?').get(step.id));
    } catch (err) {
        console.error('[Database] Error inserting execution step:', err.message);
        return null;
    }
}

// --- Inline Comments ---
async function getInlineComments(projectId, featureId) {
    if (!db) return [];
    try {
        let sql = 'SELECT * FROM inline_comments WHERE project_id = ?';
        const params = [projectId];
        if (featureId) { sql += ' AND task_id = ?'; params.push(featureId); }
        sql += ' ORDER BY created_at ASC';
        return deserRows(db.prepare(sql).all(...params));
    } catch (err) {
        console.error('[Database] Error fetching inline comments:', err.message);
        return [];
    }
}

async function insertInlineComment(comment) {
    if (!db) return null;
    try {
        if (!comment.id) comment.id = uuid();
        if (!comment.created_at) comment.created_at = now();
        const { sql, values } = buildInsert('inline_comments', comment);
        db.prepare(sql).run(...values);
        return deserRow(db.prepare('SELECT * FROM inline_comments WHERE id = ?').get(comment.id));
    } catch (err) {
        console.error('[Database] Error inserting inline comment:', err.message);
        return null;
    }
}

async function updateInlineComment(commentId, updates) {
    if (!db) return null;
    try {
        const { sql, values } = buildUpdate('inline_comments', { ...updates }, 'id', commentId);
        db.prepare(sql).run(...values);
        return deserRow(db.prepare('SELECT * FROM inline_comments WHERE id = ?').get(commentId));
    } catch (err) {
        console.error('[Database] Error updating inline comment:', err.message);
        return null;
    }
}

// ============================================================================
// NOTES (Agent Scratchpad)
// ============================================================================

/**
 * Get notes, optionally filtered by project.
 * If projectId is null/undefined, returns global notes (project_id IS NULL).
 * If projectId is a string, returns notes for that project.
 * If projectId is '__all__', returns all notes.
 */
async function getNotes(projectId) {
    if (!db) return [];
    try {
        if (projectId === '__all__') {
            return deserRows(db.prepare('SELECT * FROM notes ORDER BY pinned DESC, created_at DESC').all());
        } else if (projectId) {
            return deserRows(db.prepare('SELECT * FROM notes WHERE project_id = ? ORDER BY pinned DESC, created_at DESC').all(projectId));
        } else {
            return deserRows(db.prepare('SELECT * FROM notes WHERE project_id IS NULL ORDER BY pinned DESC, created_at DESC').all());
        }
    } catch (err) {
        console.error('[Database] Error fetching notes:', err.message);
        return [];
    }
}

async function createNote({ project_id, content, category, source }) {
    if (!db) return null;
    try {
        const note = {
            id: crypto.randomUUID(),
            project_id: project_id || null,
            content,
            category: category || 'general',
            source: source || 'praxis',
            pinned: 0,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString()
        };
        const { sql, values } = buildInsert('notes', note);
        db.prepare(sql).run(...values);
        return deserRow(db.prepare('SELECT * FROM notes WHERE id = ?').get(note.id));
    } catch (err) {
        console.error('[Database] Error creating note:', err.message);
        return null;
    }
}

async function updateNote(noteId, updates) {
    if (!db) return null;
    try {
        updates.updated_at = new Date().toISOString();
        const { sql, values } = buildUpdate('notes', { ...updates }, 'id', noteId);
        db.prepare(sql).run(...values);
        return deserRow(db.prepare('SELECT * FROM notes WHERE id = ?').get(noteId));
    } catch (err) {
        console.error('[Database] Error updating note:', err.message);
        return null;
    }
}

async function deleteNote(noteId) {
    if (!db) return false;
    try {
        db.prepare('DELETE FROM notes WHERE id = ?').run(noteId);
        return true;
    } catch (err) {
        console.error('[Database] Error deleting note:', err.message);
        return false;
    }
}

/**
 * Mark a note as ingested into The Cortex (Neo4j + Pinecone).
 * Stamps cortex_ingested_at with the current ISO timestamp.
 */
async function markNoteIngested(noteId) {
    if (!db) return null;
    try {
        db.prepare(
            'UPDATE notes SET cortex_ingested_at = ?, updated_at = ? WHERE id = ?'
        ).run(new Date().toISOString(), new Date().toISOString(), noteId);
        return deserRow(db.prepare('SELECT * FROM notes WHERE id = ?').get(noteId));
    } catch (err) {
        console.error('[Database] Error marking note ingested:', err.message);
        return null;
    }
}

/**
 * Get notes that have NOT been ingested into The Cortex.
 * Optionally filter by category (e.g., 'ingested', 'daily-log', 'revenue-ideas').
 */
async function getUningestedNotes(category = null) {
    if (!db) return [];
    try {
        if (category) {
            return deserRows(
                db.prepare(
                    'SELECT * FROM notes WHERE cortex_ingested_at IS NULL AND category = ? ORDER BY created_at DESC'
                ).all(category)
            );
        }
        return deserRows(
            db.prepare(
                'SELECT * FROM notes WHERE cortex_ingested_at IS NULL ORDER BY created_at DESC'
            ).all()
        );
    } catch (err) {
        console.error('[Database] Error fetching uningested notes:', err.message);
        return [];
    }
}

// ============================================================================
// CONTACTS (shared stakeholder directory + per-project role links)
// ============================================================================

async function listContacts({ search = null, limit = 200 } = {}) {
    if (!db) return [];
    try {
        if (search) {
            const q = `%${search.toLowerCase()}%`;
            return deserRows(db.prepare(
                `SELECT * FROM contacts
                 WHERE lower(name) LIKE ? OR lower(coalesce(email,'')) LIKE ? OR lower(coalesce(relationship,'')) LIKE ?
                 ORDER BY name COLLATE NOCASE LIMIT ?`
            ).all(q, q, q, limit));
        }
        return deserRows(db.prepare('SELECT * FROM contacts ORDER BY name COLLATE NOCASE LIMIT ?').all(limit));
    } catch (err) {
        console.error('[Database] Error listing contacts:', err.message);
        return [];
    }
}

async function getContact(id) {
    if (!db) return null;
    const row = db.prepare('SELECT * FROM contacts WHERE id = ?').get(id);
    if (!row) return null;
    const contact = deserRow(row);
    contact.projects = deserRows(db.prepare(
        `SELECT pc.project_id, pc.role, pc.notes AS link_notes, pc.decision_maker, pc.added_at, p.name AS project_name
         FROM project_contacts pc JOIN projects p ON p.id = pc.project_id
         WHERE pc.contact_id = ? ORDER BY pc.added_at DESC`
    ).all(id));
    return contact;
}

async function findContactByEmail(email) {
    if (!db || !email) return null;
    const row = db.prepare('SELECT * FROM contacts WHERE lower(email) = lower(?)').get(String(email).trim());
    return row ? deserRow(row) : null;
}

/**
 * Mint a unique seat id for a human member: "human:<name-slug>", suffixed
 * -2/-3… on collision. The seat id is the council reputation ledger's key,
 * so it must be stable and unique for the member's lifetime.
 */
function mintSeatId(name) {
    const slug = String(name)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 40) || 'member';
    let candidate = `human:${slug}`;
    for (let n = 2; n < 100; n++) {
        const taken = db.prepare('SELECT 1 FROM contacts WHERE seat_id = ?').get(candidate);
        if (!taken) return candidate;
        candidate = `human:${slug}-${n}`;
    }
    return `human:${slug}-${crypto.randomUUID().slice(0, 6)}`;
}

async function createContact({ name, email, phone, relationship, birthday, notes, preferences, expertise, interests, claims, source, kind, seat_id, status }) {
    if (!db) return null;
    try {
        const id = db.transaction(() => {
            const memberKind = kind === 'ai' ? 'ai' : 'human';
            const contact = {
                id: crypto.randomUUID(),
                name: String(name).trim(),
                kind: memberKind,
                // AI members carry their council seat id ("cli:codex"); humans get
                // a minted "human:<slug>" unless the caller supplied one.
                seat_id: seat_id || (memberKind === 'human' ? mintSeatId(name) : null),
                email: email ? String(email).trim() : null,
                phone: phone || null,
                relationship: relationship || null,
                birthday: birthday || null,
                notes: notes || null,
                preferences: JSON.stringify(preferences || {}),
                expertise: JSON.stringify(expertise || []),
                interests: JSON.stringify(interests || []),
                claims: JSON.stringify(claims || []),
                interaction_log: JSON.stringify([]),
                status: status === 'dormant' ? 'dormant' : 'active',
                source: source || 'operator',
                last_contact_at: null,
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString()
            };
            const { sql, values } = buildInsert('contacts', contact);
            db.prepare(sql).run(...values);
            captureMemberDirectoryChange(memberMemory, null,
                deserRow(db.prepare('SELECT * FROM contacts WHERE id = ?').get(contact.id)));
            return contact.id;
        }).immediate();
        return getContact(id);
    } catch (err) {
        console.error('[Database] Error creating contact:', err.message);
        return null;
    }
}

async function findContactBySeat(seatId) {
    if (!db || !seatId) return null;
    const row = db.prepare('SELECT * FROM contacts WHERE seat_id = ?').get(String(seatId).trim());
    return row ? deserRow(row) : null;
}

/** Full durable observation + bounded member-facing compatibility log in one transaction. */
async function appendContactLog(id, { note, source, at, source_ref, idempotency_key, touchContact = false } = {}) {
    if (!db || !note) return null;
    if (!db.prepare('SELECT 1 FROM contacts WHERE id = ?').get(id)) return null;
    const input = { kind: 'observation', text: note, evidence: 'observed', source: source || 'praxis' };
    if (source_ref !== undefined) input.source_ref = source_ref;
    if (idempotency_key !== undefined) input.idempotency_key = idempotency_key;
    if (at !== undefined) {
        const parsed = MemberMemoryInputSchema.safeParse({ ...input, occurred_at: at });
        if (parsed.success) input.occurred_at = parsed.data.occurred_at;
    }
    memberMemory.append(id, input, {
        ...(at !== undefined ? { legacyAt: at } : {}),
        onAppend(event) {
            const row = db.prepare('SELECT interaction_log FROM contacts WHERE id = ?').get(id);
            let log = [];
            try { log = JSON.parse(row.interaction_log || '[]'); } catch { /* rebuild from empty */ }
            if (!Array.isArray(log)) log = [];
            // A bounded copy of member memory, which keeps every entry whole:
            // every contact read returns this row, and readers use at most the
            // last 40 entries. A long note says where the rest is (it was cut
            // silently until 2026-11-01).
            const note = event.text.length > 2000
                ? `${event.text.slice(0, 2000)}… [cut at 2,000 of ${event.text.length.toLocaleString('en-US')} characters; the whole note is in member memory]`
                : event.text;
            log.push({ at: at || event.recorded_at, note, source: event.source });
            log = log.slice(-200);
            const now = event.recorded_at;
            db.prepare(`UPDATE contacts SET interaction_log = ?, updated_at = ?${touchContact ? ', last_contact_at = ?' : ''} WHERE id = ?`)
                .run(...(touchContact ? [JSON.stringify(log), now, now, id] : [JSON.stringify(log), now, id]));
        },
    });
    return getContact(id);
}

async function appendMemberMemory(id, input) {
    if (!memberMemory) throw new Error('Member memory database unavailable');
    return memberMemory.append(id, input);
}

async function getMemberMemory(id, options) {
    if (!memberMemory) throw new Error('Member memory database unavailable');
    return memberMemory.snapshot(id, options);
}

async function submitMemberProfileProposals(id, input) {
    if (!memberProfileProposals) throw new Error('Member profile proposals database unavailable');
    return memberProfileProposals.submit(id, input);
}

async function listMemberProfileProposals(id, options) {
    if (!memberProfileProposals) throw new Error('Member profile proposals database unavailable');
    return memberProfileProposals.list(id, options);
}

async function reviewMemberProfileProposal(id, proposalId, input) {
    if (!memberProfileProposals) throw new Error('Member profile proposals database unavailable');
    return memberProfileProposals.review(id, proposalId, input);
}

/** Read-only evidence lookup: explicit scope and question type over one canonical member. */
async function getMemberEvidence(id, options) {
    if (!memberEvidence) throw new Error('Member evidence database unavailable');
    return memberEvidence.lookup(id, options);
}

/** Read-only commitment queue: one member, one project, or the explicit operator aggregate. */
async function listMemberCommitments(options) {
    if (!memberCommitments) throw new Error('Member commitment queue unavailable');
    return memberCommitments.list(options);
}

async function updateContact(id, updates) {
    if (!db) return null;
    const allowed = ['name', 'email', 'phone', 'relationship', 'birthday', 'notes', 'preferences', 'expertise', 'interests', 'claims', 'status', 'kind', 'seat_id', 'last_contact_at'];
    const sets = [];
    const values = [];
    for (const key of allowed) {
        if (!(key in updates)) continue;
        sets.push(`${key} = ?`);
        const v = updates[key];
        values.push(JSON_COLS.has(key) ? JSON.stringify(v ?? (key === 'preferences' ? {} : [])) : (v ?? null));
    }
    if (sets.length === 0) return getContact(id);
    sets.push(`updated_at = ?`);
    values.push(new Date().toISOString());
    try {
        const changed = db.transaction(() => {
            const before = deserRow(db.prepare('SELECT * FROM contacts WHERE id = ?').get(id));
            if (!before) return false;
            const result = db.prepare(`UPDATE contacts SET ${sets.join(', ')} WHERE id = ?`).run(...values, id);
            if (result.changes > 0) {
                captureMemberDirectoryChange(memberMemory, before,
                    deserRow(db.prepare('SELECT * FROM contacts WHERE id = ?').get(id)));
            }
            return result.changes > 0;
        }).immediate();
        return changed ? getContact(id) : null;
    } catch (err) {
        console.error('[Database] Error updating contact:', err.message);
        return null;
    }
}

async function deleteContact(id) {
    if (!db) return false;
    try {
        return db.transaction(() => {
            db.prepare('DELETE FROM project_contacts WHERE contact_id = ?').run(id);
            return db.prepare('DELETE FROM contacts WHERE id = ?').run(id).changes > 0;
        })();
    } catch (err) {
        console.error('[Database] Error deleting contact:', err.message);
        return false;
    }
}

/**
 * Contacts attached to a project, joined with their per-project role and the
 * Primary Decision Maker flag. PDMs sort first, then by link age.
 */
async function listProjectContacts(projectId) {
    if (!db) return [];
    try {
        return deserRows(db.prepare(
            `SELECT c.*, pc.role, pc.notes AS link_notes, pc.decision_maker, pc.added_at
             FROM project_contacts pc JOIN contacts c ON c.id = pc.contact_id
             WHERE pc.project_id = ?
             ORDER BY coalesce(pc.decision_maker, 0) DESC, pc.added_at ASC`
        ).all(projectId));
    } catch (err) {
        console.error('[Database] Error listing project contacts:', err.message);
        return [];
    }
}

/** The project's Primary Decision Makers (active members only). */
async function listProjectDecisionMakers(projectId) {
    const linked = await listProjectContacts(projectId);
    return linked.filter((c) => c.decision_maker === true && (c.status ?? 'active') !== 'dormant');
}

async function linkContactToProject(projectId, contactId, { role, notes, decision_maker } = {}) {
    if (!db) return false;
    try {
        // Re-linking is an upsert that never downgrades operator data: an
        // existing role/notes wins over the incoming default (role edits go
        // through updateProjectContactLink instead), and a PDM flag is only
        // ever raised here, never cleared by a re-observe.
        db.prepare(
            `INSERT INTO project_contacts (project_id, contact_id, role, notes, decision_maker, added_at)
             VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT(project_id, contact_id) DO UPDATE SET
               role = coalesce(project_contacts.role, excluded.role),
               notes = coalesce(project_contacts.notes, excluded.notes),
               decision_maker = CASE WHEN excluded.decision_maker = 1 THEN 1
                                     ELSE coalesce(project_contacts.decision_maker, 0) END`
        ).run(projectId, contactId, role || null, notes || null, decision_maker ? 1 : 0, new Date().toISOString());
        return true;
    } catch (err) {
        console.error('[Database] Error linking contact:', err.message);
        return false;
    }
}

/**
 * Update a project link. Partial: only the keys present in `updates` change
 * (so flipping the PDM flag from the project page never wipes role/notes).
 */
async function updateProjectContactLink(projectId, contactId, updates = {}) {
    if (!db) return false;
    const sets = [];
    const values = [];
    if (Object.prototype.hasOwnProperty.call(updates, 'role')) { sets.push('role = ?'); values.push(updates.role ?? null); }
    if (Object.prototype.hasOwnProperty.call(updates, 'notes')) { sets.push('notes = ?'); values.push(updates.notes ?? null); }
    if (Object.prototype.hasOwnProperty.call(updates, 'decision_maker') && updates.decision_maker !== undefined) {
        sets.push('decision_maker = ?');
        values.push(updates.decision_maker ? 1 : 0);
    }
    if (sets.length === 0) {
        return !!db.prepare('SELECT 1 FROM project_contacts WHERE project_id = ? AND contact_id = ?').get(projectId, contactId);
    }
    try {
        const result = db.prepare(
            `UPDATE project_contacts SET ${sets.join(', ')} WHERE project_id = ? AND contact_id = ?`
        ).run(...values, projectId, contactId);
        return result.changes > 0;
    } catch (err) {
        console.error('[Database] Error updating contact link:', err.message);
        return false;
    }
}

async function unlinkContactFromProject(projectId, contactId) {
    if (!db) return false;
    try {
        return db.prepare('DELETE FROM project_contacts WHERE project_id = ? AND contact_id = ?')
            .run(projectId, contactId).changes > 0;
    } catch (err) {
        console.error('[Database] Error unlinking contact:', err.message);
        return false;
    }
}

/**
 * Observe a communication with a (possibly new) human — used by Praxis's
 * feedback pipeline. Upserts by email (never clobbers operator-entered
 * fields), stamps last_contact_at, and optionally links to a project by
 * NAME (case-insensitive) with a default role.
 */
async function observeContact({ email, name, projectName, role, source } = {}) {
    if (!db || !email) return null;
    try {
        let contact = await findContactByEmail(email);
        if (!contact) {
            contact = await createContact({
                name: name || String(email).split('@')[0],
                email,
                source: source || 'feedback'
            });
            if (!contact) return null;
        }
        db.prepare('UPDATE contacts SET last_contact_at = ?, updated_at = ? WHERE id = ?')
            .run(new Date().toISOString(), new Date().toISOString(), contact.id);
        if (projectName) {
            const project = db.prepare('SELECT id FROM projects WHERE lower(name) = lower(?)').get(String(projectName).trim());
            if (project) await linkContactToProject(project.id, contact.id, { role: role || 'Tester' });
        }
        return getContact(contact.id);
    } catch (err) {
        console.error('[Database] Error observing contact:', err.message);
        return null;
    }
}

// ============================================================================
// CHAT CONVERSATIONS & MESSAGES (persistent Praxis / terminal chat history)
// ============================================================================

// No artificial message cap — we'll compress data as needed

/**
 * Get all conversations for a mode, newest first.
 */
async function getChatConversations(mode = 'praxis') {
    if (!db) return [];
    try {
        const rows = db.prepare(
            `SELECT c.*, 
                    (SELECT COUNT(*) FROM chat_messages WHERE conversation_id = c.id) as message_count,
                    (SELECT content FROM chat_messages WHERE conversation_id = c.id AND role = 'user' ORDER BY created_at ASC LIMIT 1) as first_message
             FROM chat_conversations c
             WHERE c.mode = ?
             ORDER BY c.updated_at DESC`
        ).all(mode);
        return rows.map(row => {
            row.is_active = row.is_active === 1 || row.is_active === true;
            return row;
        });
    } catch (err) {
        console.error('[Database] Error fetching conversations:', err.message);
        return [];
    }
}

/**
 * Get or create the active conversation for a mode.
 * If none exists, creates one automatically.
 */
async function getActiveConversation(mode = 'praxis') {
    if (!db) return null;
    try {
        let row = db.prepare(
            'SELECT * FROM chat_conversations WHERE mode = ? AND is_active = 1 ORDER BY updated_at DESC LIMIT 1'
        ).get(mode);
        if (!row) {
            // Auto-create first conversation
            row = await createConversation(mode);
        }
        if (row) row.is_active = row.is_active === 1 || row.is_active === true;
        return row;
    } catch (err) {
        console.error('[Database] Error getting active conversation:', err.message);
        return null;
    }
}

/**
 * Create a new conversation and mark it as active.
 * Deactivates any previously active conversation for the same mode.
 */
async function createConversation(mode = 'praxis', title = 'New Conversation') {
    if (!db) return null;
    try {
        // Deactivate all other conversations for this mode
        db.prepare('UPDATE chat_conversations SET is_active = 0 WHERE mode = ?').run(mode);

        const id = uuid();
        const timestamp = now();
        db.prepare(
            `INSERT INTO chat_conversations (id, title, mode, is_active, created_at, updated_at)
             VALUES (?, ?, ?, 1, ?, ?)`
        ).run(id, title, mode, timestamp, timestamp);

        return db.prepare('SELECT * FROM chat_conversations WHERE id = ?').get(id);
    } catch (err) {
        console.error('[Database] Error creating conversation:', err.message);
        return null;
    }
}

/**
 * Switch active conversation — deactivate all, activate the target.
 */
async function switchConversation(conversationId) {
    if (!db) return null;
    try {
        const conv = db.prepare('SELECT * FROM chat_conversations WHERE id = ?').get(conversationId);
        if (!conv) return null;

        // Deactivate all for this mode, activate the target
        db.prepare('UPDATE chat_conversations SET is_active = 0 WHERE mode = ?').run(conv.mode);
        db.prepare('UPDATE chat_conversations SET is_active = 1, updated_at = ? WHERE id = ?').run(now(), conversationId);

        return db.prepare('SELECT * FROM chat_conversations WHERE id = ?').get(conversationId);
    } catch (err) {
        console.error('[Database] Error switching conversation:', err.message);
        return null;
    }
}

/**
 * Update conversation title.
 */
async function updateConversationTitle(conversationId, title) {
    if (!db) return null;
    try {
        db.prepare('UPDATE chat_conversations SET title = ?, updated_at = ? WHERE id = ?').run(title, now(), conversationId);
        return db.prepare('SELECT * FROM chat_conversations WHERE id = ?').get(conversationId);
    } catch (err) {
        console.error('[Database] Error updating conversation title:', err.message);
        return null;
    }
}

/**
 * Delete a conversation and all its messages (CASCADE).
 */
async function deleteConversation(conversationId) {
    if (!db) return false;
    try {
        db.prepare('DELETE FROM chat_conversations WHERE id = ?').run(conversationId);
        return true;
    } catch (err) {
        console.error('[Database] Error deleting conversation:', err.message);
        return false;
    }
}

/**
 * Get messages for a specific conversation.
 * Supports pagination: options.limit and options.before (timestamp)
 * Returns messages in chronological (ASC) order, but fetches newest first.
 */
async function getChatMessages(conversationId, options = {}) {
    if (!db) return [];
    
    // Handle legacy call signature: getChatMessages(id, limit)
    let limit = 200;
    let before = null;
    
    if (typeof options === 'number') {
        limit = options;
    } else {
        limit = options.limit || 200;
        before = options.before || null;
    }

    try {
        const exactCursor = before && Number.isSafeInteger(options.beforeRowid);
        let sql = `SELECT ${exactCursor ? 'rowid, ' : ''}* FROM chat_messages WHERE conversation_id = ?`;
        const params = [conversationId];
        
        if (exactCursor) {
            sql += ' AND (created_at < ? OR (created_at = ? AND rowid < ?))';
            params.push(before, before, options.beforeRowid);
        } else if (before) {
            sql += ' AND created_at < ?';
            params.push(before);
        }
        
        if (options.conversationalOnly) sql += " AND role IN ('user', 'assistant')";
        if (options.conversationalOnly) sql += ' AND chat_activity_only(role, metadata) = 0';
        else if (options.chatVisibleOnly) sql += ' AND chat_visible(role, metadata) = 1';
        sql += ' ORDER BY created_at DESC, rowid DESC LIMIT ?';
        params.push(limit);
        
        const rows = db.prepare(sql).all(...params);
        
        // Reverse to return in chronological order (ASC)
        return rows.reverse().map(row => ({ ...row, metadata: deser(row.metadata) }));
    } catch (err) {
        console.error('[Database] Error fetching chat messages:', err.message);
        return [];
    }
}

/** Count the same policy-filtered transcript without materializing its content. */
async function countChatMessages(conversationId, options = {}) {
    if (!db) return 0;
    let sql = 'SELECT COUNT(*) AS count FROM chat_messages WHERE conversation_id = ?';
    if (options.conversationalOnly) sql += " AND role IN ('user', 'assistant')";
    if (options.conversationalOnly) sql += ' AND chat_activity_only(role, metadata) = 0';
    else if (options.chatVisibleOnly) sql += ' AND chat_visible(role, metadata) = 1';
    return db.prepare(sql).get(conversationId).count;
}

/** Idempotent startup migration; preserves canonical receipts and all original rows. */
function archiveBackgroundChatMessages() {
    if (!db) return 0;
    return db.transaction(() => {
        let inserted = 0;
        for (const row of db.prepare("SELECT m.* FROM chat_messages m LEFT JOIN ag_event_receipts r ON r.idempotency_key = 'chat-message:' || m.id WHERE r.idempotency_key IS NULL ORDER BY m.created_at, m.rowid").all()) {
            if (!isActivityOnlyChatMessage(row)) continue;
            const result = recordActivityEvent(db, chatMessageActivityEvent(row));
            if (!result) throw new Error(`Could not archive chat message ${row.id}`);
            if (!result.duplicate) inserted++;
        }
        return inserted;
    })();
}

// An archived trigger row is the durable voice queue entry. No browser cursor,
// time window, or separate enqueue operation can lose an acknowledged report.
const outcomeSpeechRow = `mode = 'praxis' AND id GLOB 'follow-up:*:trigger'
    AND id = 'follow-up:' || json_extract(metadata, '$.followUpId') || ':trigger'
    AND json_extract(metadata, '$.source') = 'praxis:chat-follow-ups'
    AND json_type(metadata, '$.outcomeSpeech') = 'text'`;
function pendingOutcomeSpeech() {
    return db.prepare(`SELECT id, json_extract(metadata, '$.outcomeSpeech') AS speech, created_at AS deliveredAt FROM chat_messages
        WHERE ${outcomeSpeechRow} AND NOT EXISTS (
            SELECT 1 FROM chat_outcome_speech_claims WHERE message_id = chat_messages.id AND released = 0
        ) ORDER BY rowid`).all();
}
function claimOutcomeSpeech(id, token) {
    return db.prepare(`INSERT INTO chat_outcome_speech_claims (message_id, token)
        SELECT id, ? FROM chat_messages WHERE id = ? AND ${outcomeSpeechRow}
        ON CONFLICT DO NOTHING`).run(token, id).changes === 1;
}
function releaseOutcomeSpeech(id, token) {
    // A closing tab's keepalive can reach Nexus before its original claim.
    // Remember this attempt so a delayed request cannot consume unheard audio.
    db.prepare(`INSERT INTO chat_outcome_speech_claims (message_id, token, released)
        SELECT id, ?, 1 FROM chat_messages WHERE id = ? AND ${outcomeSpeechRow}
        ON CONFLICT(message_id, token) DO UPDATE SET released = 1`).run(token, id);
}

/**
 * Fetch a single chat message by its primary key.
 *
 * The chat route's durable dedupe needs to answer "was this exact message
 * already answered?" for an id that may be arbitrarily old. Scanning a window
 * of recent rows cannot answer that — the row drops out of the window once
 * enough messages follow it — but `id` is the PRIMARY KEY, so this lookup is
 * exact however long ago the message was sent and whichever conversation is
 * active now. The implicit `rowid` is selected alongside as an insertion-order
 * tie-break for getNextAssistantMessage below.
 */
async function getChatMessageById(messageId) {
    if (!db || !messageId) return null;
    try {
        const row = db.prepare('SELECT rowid, * FROM chat_messages WHERE id = ?').get(messageId);
        if (!row) return null;
        row.metadata = deser(row.metadata);
        return row;
    } catch (err) {
        console.error('[Database] Error fetching chat message by id:', err.message);
        return null;
    }
}

/**
 * The first assistant message following `afterMessage` in its conversation,
 * or null if that message was never answered.
 *
 * Ordered by created_at with rowid as the tie-break: created_at is only
 * second-granular when SQLite's column DEFAULT supplies it, so a reply can
 * share a timestamp with the user row it answers. Comparing rowid within an
 * equal timestamp keeps insertion order authoritative in that case.
 */
async function getNextAssistantMessage(afterMessage) {
    if (!db || !afterMessage?.conversation_id) return null;
    try {
        const row = db.prepare(
            `SELECT rowid, * FROM chat_messages
              WHERE conversation_id = ? AND role = 'assistant'
                AND (created_at > ? OR (created_at = ? AND rowid > ?))
              ORDER BY created_at ASC, rowid ASC
              LIMIT 1`
        ).get(
            afterMessage.conversation_id,
            afterMessage.created_at,
            afterMessage.created_at,
            afterMessage.rowid ?? 0
        );
        if (!row) return null;
        row.metadata = deser(row.metadata);
        return row;
    } catch (err) {
        console.error('[Database] Error fetching next assistant message:', err.message);
        return null;
    }
}

/**
 * Save a message to a conversation.
 * Auto-generates title from first user message.
 */
async function saveChatMessage(msg) {
    if (!db) return null;
    try {
        if (!msg.id) msg.id = uuid();
        if (!msg.created_at) msg.created_at = now();
        const conversationId = msg.conversation_id;
        if (!conversationId) {
            console.error('[Database] saveChatMessage: conversation_id is required');
            return null;
        }

        const row = {
            id: msg.id,
            conversation_id: conversationId,
            role: msg.role,
            content: msg.content,
            mode: msg.mode || 'praxis',
            metadata: ser(msg.metadata || {}),
            created_at: msg.created_at
        };

        const { sql, values } = buildInsert('chat_messages', row);
        db.transaction(() => {
            db.prepare(sql).run(...values);
            if (isActivityOnlyChatMessage(row) && !recordActivityEvent(db, chatMessageActivityEvent(row))) {
                throw new Error('Could not persist chat Activity receipt');
            }
        })();

        // Auto-title: if this is the first user message, derive title from it
        if (msg.role === 'user') {
            const conv = db.prepare('SELECT title FROM chat_conversations WHERE id = ?').get(conversationId);
            if (conv && conv.title === 'New Conversation') {
                const autoTitle = msg.content.substring(0, 60) + (msg.content.length > 60 ? '...' : '');
                db.prepare('UPDATE chat_conversations SET title = ?, updated_at = ? WHERE id = ?')
                    .run(autoTitle, now(), conversationId);
            }
        }

        // Touch conversation updated_at
        db.prepare('UPDATE chat_conversations SET updated_at = ? WHERE id = ?').run(now(), conversationId);



        return row;
    } catch (err) {
        console.error('[Database] Error saving chat message:', err.message);
        return null;
    }
}

/**
 * Clear all messages in a conversation (but keep the conversation record).
 */
async function clearChatMessages(conversationId) {
    if (!db) return false;
    try {
        db.prepare('DELETE FROM chat_messages WHERE conversation_id = ?').run(conversationId);
        return true;
    } catch (err) {
        console.error('[Database] Error clearing chat messages:', err.message);
        return false;
    }
}

// ============================================================================
// ACTIVITY EVENT STREAM (ag_events)
// ============================================================================
// The durable operational-event log behind the dashboard's Recent Activity
// feed. Praxis relays every operational event here; the chat only keeps the
// ones that need Robert (see Praxis src/ops-events-routing.ts). The relay had
// been writing into a 404 since the /api/ag route was dropped in June 2026 —
// events stopped landing on 2026-06-28 and nothing noticed, because the
// publisher is fire-and-forget. Keep this table's writer alive.

/** Newest events first. `since` (ISO or SQLite datetime) filters to newer rows. */
async function getAgEvents({ limit = 50, since = null, severity = null } = {}) {
    if (!db) throw new Error('Activity database unavailable');
    return readActivityEvents(db, { limit, since, severity });
}

async function recordAgEvent(event = {}) {
    if (!db) return null;
    try {
        return recordActivityEvent(db, event);
    } catch (err) {
        console.error('[Database] Error recording ag_event:', err.message);
        throw err;
    }
}

// ============================================================================
// CALENDAR SYSTEM
// ============================================================================

async function getCalendarEvents(startTime, endTime, filters = {}) {
    if (!db) return [];
    try {
        const where = [];
        const params = [];
        if (startTime && endTime) {
            // A managed task can remain on the calendar for several days.
            // Planned and manual events retain their original start-day window.
            where.push(`((start_time >= ? AND start_time <= ?) OR
                (task_start_source IS NOT NULL AND task_id IS NOT NULL AND julianday(start_time) <= julianday(?)
                AND julianday(CASE WHEN status IN ('completed', 'failed', 'skipped') THEN COALESCE(end_time, start_time)
                                   ELSE 'now' END) >= julianday(?)))`);
            params.push(startTime, endTime, endTime, startTime);
        }
        if (filters.projectId) { where.push('project_id = ?'); params.push(filters.projectId); }
        if (filters.eventType) { where.push('event_type = ?'); params.push(filters.eventType); }
        if (filters.seriesId) { where.push('series_id = ?'); params.push(filters.seriesId); }
        if (filters.taskId) { where.push('task_id = ?'); params.push(filters.taskId); }
        const sql = `SELECT * FROM calendar_events${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY start_time ASC`;
        return deserRows(db.prepare(sql).all(...params));
    } catch (err) {
        console.error('[Database] Error fetching calendar events:', err.message);
        return [];
    }
}

/**
 * The i-th occurrence of a series (UTC-stable). Monthly series anchor on the
 * START's day-of-month (Jan 31 → Feb 28 → Mar 31), never drifting to the
 * shortest month seen so far.
 */
function seriesOccurrence(start, recurrence, index) {
    const at = new Date(start.getTime());
    if (recurrence === 'weekly') at.setUTCDate(at.getUTCDate() + 7 * index);
    else if (recurrence === 'biweekly') at.setUTCDate(at.getUTCDate() + 14 * index);
    else if (recurrence === 'monthly') {
        const anchorDay = start.getUTCDate();
        at.setUTCDate(1);
        at.setUTCMonth(at.getUTCMonth() + index);
        const lastDay = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 0)).getUTCDate();
        at.setUTCDate(Math.min(anchorDay, lastDay));
    }
    return at;
}

/**
 * Materialize a stakeholder review-meeting series (or a one-off meeting when
 * `recurrence` is null) as ordinary calendar_events rows sharing a series_id.
 * Praxis's calendar poller never dispatches `stakeholder_meeting` events; it
 * reads them to time status reports around the meeting.
 */
async function createCalendarSeries({
    title, description, start_time, end_time, duration_minutes, recurrence,
    count, project_id, attendees, event_type, created_by,
} = {}) {
    if (!db) return null;
    const start = new Date(start_time);
    if (!title || Number.isNaN(start.getTime())) return null;
    const durationMs = end_time && !Number.isNaN(new Date(end_time).getTime())
        ? Math.max(5 * 60_000, new Date(end_time).getTime() - start.getTime())
        : Math.max(5, Number(duration_minutes) || 60) * 60_000;
    const rec = ['weekly', 'biweekly', 'monthly'].includes(recurrence) ? recurrence : null;
    const occurrences = rec ? Math.min(52, Math.max(1, Number(count) || 12)) : 1;
    const seriesId = uuid();
    const events = [];
    try {
        const insertAll = db.transaction(() => {
            for (let i = 0; i < occurrences; i++) {
                const cursor = seriesOccurrence(start, rec, i);
                const row = {
                    id: uuid(),
                    title,
                    description: description || null,
                    start_time: cursor.toISOString(),
                    end_time: new Date(cursor.getTime() + durationMs).toISOString(),
                    status: 'scheduled',
                    event_type: event_type || 'stakeholder_meeting',
                    project_id: project_id || null,
                    task_id: null,
                    model_assignment: null,
                    result: created_by ? JSON.stringify({ created_by }) : null,
                    series_id: seriesId,
                    recurrence: rec,
                    attendees: JSON.stringify(Array.isArray(attendees) ? attendees.filter((a) => typeof a === 'string') : []),
                    created_at: now(),
                    updated_at: now(),
                };
                const { sql, values } = buildInsert('calendar_events', row);
                db.prepare(sql).run(...values);
                events.push(deserRow(db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(row.id)));
            }
        });
        insertAll();
        return { series_id: seriesId, events };
    } catch (err) {
        console.error('[Database] Error creating calendar series:', err.message);
        return null;
    }
}

/** Delete the occurrences of a series starting at/after `fromIso` (default: now). */
async function deleteCalendarSeries(seriesId, fromIso) {
    if (!db) return 0;
    try {
        const from = fromIso && !Number.isNaN(new Date(fromIso).getTime()) ? new Date(fromIso).toISOString() : now();
        const result = db.prepare('DELETE FROM calendar_events WHERE series_id = ? AND start_time >= ?').run(seriesId, from);
        return result.changes;
    } catch (err) {
        console.error('[Database] Error deleting calendar series:', err.message);
        return 0;
    }
}

async function createCalendarEvent(event) {
    if (!db) return null;
    try {
        if (!event.id) event.id = uuid();
        if (!event.created_at) event.created_at = now();
        event.updated_at = now();
        const { sql, values } = buildInsert('calendar_events', event);
        db.prepare(sql).run(...values);
        return deserRow(db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(event.id));
    } catch (err) {
        console.error('[Database] Error creating calendar event:', err.message);
        return null;
    }
}

async function updateCalendarEvent(eventId, updates) {
    if (!db) return null;
    try {
        const { expected, ...fields } = updates;
        if (expected !== undefined && (!expected || Array.isArray(expected)
            || Object.keys(expected).sort().join(',') !== 'start_time,status,task_id'
            || typeof expected.status !== 'string' || typeof expected.start_time !== 'string'
            || !(expected.task_id === null || typeof expected.task_id === 'string'))) {
            throw Object.assign(new Error('expected must contain status, start_time and task_id'), { code: 'CALENDAR_INVALID_EXPECTATION' });
        }
        const { sql, values } = buildUpdate('calendar_events', fields, 'id', eventId);
        // Atomic admission prevents a delayed start receipt from overwriting
        // completion or a reschedule that landed after the poller's read.
        const guard = expected === undefined ? '' : ' AND status IS ? AND start_time IS ? AND task_id IS ?';
        const result = db.prepare(sql + guard).run(...values, ...(expected === undefined ? [] : [expected.status, expected.start_time, expected.task_id]));
        if (expected !== undefined && result.changes === 0) {
            const current = deserRow(db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(eventId)) || null;
            throw Object.assign(new Error('Calendar event changed since it was read'), { code: 'CALENDAR_STATE_CHANGED', current });
        }
        return deserRow(db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(eventId));
    } catch (err) {
        if (err.code === 'CALENDAR_STATE_CHANGED' || err.code === 'CALENDAR_INVALID_EXPECTATION') throw err;
        console.error('[Database] Error updating calendar event:', err.message);
        return null;
    }
}

async function deleteCalendarEvent(eventId) {
    if (!db) return false;
    try {
        db.prepare('DELETE FROM calendar_events WHERE id = ?').run(eventId);
        return true;
    } catch (err) {
        console.error('[Database] Error deleting calendar event:', err.message);
        return false;
    }
}

// ============================================================================
// EXPORTS
// ============================================================================

function requireStakeholderPolicy() {
    if (!db || !stakeholderPolicy) {
        throw Object.assign(new Error('Stakeholder policy database unavailable'), { status: 503 });
    }
    return stakeholderPolicy;
}

// Board writes validate ownership inside the same SQLite transaction as the
// mutation. Keep async facade signatures for existing callers; the underlying
// implementations below are synchronous and never yield inside that transaction.
if (db) writeLeases = require('./write-leases').createWriteLeases(db);
function leasedBoardWrite(mutate) {
    return (...args) => {
        // Preserve each facade method's existing null/false/[] fallback when
        // SQLite failed to open. An open DB without leases still fails closed.
        if (!db) return mutate(...args);
        if (!writeLeases) throw Object.assign(new Error('Write lease database unavailable'), { status: 503, code: 'write_leases_unavailable' });
        return writeLeases.runSync({ scope: 'board' }, () => mutate(...args));
    };
}

module.exports = {
    writeLeases,
    isDatabaseEnabled,
    testConnection,
    // Calendar
    getCalendarEvents,
    upsertTaskCalendarEvent: event => upsertTaskCalendarEvent(db, event),
    createCalendarEvent,
    updateCalendarEvent,
    deleteCalendarEvent,
    createCalendarSeries,
    deleteCalendarSeries,
    // Projects
    getProjects,
    getProject,
    getProjectByPath,
    getProjectScopeDecisions: (id, operationId) => projectScopeDecisions.history(id, operationId),
    applyProjectScopeDecision: leasedBoardWrite((id, input, origin) => projectScopeDecisions.apply(id, input, origin)),
    getProjectIntake: id => projectIntake.get(id),
    assertProjectWorkspaceUnclaimed: (location, currentId) => projectIntake.assertWorkspaceUnclaimed(location, currentId),
    createProjectIntake: leasedBoardWrite(input => projectIntake.create(input)),
    operateProjectIntake: leasedBoardWrite((id, input) => projectIntake.operate(id, input)),
    setProjectIntakeTarget: leasedBoardWrite((id, input) => projectIntake.setTarget(id, input)),
    upsertProject: async (...args) => leasedBoardWrite(upsertProject)(...args),
    updateProject: async (...args) => leasedBoardWrite(updateProject)(...args),
    updateProjectNeed: leasedBoardWrite(updateProjectNeed),
    transitionProjectCheckpoint: leasedBoardWrite(transitionProjectCheckpoint),
    setProjectCheckpointTarget: leasedBoardWrite(setProjectCheckpointTarget),
    reopenProjectCheckpoint: leasedBoardWrite(reopenProjectCheckpoint),
    deleteProject: async (...args) => leasedBoardWrite(deleteProject)(...args),
    archiveProject: async (...args) => leasedBoardWrite(archiveProject)(...args),
    unarchiveProject: async (...args) => leasedBoardWrite(unarchiveProject)(...args),
    // Tasks
    getTasks,
    getTask,
    getWorkAdmission: async (...args) => leasedBoardWrite((id) => {
        workAdmission.current(id);
        return deserRow(db.prepare('SELECT * FROM tasks WHERE id = ?').get(id));
    })(...args),
    resolveWorkAdmission: async (...args) => leasedBoardWrite((id, input, authority) => {
        workAdmission.resolve(id, input, authority);
        return deserRow(db.prepare('SELECT * FROM tasks WHERE id = ?').get(id));
    })(...args),
    recordWorkAdmissionConcerns: async (...args) => leasedBoardWrite((id, input, authority) => {
        workAdmission.concerns(id, input, authority);
        return deserRow(db.prepare('SELECT * FROM tasks WHERE id = ?').get(id));
    })(...args),
    resolveWorkAdmissionContract: async (...args) => leasedBoardWrite((id, input, origin) => {
        workAdmission.resolveContract(id, input, origin);
        return deserRow(db.prepare('SELECT * FROM tasks WHERE id = ?').get(id));
    })(...args),
    createTask: async (...args) => leasedBoardWrite(createTask)(...args),
    updateTask: async (...args) => leasedBoardWrite(updateTask)(...args),
    applyTaskDelta: async (...args) => leasedBoardWrite(applyTaskDelta)(...args),
    deleteTask: async (...args) => leasedBoardWrite(deleteTask)(...args),
    // Context
    getProjectContexts,
    updateProjectContext: async (projectId, type, content, status) => {
        if (!db) return null;
        if (!writeLeases) throw Object.assign(new Error('Write lease database unavailable'), { status: 503, code: 'write_leases_unavailable' });
        return writeLeases.run({ scope: 'board' }, () => {
            const project = readProject(projectId);
            const mutate = () => leasedBoardWrite(updateProjectContext)(projectId, type, content, status, project);
            return project?.path ? writeLeases.runSync({ scope: 'workspace', path: project.path }, mutate) : mutate();
        });
    },
    getContextStats,
    getTaskStatuses(ids) {
        return db.prepare('SELECT id, status FROM tasks WHERE id IN (SELECT value FROM json_each(?))')
            .all(JSON.stringify(ids));
    },
    // Tracks
    getTracks,
    createTrack,
    createTrackSteps,
    updateTrack,
    // Workflows (React Flow visual editor)
    getWorkflows,
    saveWorkflow,
    // Dashboard Initiatives
    getDashboardInitiatives,
    getDashboardInitiative,
    createDashboardInitiative,
    updateDashboardInitiative,
    deleteDashboardInitiative,
    getInitiativeProgress,
    updateInitiativeProjectStatus,
    // Project Workflows
    getProjectWorkflows,
    getProjectWorkflow,
    createProjectWorkflow,
    updateProjectWorkflow,
    deleteProjectWorkflow,
    // Models
    getModels,
    getModel,
    upsertModel,
    deleteModel,
    getDefaultModelForTask,
    upsertModelAlias,
    getModelAliases,
    upsertModelRole,
    getModelRoles,
    getModelRole,
    deleteModelRole,
    upsertProjectModelAlias,
    getProjectModelAliases,
    setModelControlSetting,
    getModelControlSetting,
    recordLocalModelSwitch,
    updateLocalModelSwitch,
    getLocalModelSwitches,
    setProjectModelControlSetting,
    getProjectModelControlSetting,
    createModelExecutionSnapshot,
    getModelExecutionSnapshots,
    // Usage
    recordUsage,
    getUsageStats,
    getDashboardStats,
    // NEW: Wrapper functions for audit-log, quotas, scopes, timeline, comments
    insertAuditLog,
    getAuditLogs,
    getAuditLogEntry,
    getQuota,
    upsertQuota,
    updateQuota,
    getMcpScopes,
    upsertMcpScope,
    deleteMcpScope,
    getExecutionSteps,
    insertExecutionStep,
    getInlineComments,
    insertInlineComment,
    updateInlineComment,
    // Dual-Payload Task Operations (Phase 1: Executive Planning)
    batchCreateTasks: async (...args) => leasedBoardWrite(batchCreateTasks)(...args),
    getBoardState,
    getBoardStateResponse,
    getBoardSummary: options => require('./board-summary').getBoardSummary(db, options),
    // Markdown document reviews (db/document-reviews.js); undefined when the DB failed to open
    documentReviews,
    agentReviews,
    // Client project access entitlements and version-review ledger (db/client-access.js); undefined when the DB failed to open
    clientAccess,
    reorderTasks: async (...args) => leasedBoardWrite(reorderTasks)(...args),
    // Notes (Agent Scratchpad)
    getNotes,
    createNote,
    updateNote,
    deleteNote,
    markNoteIngested,
    getUningestedNotes,
    // Contacts (shared stakeholder directory + project links)
    listContacts,
    getContact,
    findContactByEmail,
    findContactBySeat,
    createContact,
    updateContact,
    appendContactLog,
    appendMemberMemory,
    getMemberMemory,
    submitMemberProfileProposals,
    listMemberProfileProposals,
    reviewMemberProfileProposal,
    getMemberEvidence,
    listMemberCommitments,
    deleteContact,
    listProjectContacts,
    listProjectDecisionMakers,
    linkContactToProject,
    updateProjectContactLink,
    unlinkContactFromProject,
    observeContact,
    // Stakeholder governance
    listStakeholderRequests,
    getStakeholderPolicy: () => requireStakeholderPolicy().policy(),
    getStakeholderProposal: id => requireStakeholderPolicy().read(id),
    listStakeholderProposals: id => requireStakeholderPolicy().list(id),
    proposeStakeholderAction: leasedBoardWrite((id, input) => requireStakeholderPolicy().propose(id, input)),
    decideStakeholderProposal: leasedBoardWrite((id, input, authority) => requireStakeholderPolicy().decide(id, input, authority)),
    recordStakeholderReceipt: leasedBoardWrite((id, input) => requireStakeholderPolicy().receipt(id, input)),
    // Chat Conversations & Messages (persistent Praxis chat history)
    getChatConversations,
    getActiveConversation,
    createConversation,
    switchConversation,
    updateConversationTitle,
    deleteConversation,
    getChatMessages,
    getChatMessageById,
    pendingOutcomeSpeech, claimOutcomeSpeech, releaseOutcomeSpeech,
    getNextAssistantMessage,
    saveChatMessage,
    clearChatMessages,
    // Activity Event Stream (ag_events)
    getAgEvents,
    recordAgEvent,
    archiveBackgroundChatMessages,
    countChatMessages,
    // Push Notification Tokens
    registerPushToken,
    unregisterPushToken,
    getActivePushTokens,
    getAllPushTokens,
    markPushTokenSuccess,
    markPushTokenError
};

// ---------------------------------------------------------------------------
// Push Notification Tokens
// ---------------------------------------------------------------------------

async function registerPushToken({ token, deviceId, platform, label }) {
    if (!db) return null;
    try {
        // Upsert: if token exists, update metadata; otherwise insert
        const existing = db.prepare('SELECT id FROM push_tokens WHERE token = ?').get(token);
        if (existing) {
            db.prepare(`
                UPDATE push_tokens 
                SET device_id = COALESCE(?, device_id),
                    platform = COALESCE(?, platform),
                    label = COALESCE(?, label),
                    enabled = 1,
                    error_count = 0,
                    last_error = NULL,
                    updated_at = datetime('now')
                WHERE token = ?
            `).run(deviceId || null, platform || null, label || null, token);
            return { id: existing.id, token, updated: true };
        } else {
            const result = db.prepare(`
                INSERT INTO push_tokens (token, device_id, platform, label)
                VALUES (?, ?, ?, ?)
            `).run(token, deviceId || null, platform || 'android', label || null);
            return { id: result.lastInsertRowid, token, created: true };
        }
    } catch (err) {
        console.error('[Database] registerPushToken error:', err.message);
        return null;
    }
}

async function unregisterPushToken(token) {
    if (!db) return false;
    try {
        db.prepare('DELETE FROM push_tokens WHERE token = ?').run(token);
        return true;
    } catch (err) {
        console.error('[Database] unregisterPushToken error:', err.message);
        return false;
    }
}

async function getActivePushTokens() {
    if (!db) return [];
    try {
        return db.prepare('SELECT * FROM push_tokens WHERE enabled = 1').all();
    } catch (err) {
        console.error('[Database] getActivePushTokens error:', err.message);
        return [];
    }
}

async function markPushTokenSuccess(token) {
    if (!db) return;
    try {
        db.prepare(`
            UPDATE push_tokens 
            SET last_success_at = datetime('now'), error_count = 0, last_error = NULL, updated_at = datetime('now')
            WHERE token = ?
        `).run(token);
    } catch (err) {
        // Non-critical, just log
        console.warn('[Database] markPushTokenSuccess error:', err.message);
    }
}

async function markPushTokenError(token, errorMessage) {
    if (!db) return;
    try {
        const row = db.prepare('SELECT error_count FROM push_tokens WHERE token = ?').get(token);
        const newCount = (row?.error_count || 0) + 1;
        
        // Auto-disable after 10 consecutive failures
        const shouldDisable = newCount >= 10;
        
        db.prepare(`
            UPDATE push_tokens 
            SET last_error = ?, error_count = ?, enabled = ?, updated_at = datetime('now')
            WHERE token = ?
        `).run(errorMessage, newCount, shouldDisable ? 0 : 1, token);
        
        if (shouldDisable) {
            console.warn(`[Database] Push token auto-disabled after ${newCount} failures:`, token.substring(0, 30) + '...');
        }
    } catch (err) {
        console.warn('[Database] markPushTokenError error:', err.message);
    }
}

async function getAllPushTokens() {
    if (!db) return [];
    try {
        return db.prepare('SELECT * FROM push_tokens ORDER BY created_at DESC').all();
    } catch (err) {
        console.error('[Database] getAllPushTokens error:', err.message);
        return [];
    }
}
