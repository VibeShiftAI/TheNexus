const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const http = require('http');
const Database = require('better-sqlite3');

// A client status report shows a task only when its recorded marker says client (Praxis
// src/stakeholders/report-model.ts); nothing reads the task's words to decide.
describe('task report audience through the task routes', () => {
  let dir, db, server, base, oldDbPath;
  const PROJECT = '22222222-2222-4222-8222-222222222222';
  const inherited = { audience: 'internal', set_by: 'inherited', set_at: '2026-11-29T14:46:12.000Z', inherited_rule: 'left out by the retired rules' };
  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-task-audience-'));
    oldDbPath = process.env.NEXUS_DB_PATH;
    process.env.NEXUS_DB_PATH = path.join(dir, 'test.db');
    jest.resetModules();
    db = require('../../db');
    const app = express();
    app.use(express.json());
    app.use('/api/tasks', require('../routes/tasks')({ db, PROJECT_ROOT: dir }));
    server = http.createServer(app);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${server.address().port}/api/tasks`;
    const raw = new Database(process.env.NEXUS_DB_PATH);
    raw.prepare('INSERT INTO projects (id,name,path) VALUES (?,?,?)').run(PROJECT, 'Project', path.join(dir, 'project'));
    raw.close();
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    if (oldDbPath === undefined) delete process.env.NEXUS_DB_PATH;
    else process.env.NEXUS_DB_PATH = oldDbPath;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  async function request(suffix, body, method = 'GET') {
    const response = await fetch(base + suffix, {
      method, headers: { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json() };
  }

  test('Robert records, changes and clears a marker; other metadata stays as it was', async () => {
    const task = await db.createTask({ id: 'task-audience', project_id: PROJECT, name: 'Shared class calendar', status: 'in_progress',
      metadata: { status_message: 'Kept' } });
    const set = await request(`/${task.id}`, { report_audience: { audience: 'client', set_by: 'robert', internal_lines: ['next_step'] } }, 'PATCH');
    expect(set.status).toBe(200);
    const marked = (await request(`/${task.id}`)).body.metadata;
    expect(marked).toMatchObject({ status_message: 'Kept', report_audience: { audience: 'client', set_by: 'robert', internal_lines: ['next_step'] } });
    // When it was recorded is stamped when the writer leaves it out.
    expect(Number.isFinite(Date.parse(marked.report_audience.set_at))).toBe(true);

    const changed = await request(`/${task.id}`, { report_audience: { audience: 'internal', set_by: 'robert', set_at: '2026-11-30T09:00:00.000Z' } }, 'PATCH');
    expect(changed.status).toBe(200);
    expect((await request(`/${task.id}`)).body.metadata.report_audience).toEqual({ audience: 'internal', set_by: 'robert', set_at: '2026-11-30T09:00:00.000Z' });

    const cleared = await request(`/${task.id}`, { report_audience: null }, 'PATCH');
    expect(cleared.status).toBe(200);
    const read = (await request(`/${task.id}`)).body.metadata;
    expect(read).not.toHaveProperty('report_audience');
    expect(read).toMatchObject({ status_message: 'Kept' });
  });

  test('recording only the audience keeps when the task last changed, so done work is not re-reported as new', async () => {
    // Praxis dates a done task with no completion instant by updated_at (taskCompletionDate).
    const task = await db.createTask({ id: 'task-delivered', project_id: PROJECT, name: 'Calendar import', status: 'done' });
    // Work finished in October: age the row the way time would have.
    const raw = new Database(process.env.NEXUS_DB_PATH);
    raw.prepare('UPDATE tasks SET updated_at = ?, last_activity_at = ? WHERE id = ?').run('2026-10-02T09:00:00.000Z', '2026-10-02T09:00:00.000Z', task.id);
    raw.close();
    const stored = (await request(`/${task.id}`)).body;
    expect(stored.updated_at).toBe('2026-10-02T09:00:00.000Z');
    const confirmed = await request(`/${task.id}`, { report_audience: { audience: 'client', set_by: 'robert' }, expected_version: stored.version }, 'PATCH');
    expect(confirmed.status).toBe(200);
    const after = (await request(`/${task.id}`)).body;
    expect(after.metadata.report_audience).toMatchObject({ audience: 'client', set_by: 'robert' });
    expect(after.version).toBeGreaterThan(stored.version);
    expect(after.updated_at).toBe('2026-10-02T09:00:00.000Z');
    expect(after.last_activity_at).toBe('2026-10-02T09:00:00.000Z');
    // A write that also changes something else is an ordinary edit.
    await request(`/${task.id}`, { report_audience: null, priority: 2 }, 'PATCH');
    expect((await request(`/${task.id}`)).body.updated_at).not.toBe('2026-10-02T09:00:00.000Z');
  });

  test('refuses a malformed marker, a new inherited value, or an inherited rule on a recorded decision, and leaves the task unchanged', async () => {
    const task = await db.createTask({ id: 'task-refused', project_id: PROJECT, name: 'Booking page', status: 'todo', metadata: { report_audience: inherited } });
    const refusals = [
      { audience: 'everyone', set_by: 'robert' },
      { audience: 'client' },
      { audience: 'client', set_by: '  ' },
      { audience: 'client', set_by: 'robert', internal_lines: ['title'] },
      { audience: 'client', set_by: 'robert', set_at: 'Thursday' },
      'client',
      { ...inherited, audience: 'client' },
      { audience: 'client', set_by: 'robert', inherited_rule: 'shown as recorded' },
    ];
    for (const report_audience of refusals) {
      const refused = await request(`/${task.id}`, { report_audience }, 'PATCH');
      expect(refused.status).toBe(400);
      expect(refused.body.code).toBe('invalid_report_audience');
    }
    expect((await request(`/${task.id}`)).body.metadata.report_audience).toEqual(inherited);
    // The carried-over value itself can be restated unchanged beside another edit.
    const kept = await request(`/${task.id}`, { report_audience: inherited, internal_only: false }, 'PATCH');
    expect(kept.status).toBe(200);
    expect((await request(`/${task.id}`)).body.metadata.report_audience).toEqual(inherited);
  });

  test('a writer updates, intentionally blanks or clears a separate client summary without changing the delivery date', async () => {
    const task = await db.createTask({ id: 'public-summary', project_id: PROJECT, name: 'Garden calendar',
      metadata: { report_audience: { audience: 'client', set_by: 'robert' }, report_summary: 'Published calendar.' } });
    for (const summary of ['Confirmed classes.', '', null]) {
      const { status } = await request(`/${task.id}`, { report_summary: summary }, 'PATCH');
      expect(status).toBe(200);
      const read = (await request(`/${task.id}`)).body;
      expect(read.metadata.report_summary).toBe(summary === null ? undefined : summary);
      expect(read.updated_at).toBe(task.updated_at);
    }
    expect((await request(`/${task.id}`, { report_summary: {} }, 'PATCH')).status).toBe(400);
    expect((await request('', { project_id: PROJECT, title: 'Invalid summary', metadata: { report_summary: false } }, 'POST')).status).toBe(400);
  });

  test('a writer records the marker when it files the task; an invalid or inherited one is refused', async () => {
    const created = await request('', { project_id: PROJECT, title: 'Client feedback: the calendar colours',
      metadata: { report_audience: { audience: 'client', set_by: 'praxis:client-feedback' } } }, 'POST');
    expect(created.status).toBe(201);
    const marker = (await request(`/${created.body.id}`)).body.metadata.report_audience;
    expect(marker).toMatchObject({ audience: 'client', set_by: 'praxis:client-feedback' });
    expect(Number.isFinite(Date.parse(marker.set_at))).toBe(true);
    for (const report_audience of [{ audience: 'client' }, inherited]) {
      const refused = await request('', { project_id: PROJECT, title: 'Refused', metadata: { report_audience } }, 'POST');
      expect(refused.status).toBe(400);
      expect(refused.body.code).toBe('invalid_report_audience');
    }
    const batch = await request('/batch', { project_id: PROJECT, tasks: [{ title: 'Batch refused', metadata: { report_audience: { audience: 'nobody', set_by: 'robert' } } }] }, 'POST');
    expect(batch.status).toBe(400);
    expect(batch.body.code).toBe('invalid_report_audience');
  });
});
