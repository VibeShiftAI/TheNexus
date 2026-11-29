/**
 * One-time carry-over of the retired status-report wording rules (Nexus task 920f54e5, 2026-11-29).
 *
 * Robert, 2026-11-29: "please kill that system in the status report generator". A client status
 * report now shows a row only when a recorded marker says so (`metadata.report_audience` on a task,
 * `report_audience` on a checkpoint definition). So that the reports already running neither go
 * empty nor leak on the day this lands, the result the retired rules gave on 2026-11-29 is written
 * once, as a starting value, on every task and checkpoint definition they rendered. Each marker says
 * `set_by: "inherited"` and names the rule that acted, and the report lists every row or line one of
 * them keeps out, so Robert can confirm or change it.
 *
 * The values are frozen data (report-audience-inherited-v1.json), computed once by comparing the
 * retired rules' client copy with the unfiltered copy. Nothing here reads a title or summary, and
 * no wording rule runs after this. A task that already has a marker or Robert's `internal_only`
 * flag, and a checkpoint that already has a marker, are left as they are. `updated_at` is not
 * touched, so no task moves into a report period.
 */
const SNAPSHOT = require('./report-audience-inherited-v1.json');

const INHERITED = 'inherited';

function parseJson(text, fallback) {
    if (text === null || text === undefined || text === '') return fallback;
    try {
        const value = JSON.parse(text);
        return value === null || value === undefined ? fallback : value;
    } catch {
        return undefined;
    }
}

function inheritedMarker(entry, setAt) {
    return {
        audience: entry.audience,
        set_by: INHERITED,
        set_at: setAt,
        ...(entry.internal_lines?.length ? { internal_lines: [...entry.internal_lines] } : {}),
        inherited_rule: entry.inherited_rule,
    };
}

/**
 * Apply the snapshot once, in a single transaction, and return one row per snapshot entry with
 * what happened to it (written, kept, or missing). A rerun returns [] and changes nothing.
 */
function carryOverReportAudience(db, snapshot = SNAPSHOT) {
    return db.transaction(() => {
        db.exec('CREATE TABLE IF NOT EXISTS report_audience_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
        if (db.prepare('SELECT 1 FROM report_audience_migrations WHERE name = ?').get(snapshot.migration)) return [];
        const readTask = db.prepare('SELECT id, project_id, metadata FROM tasks WHERE id = ?');
        const writeTask = db.prepare('UPDATE tasks SET metadata = ? WHERE id = ?');
        const readProject = db.prepare('SELECT id, checkpoints FROM projects WHERE id = ?');
        const writeCheckpoints = db.prepare('UPDATE projects SET checkpoints = ? WHERE id = ?');
        const rows = [];
        for (const [projectId, project] of Object.entries(snapshot.projects)) {
            for (const [taskId, entry] of Object.entries(project.tasks || {})) {
                const row = { project_id: projectId, task_id: taskId, audience: entry.audience };
                const task = readTask.get(taskId);
                if (!task) { rows.push({ ...row, outcome: 'missing' }); continue; }
                const metadata = parseJson(task.metadata, {});
                if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) { rows.push({ ...row, outcome: 'kept: metadata is not a JSON object' }); continue; }
                if (metadata.internal_only === true) { rows.push({ ...row, outcome: 'kept: internal_only flag' }); continue; }
                if (metadata.report_audience !== undefined) { rows.push({ ...row, outcome: 'kept: a marker is already recorded' }); continue; }
                metadata.report_audience = inheritedMarker(entry, snapshot.set_at);
                writeTask.run(JSON.stringify(metadata), taskId);
                rows.push({ ...row, outcome: 'written' });
            }
            const checkpoints = Object.entries(project.checkpoints || {});
            if (!checkpoints.length) continue;
            const stored = readProject.get(projectId);
            const plan = stored ? parseJson(stored.checkpoints, null) : null;
            let changed = false;
            for (const [checkpointId, entry] of checkpoints) {
                const row = { project_id: projectId, checkpoint_id: checkpointId, audience: entry.audience };
                const definition = plan && typeof plan === 'object'
                    ? [...(Array.isArray(plan.items) ? plan.items : []), ...(Array.isArray(plan.archived) ? plan.archived : [])].find(cp => cp && cp.id === checkpointId)
                    : undefined;
                if (!definition) { rows.push({ ...row, outcome: 'missing' }); continue; }
                if (definition.report_audience !== undefined) { rows.push({ ...row, outcome: 'kept: a marker is already recorded' }); continue; }
                // A label like the title: the definition revision and its evidence are unchanged.
                definition.report_audience = inheritedMarker(entry, snapshot.set_at);
                changed = true;
                rows.push({ ...row, outcome: 'written' });
            }
            if (changed) writeCheckpoints.run(JSON.stringify(plan), projectId);
        }
        db.prepare('INSERT INTO report_audience_migrations (name, applied_at) VALUES (?, ?)').run(snapshot.migration, new Date().toISOString());
        const written = rows.filter(r => r.outcome === 'written').length;
        if (written) console.log(`[Database] Migration: carried over ${written} report audience starting value(s) from the retired wording rules (${snapshot.migration})`);
        return rows;
    }).immediate();
}

module.exports = { carryOverReportAudience, INHERITED };
