const { z } = require('zod');
const { deserializeRow } = require('./row-serialization');

const taskId = z.string().regex(/^[a-zA-Z0-9_-]{1,160}$/);
const instant = z.iso.datetime({ offset: true });
const startSources = ['completion', 'board', 'queue', 'dispatch']; // weakest evidence first
const inputSchema = z.strictObject({
    id: z.string(), task_id: taskId, event_type: z.literal('praxis_task'), title: z.string().trim().min(1),
    status: z.enum(['queued', 'running', 'in_review', 'correcting', 'waiting_on_robert', 'completed', 'failed']),
    start_time: instant, end_time: instant.nullish(), description: z.string().nullish(), project_id: taskId.nullish(),
    start_source: z.enum(startSources).optional(),
    expected: z.strictObject({ status: z.string().min(1), start_time: z.string(), task_id: taskId }).nullable().optional(),
}).refine(row => row.id === `praxis-task-${row.task_id}`, 'id must match the task id')
    .refine(row => !row.expected || row.expected.task_id === row.task_id, 'expected must refer to the same task')
    .refine(row => !row.end_time || Date.parse(row.end_time) >= Date.parse(row.start_time), 'end_time precedes start_time');

const calendarDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' });
const sameDay = (start, day) => Number.isFinite(Date.parse(start)) && calendarDay.format(new Date(start)) === day;
const terminal = status => ['completed', 'failed', 'skipped'].includes(status);
const legacyDescription = task => `Nexus Task: ${task}\nCompleted outside the day's plan.`;
function isManagedTaskEvent(row) {
    return row.event_type === 'praxis_task' && !!row.task_id
        && (row.task_start_source != null || row.id === `praxis-task-${row.task_id}` || row.description === legacyDescription(row.task_id));
}

function startSource(row) {
    if (row.task_start_source || row.start_source) return row.task_start_source || row.start_source;
    if (row.status === 'queued') return 'queue';
    if (row.description === legacyDescription(row.task_id) || (terminal(row.status) && row.start_time === row.end_time)) return 'completion';
    return 'dispatch';
}

// Prefer the strongest available evidence. Among two runs (including a
// correction) keep the earlier one. A board edit cannot move a known start.
function projectionStart(current, input) {
    let best = input;
    if (current?.start_time) {
        const oldRank = startSources.indexOf(startSource(current));
        const newRank = startSources.indexOf(startSource(input));
        if (oldRank > newRank || (oldRank === newRank && Date.parse(current.start_time) <= Date.parse(input.start_time))) best = current;
    }
    return { start_time: best.start_time, task_start_source: startSource(best) };
}

function projectionEnd(current, input, start) {
    if (!terminal(input.status)) return null;
    if (current?.status === input.status && Date.parse(current.end_time) >= Date.parse(start)) return current.end_time;
    // A fallback based on a stale board timestamp may predate the stronger
    // dispatch evidence already stored on this row.
    if (Date.parse(input.end_time) < Date.parse(start)) return start;
    return input.end_time ?? null;
}

function upsertTaskCalendarEvent(db, input) {
    const parsed = inputSchema.safeParse(input);
    if (!parsed.success) throw Object.assign(new Error(parsed.error.issues[0].message), { status: 400 });
    const { expected, ...event } = parsed.data;
    event.start_time = new Date(event.start_time).toISOString();
    if (event.end_time) event.end_time = new Date(event.end_time).toISOString();
    return db.transaction(() => {
        const rows = db.prepare("SELECT * FROM calendar_events WHERE task_id = ? AND event_type = 'praxis_task' ORDER BY start_time DESC").all(event.task_id);
        const day = calendarDay.format(new Date(event.start_time));
        const plan = rows.find(row => !isManagedTaskEvent(row) && sameDay(row.start_time, day));
        if (plan) return { event: deserializeRow(plan), created: false };
        const current = rows.find(isManagedTaskEvent);
        const start = projectionStart(current, event);
        const fields = {
            title: event.title, description: event.description ?? current?.description ?? null,
            project_id: event.project_id ?? current?.project_id ?? null, status: event.status,
            ...start,
            end_time: projectionEnd(current, event, start.start_time),
        };
        if (current && Object.entries(fields).every(([key, value]) => current[key] === value)) {
            return { event: deserializeRow(current), created: false };
        }
        if (expected !== undefined && (expected === null ? !!current
            : !current || Object.keys(expected).some(key => expected[key] !== current[key]))) {
            throw Object.assign(new Error('Calendar event changed since it was read'), { status: 409, current: deserializeRow(current) || null });
        }
        const timestamp = new Date().toISOString();
        const id = current?.id ?? event.id;
        if (current) {
            db.prepare(`UPDATE calendar_events SET title = @title, description = @description, project_id = @project_id,
                status = @status, start_time = @start_time, task_start_source = @task_start_source,
                end_time = @end_time, updated_at = @timestamp WHERE id = @id`).run({ ...fields, timestamp, id });
        } else {
            db.prepare(`INSERT INTO calendar_events (id, task_id, event_type, title, description, project_id, status,
                start_time, task_start_source, end_time, created_at, updated_at) VALUES (@id, @task_id, 'praxis_task',
                @title, @description, @project_id, @status, @start_time, @task_start_source, @end_time, @timestamp, @timestamp)`)
                .run({ ...fields, timestamp, id, task_id: event.task_id });
        }
        return { event: deserializeRow(db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(id)), created: !current };
    }).immediate();
}

const boardStatus = new Map([
    ['ready_for_review', 'in_review'], ['review', 'in_review'], ['needs_input', 'waiting_on_robert'],
    ['suspended', 'waiting_on_robert'], ['blocked', 'waiting_on_robert'], ['completed', 'completed'], ['failed', 'failed'],
    ['cancelled', 'skipped'], ['archived', 'skipped'],
]);

// Invoked inside the successful task update's transaction. Board changes
// never create a projection or claim a slot that belongs to the day plan.
function projectBoardStatus(db, task, previousStatus) {
    const status = boardStatus.get(task.status);
    if (!status || task.status === previousStatus) return;
    db.prepare(`UPDATE calendar_events SET status = @status, updated_at = @at, end_time = @end
        WHERE task_id = @id AND event_type = 'praxis_task' AND status IS NOT @status
        AND (@status <> 'skipped' OR status NOT IN ('completed', 'failed', 'skipped'))
        AND (task_start_source IS NOT NULL OR id = @managedId OR description = @legacy)`)
        .run({ status, at: task.updated_at, end: terminal(status) ? task.updated_at : null, id: task.id,
            managedId: `praxis-task-${task.id}`, legacy: legacyDescription(task.id) });
}

function taskCallbackUpdates(event, updates) {
    if (!isManagedTaskEvent(event)) return updates;
    if (updates.status === 'in_progress') {
        const { status, ...details } = updates;
        return details;
    }
    if (updates.status === 'completed' && !event.end_time && !updates.end_time) {
        return { ...updates, end_time: updates.updated_at || new Date().toISOString() };
    }
    return updates;
}

module.exports = { upsertTaskCalendarEvent, projectBoardStatus, taskCallbackUpdates };
