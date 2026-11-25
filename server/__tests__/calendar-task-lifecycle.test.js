const express = require('express');
const Database = require('better-sqlite3');
const previousDbPath = process.env.NEXUS_DB_PATH;
process.env.NEXUS_DB_PATH = global.__NEXUS_TEST_DB_PATH__;
const db = require('../../db');
const createCalendarRouter = require('../routes/calendar');

// Jest's setup creates an isolated database for each suite. Use raw task
// fixtures so these calendar tests need no project, work admission or daemon.
const sqlite = new Database(process.env.NEXUS_DB_PATH);
const queued = '2026-11-24T16:00:00.000Z';
const started = '2026-11-24T16:35:00.000Z';
const returned = '2026-11-24T17:40:00.000Z';
const finished = '2026-11-24T19:50:00.000Z';
let server, url;
beforeAll(async () => {
    const app = express();
    app.use(express.json(), createCalendarRouter({ db }));
    await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
    url = `http://127.0.0.1:${server.address().port}/`;
});
afterAll(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    sqlite.close();
    if (previousDbPath === undefined) delete process.env.NEXUS_DB_PATH;
    else process.env.NEXUS_DB_PATH = previousDbPath;
});
function fixture(taskId) {
    sqlite.prepare('INSERT INTO tasks (id, name) VALUES (?, ?)').run(taskId, taskId);
    return { id: `praxis-task-${taskId}`, task_id: taskId, event_type: 'praxis_task',
        title: 'S7 · Fix calendar', status: 'running', start_time: started };
}
async function request(query, method, body) {
    const res = await fetch(url + query, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
}
const project = body => request('?by_task=true', 'POST', body);
const callback = (taskId, body) => request(`?task_id=${taskId}`, 'PUT', body);
const events = taskId => sqlite.prepare('SELECT * FROM calendar_events WHERE task_id = ?').all(taskId);
const expected = row => ({ status: row.status, start_time: row.start_time, task_id: row.task_id });

test('simultaneous creation and identical retries leave one unmodified row', async () => {
    const data = fixture('simultaneous');
    const replies = await Promise.all(Array.from({ length: 8 }, () => project({ ...data, expected: null })));
    expect(replies.map(reply => reply.status).sort()).toEqual([200, 200, 200, 200, 200, 200, 200, 201]);
    expect(new Set(replies.map(reply => reply.body.updated_at)).size).toBe(1);
    expect(events(data.task_id)).toHaveLength(1);
});

test('repairs queue time at first dispatch and keeps it through a correction and terminal result', async () => {
    const data = fixture('corrected');
    expect((await project({ ...data, status: 'queued', start_time: queued })).status).toBe(201);
    for (const [status, time] of [['running', started], ['in_review', returned], ['queued', returned],
        ['correcting', returned], ['waiting_on_robert', returned], ['failed', returned]]) {
        const reply = await project({ ...data, status, start_time: time, ...(status === 'failed' ? { end_time: finished } : {}) });
        expect(reply.status).toBe(200);
        expect(reply.body).toMatchObject({ id: data.id, status, start_time: started, end_time: status === 'failed' ? finished : null });
    }
    const reopened = await project({ ...data, status: 'correcting', start_time: finished });
    expect(reopened.body).toMatchObject({ id: data.id, start_time: started, status: 'correcting', end_time: null });
    expect(events(data.task_id)).toHaveLength(1);
});

test('an obsolete sweep cannot overwrite a newly admitted run, or recreate a deleted row', async () => {
    const data = fixture('race');
    const { body: queuedRow } = await project({ ...data, status: 'queued', start_time: queued });
    await project(data);
    const stale = await project({ ...data, status: 'waiting_on_robert', expected: expected(queuedRow) });
    expect(stale).toMatchObject({ status: 409, body: { current: { status: 'running', start_time: started } } });
    expect((await project({ ...data, status: 'completed', expected: null })).status).toBe(409);
    expect(events(data.task_id)[0].status).toBe('running');
    await db.deleteCalendarEvent(data.id);
    expect((await project({ ...data, expected: expected(data) })).status).toBe(409);
    expect(events(data.task_id)).toHaveLength(0);
});

test('adopts an old completion by task id and keeps its identity and result after metadata changes', async () => {
    const data = fixture('legacy');
    const old = await db.createCalendarEvent({ ...data, id: 'old-uuid', status: 'completed', start_time: finished,
        end_time: finished, description: `Nexus Task: ${data.task_id}\nCompleted outside the day's plan.`, result: 'QA note' });
    const first = await project({ ...data, status: 'completed', end_time: finished, description: 'A new description', expected: expected(old) });
    expect(first).toMatchObject({ status: 200, body: { id: old.id, start_time: started, end_time: finished, result: 'QA note' } });
    expect((await project({ ...data, status: 'correcting' })).body).toMatchObject({ id: old.id, status: 'correcting', end_time: null });
    expect(events(data.task_id)).toHaveLength(1);
});

test('planned and manual task occurrences own their schedule day, including across UTC midnight', async () => {
    const data = fixture('scheduled');
    const planned = await db.createCalendarEvent({ ...data, id: 'manual-slot', title: 'Manual title', status: 'scheduled',
        start_time: '2026-11-25T03:00:00.000Z' });
    const reply = await project({ ...data, expected: null });
    expect(reply).toMatchObject({ status: 200, body: { id: planned.id, status: 'scheduled', title: 'Manual title' } });
    expect(events(data.task_id)).toHaveLength(1);
    await db.updateTask(data.task_id, { status: 'review' });
    expect(events(data.task_id)[0].status).toBe('scheduled');
    await callback(data.task_id, { status: 'in_progress', result: 'Worker returned' });
    expect(events(data.task_id)[0]).toMatchObject({ status: 'in_progress', result: 'Worker returned' });
    const tomorrow = await project({ ...data, start_time: '2026-11-25T12:00:00.000Z' });
    expect(tomorrow).toMatchObject({ status: 201, body: { id: data.id } });
});

test('authoritative board transitions and callbacks project onto the managed event', async () => {
    const data = fixture('board');
    await project(data);
    for (const [board, status] of [['review', 'in_review'], ['suspended', 'waiting_on_robert'], ['ready_for_review', 'in_review'],
        ['blocked', 'waiting_on_robert'], ['failed', 'failed'], ['needs_input', 'waiting_on_robert'], ['complete', 'completed']]) {
        const when = status === 'completed' || status === 'failed' ? finished : returned;
        const updated = await db.updateTask(data.task_id, { status: board, updated_at: when });
        expect(updated).toBeTruthy();
        expect(events(data.task_id)[0]).toMatchObject({ start_time: started, status,
            end_time: status === 'completed' || status === 'failed' ? when : null });
    }
    const row = events(data.task_id)[0];
    await db.updateTask(data.task_id, { status: 'completed', updated_at: '2026-11-30T00:00:00.000Z' });
    expect(events(data.task_id)[0]).toEqual(row);
    await project({ ...data, status: 'in_review' });
    await callback(data.task_id, { status: 'in_progress', result: 'Worker returned' });
    expect(events(data.task_id)[0]).toMatchObject({ status: 'in_review', result: 'Worker returned' });
    await callback(data.task_id, { status: 'completed', result: 'QA pass', updated_at: finished });
    expect(events(data.task_id)[0]).toMatchObject({ status: 'completed', result: 'QA pass', end_time: finished });
});

test('invalid identity, status, timestamps, metadata and expected fields are rejected before writing', async () => {
    const data = fixture('invalid');
    for (const patch of [{ id: 'another-identity' }, { task_id: '' }, { title: ' ' }, { status: 'scheduled' },
        { event_type: 'meeting' }, { start_time: 'not a date' }, { end_time: queued }, { project_id: [] },
        { expected: { status: 'running' } }, { expected: { ...expected(data), task_id: 'another-task' } },
        { description: {} }, { updated_at: finished }]) {
        expect((await project({ ...data, ...patch })).status).toBe(400);
    }
    expect(events(data.task_id)).toHaveLength(0);
});

test('a task spanning midnight remains in the next day’s calendar until its actual end', async () => {
    const start = '2025-10-14T03:50:00.000Z'; // ten minutes before midnight Eastern
    const nextDay = '2025-10-14T04:00:00.000Z';
    const end = '2025-10-14T04:20:00.000Z';
    const active = fixture('across-midnight');
    const scheduled = fixture('previous-slot');
    await project({ ...active, start_time: start });
    await db.createCalendarEvent({ ...scheduled, id: 'plan', status: 'scheduled', start_time: start, end_time: end });
    const get = async (from, to) => (await fetch(url + '?' + new URLSearchParams({
        start: from, end: to, event_type: 'praxis_task',
    }))).json();
    const during = await get(nextDay, end);
    expect(during.map(row => row.id)).toContain(active.id);
    expect(during.map(row => row.id)).not.toContain('plan');
    expect((await get('2199-01-01T00:00:00.000Z', '2199-01-02T00:00:00.000Z'))).toEqual([]);
    for (const status of ['failed', 'completed']) {
        await project({ ...active, start_time: start, end_time: end, status });
        expect(await get(nextDay, end)).toContainEqual(expect.objectContaining({ id: active.id, start_time: start, status }));
        const after = await get('2025-10-15T04:00:00.000Z', '2025-10-16T03:59:59.999Z');
        expect(after.map(row => row.id)).not.toContain(active.id);
    }
});

test('dispatch proof replaces an earlier board estimate; later board edits cannot move known times', async () => {
    const task = fixture('timestamp-sources');
    const approximate = await project({ ...task, start_time: queued, start_source: 'board' });
    expect(approximate).toMatchObject({ status: 201, body: { start_time: queued } });
    const dispatched = await project({ ...task, start_source: 'dispatch' });
    expect(dispatched.body.start_time).toBe(started);
    const close = await project({ ...task, status: 'completed', start_source: 'dispatch', end_time: finished });
    const laterEdit = await project({ ...task, status: 'completed', start_source: 'board', start_time: queued, end_time: '2026-12-06T00:00:00.000Z' });
    expect(laterEdit).toMatchObject({ status: 200, body: { updated_at: close.body.updated_at, start_time: started, end_time: finished } });

    const waiting = fixture('queued-clock');
    await project({ ...waiting, status: 'queued', start_time: queued, start_source: 'queue' });
    const held = await project({ ...waiting, status: 'waiting_on_robert', start_time: returned, start_source: 'board' });
    expect(held.body).toMatchObject({ status: 'waiting_on_robert', start_time: queued });
    expect((await project({ ...waiting, start_source: 'dispatch' })).body.start_time).toBe(started);
    const staleClock = await project({ ...waiting, start_source: 'board', status: 'failed', start_time: queued, end_time: queued });
    expect(staleClock.body).toMatchObject({ status: 'failed', start_time: started, end_time: started });
});

test.each(['cancelled', 'archived'])('%s closes open calendar work and preserves terminal history', async status => {
    const task = fixture('closing-' + status);
    await project(task);
    await db.updateTask(task.task_id, { status, updated_at: finished });
    expect(events(task.task_id)[0]).toMatchObject({ status: 'skipped', start_time: started, end_time: finished });
    const later = await (await fetch(url + '?' + new URLSearchParams({
        start: '2026-11-25T05:00:00.000Z', end: '2026-11-26T04:59:59.999Z',
    }))).json();
    expect(later.map(row => row.id)).not.toContain(task.id);
    const done = fixture('finished-' + status);
    await project({ ...done, status: 'completed', end_time: finished });
    await db.updateTask(done.task_id, { status, updated_at: returned });
    expect(events(done.task_id)[0]).toMatchObject({ status: 'completed', end_time: finished });
});

test('bulk project archive closes its open task interval and a deleted task cannot keep carrying over', async () => {
    const archived = fixture('archive-project');
    sqlite.prepare("INSERT INTO projects (id, name, path) VALUES ('scope', 'scope', '')").run();
    sqlite.prepare("UPDATE tasks SET project_id = 'scope' WHERE id = ?").run(archived.task_id);
    await project(archived);
    expect((await db.archiveProject('scope')).tasksArchived).toBe(1);
    expect(events(archived.task_id)[0].status).toBe('skipped');
    const deleted = fixture('delete-task');
    await project({ ...deleted, start_time: '2020-01-01T15:00:00.000Z' });
    expect(await db.deleteTask(deleted.task_id)).toBe(true);
    const rows = await (await fetch(url + '?' + new URLSearchParams({
        start: '2020-01-02T05:00:00.000Z', end: '2020-01-03T04:59:59.999Z',
    }))).json();
    expect(rows.map(row => row.id)).not.toContain(deleted.id);
});
