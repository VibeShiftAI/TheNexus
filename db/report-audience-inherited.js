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
 * retired rules' client copy with the unfiltered copy. A content hash checks whether the source
 * still matches the capture. The carried summary is the exact text from that client copy.
 * Explicit decisions and task timestamps survive the migration.
 */
const { createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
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

const hashFields = fields => createHash('sha256').update(JSON.stringify(fields)).digest('hex');

function applyCapturedMarker(record, marker, matches, repair, source) {
    if (repair) {
        // The old migration may have run before source hashes were available. Someone may since
        // have cleared or confirmed the marker. Only repair the exact decision it wrote.
        if (!isDeepStrictEqual(record.report_audience, marker)) return 'kept: later decision';
        if (!matches) {
            delete record.report_audience;
            return 'cleared: captured source changed';
        }
    } else {
        if (record.report_audience !== undefined) return 'kept: a marker is already recorded';
        if (!matches) return 'kept: captured source changed';
    }
    const excerpt = source?.client_excerpt;
    record.report_audience = excerpt ? { ...marker, audience: 'client', client_excerpt: excerpt,
        inherited_rule: `A prior report used this public excerpt. Source task: ${marker.inherited_rule}.` } : marker;
    const summary = excerpt ? excerpt.summary ?? '' : source?.summary;
    if (typeof summary === 'string' && record.report_summary === undefined) record.report_summary = summary;
    return 'written';
}

/**
 * Apply the snapshot once, in a single transaction, and return one row per snapshot entry with
 * what happened to it. A rerun returns [] and changes nothing.
 */
function carryOverReportAudience(db, snapshot = SNAPSHOT) {
    return db.transaction(() => {
        db.exec('CREATE TABLE IF NOT EXISTS report_audience_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
        const applied = db.prepare('SELECT 1 FROM report_audience_migrations WHERE name = ?');
        const verified = snapshot.source_revision === 2;
        const revision = verified ? `${snapshot.migration}:verified-source` : snapshot.migration;
        if (applied.get(revision)) return [];
        const repair = Boolean(applied.get(snapshot.migration));
        const capturedAt = Date.parse(snapshot.set_at);
        const readTask = db.prepare('SELECT * FROM tasks WHERE id = ?');
        const writeTask = db.prepare('UPDATE tasks SET metadata = ? WHERE id = ?');
        const readProject = db.prepare('SELECT id, checkpoints, updated_at FROM projects WHERE id = ?');
        const writeCheckpoints = db.prepare('UPDATE projects SET checkpoints = ? WHERE id = ?');
        const rows = [];
        for (const [projectId, project] of Object.entries(snapshot.projects)) {
            for (const [taskId, entry] of Object.entries(project.tasks || {})) {
                const source = project.task_sources?.[taskId];
                const row = { project_id: projectId, task_id: taskId, audience: source?.client_excerpt ? 'client' : entry.audience };
                const task = readTask.get(taskId);
                if (!task) { rows.push({ ...row, outcome: 'missing' }); continue; }
                const metadata = parseJson(task.metadata, {});
                if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) { rows.push({ ...row, outcome: 'kept: metadata is not a JSON object' }); continue; }
                if (metadata.internal_only === true) { rows.push({ ...row, outcome: 'kept: internal_only flag' }); continue; }
                const matches = task.project_id === projectId && (verified
                    ? source?.hash === hashFields([task.created_at, task.name, task.description, metadata.next_step])
                        && (entry.audience !== 'client' || typeof source.summary === 'string' || source.client_excerpt)
                    : Date.parse(task.updated_at) <= capturedAt);
                const outcome = applyCapturedMarker(metadata, inheritedMarker(entry, snapshot.set_at), matches, repair, source);
                if (outcome === 'written' || outcome.startsWith('cleared:')) writeTask.run(JSON.stringify(metadata), taskId);
                rows.push({ ...row, outcome });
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
                const matches = verified ? project.checkpoint_sources?.[checkpointId] === hashFields([
                    definition.created_at, definition.definition_revision, definition.title, definition.goal, definition.target,
                ]) : Date.parse(stored.updated_at) <= capturedAt;
                const outcome = applyCapturedMarker(definition, inheritedMarker(entry, snapshot.set_at), matches, repair);
                if (outcome === 'written' || outcome.startsWith('cleared:')) changed = true;
                rows.push({ ...row, outcome });
            }
            if (changed) writeCheckpoints.run(JSON.stringify(plan), projectId);
        }
        const record = db.prepare('INSERT INTO report_audience_migrations (name, applied_at) VALUES (?, ?)');
        const now = new Date().toISOString();
        if (!repair && revision !== snapshot.migration) record.run(snapshot.migration, now);
        record.run(revision, now);
        const written = rows.filter(r => r.outcome === 'written').length;
        if (written) console.log(`[Database] Migration: carried over ${written} report audience starting value(s) from the retired wording rules (${snapshot.migration})`);
        return rows;
    }).immediate();
}

module.exports = { carryOverReportAudience, INHERITED };
