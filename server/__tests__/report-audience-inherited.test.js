const Database = require('better-sqlite3');
const { ReportAudienceMarkerSchema, INHERITED_REPORT_AUDIENCE } = require('@praxis/contract');
const { carryOverReportAudience } = require('../../db/report-audience-inherited');
const SHIPPED = require('../../db/report-audience-inherited-v1.json');

const SET_AT = '2026-11-29T14:46:12.000Z';
const snapshot = {
    migration: 'report-audience-inherited-test',
    set_at: SET_AT,
    projects: {
        p1: {
            name: 'Garden Studio',
            tasks: {
                shown: { audience: 'client', inherited_rule: 'shown as recorded' },
                summary: { audience: 'client', internal_lines: ['summary'], inherited_rule: 'shown without its summary' },
                hidden: { audience: 'internal', inherited_rule: 'left out: its title matched the internal word list ("handoff")' },
                flagged: { audience: 'client', inherited_rule: 'shown as recorded' },
                decided: { audience: 'internal', inherited_rule: 'left out by the retired rules' },
                gone: { audience: 'client', inherited_rule: 'shown as recorded' },
            },
            checkpoints: {
                cp1: { audience: 'internal', inherited_rule: 'shown as "Client review" instead of its recorded title' },
                cp9: { audience: 'client', inherited_rule: 'shown as recorded' },
            },
        },
    },
};

function board() {
    const db = new Database(':memory:');
    db.exec(`CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT, checkpoints TEXT, updated_at TEXT);
        CREATE TABLE tasks (id TEXT PRIMARY KEY, project_id TEXT, name TEXT, metadata TEXT DEFAULT '{}', updated_at TEXT, last_activity_at TEXT)`);
    const plan = { items: [{ id: 'cp1', title: 'Clay approves the calendar', goal: 'Calendar live', criteria: [], need_ids: [], status: 'pending',
        created_at: '2026-11-01T00:00:00.000Z', definition_revision: '2026-11-01T00:00:00.000Z', completion: null, assessment: null, history: [] }],
    archived: [], revision: '2026-11-01T00:00:00.000Z', sequence_completed_at: null };
    db.prepare('INSERT INTO projects VALUES (?,?,?,?)').run('p1', 'Garden Studio', JSON.stringify(plan), '2026-11-20T10:00:00.000Z');
    const add = db.prepare('INSERT INTO tasks VALUES (?,?,?,?,?,?)');
    const at = '2026-11-20T10:00:00.000Z';
    add.run('shown', 'p1', 'Shared class calendar', '{}', at, at);
    add.run('summary', 'p1', 'Booking page', JSON.stringify({ status_message: 'Kept' }), at, at);
    add.run('hidden', 'p1', 'Handoff notes', null, at, at);
    add.run('flagged', 'p1', 'Shared drive', JSON.stringify({ internal_only: true }), at, at);
    add.run('decided', 'p1', 'Pricing table', JSON.stringify({ report_audience: { audience: 'client', set_by: 'robert' } }), at, at);
    return db;
}
const read = db => ({
    tasks: db.prepare('SELECT * FROM tasks ORDER BY id').all(),
    projects: db.prepare('SELECT * FROM projects ORDER BY id').all(),
});

test('the carry-over writes each starting value once, keeps recorded decisions, and moves nothing into a report period', () => {
    const db = board();
    const before = read(db);
    const rows = carryOverReportAudience(db, snapshot);
    expect(rows.map(r => [r.task_id ?? r.checkpoint_id, r.outcome])).toEqual([
        ['shown', 'written'], ['summary', 'written'], ['hidden', 'written'],
        ['flagged', 'kept: internal_only flag'], ['decided', 'kept: a marker is already recorded'], ['gone', 'missing'],
        ['cp1', 'written'], ['cp9', 'missing'],
    ]);
    const after = read(db);
    const metadata = id => JSON.parse(after.tasks.find(t => t.id === id).metadata);
    expect(metadata('shown').report_audience).toEqual({ audience: 'client', set_by: INHERITED_REPORT_AUDIENCE, set_at: SET_AT, inherited_rule: 'shown as recorded' });
    expect(metadata('summary')).toEqual({ status_message: 'Kept', report_audience: { audience: 'client', set_by: 'inherited', set_at: SET_AT,
        internal_lines: ['summary'], inherited_rule: 'shown without its summary' } });
    expect(metadata('hidden').report_audience).toMatchObject({ audience: 'internal', set_by: 'inherited' });
    // Robert's own records are left exactly as they were.
    expect(metadata('flagged')).toEqual({ internal_only: true });
    expect(metadata('decided')).toEqual({ report_audience: { audience: 'client', set_by: 'robert' } });
    for (const id of ['shown', 'summary', 'hidden']) expect(ReportAudienceMarkerSchema.safeParse(metadata(id).report_audience).success).toBe(true);
    // No task moves into a report period, and nothing but the metadata changes.
    expect(after.tasks.map(({ metadata: _m, ...task }) => task)).toEqual(before.tasks.map(({ metadata: _m, ...task }) => task));
    // The checkpoint's marker is a label: its definition revision, evidence and plan revision are unchanged.
    const plan = JSON.parse(after.projects[0].checkpoints);
    const original = JSON.parse(before.projects[0].checkpoints);
    expect(plan.items[0].report_audience).toEqual({ audience: 'internal', set_by: 'inherited', set_at: SET_AT, inherited_rule: snapshot.projects.p1.checkpoints.cp1.inherited_rule });
    const { report_audience: _marker, ...definition } = plan.items[0];
    expect({ ...plan, items: [definition] }).toEqual(original);
    expect(after.projects[0].updated_at).toBe(before.projects[0].updated_at);
    // Once only: a rerun changes nothing, even after Robert changes a value.
    db.prepare('UPDATE tasks SET metadata = ? WHERE id = ?').run(JSON.stringify({ report_audience: { audience: 'internal', set_by: 'robert' } }), 'shown');
    const changed = read(db);
    expect(carryOverReportAudience(db, snapshot)).toEqual([]);
    expect(read(db)).toEqual(changed);
    db.close();
});

test('the shipped snapshot is frozen data: every entry becomes a valid inherited marker that names the rule it carries over', () => {
    expect(SHIPPED.migration).toBe('report-audience-inherited-v1');
    expect(SHIPPED.set_at).toBe(SET_AT);
    const entries = Object.values(SHIPPED.projects).flatMap(project => [...Object.values(project.tasks), ...Object.values(project.checkpoints)]);
    expect(entries).toHaveLength(169);
    for (const entry of entries) {
        expect(Object.keys(entry).every(key => ['audience', 'internal_lines', 'inherited_rule'].includes(key))).toBe(true);
        expect(entry.inherited_rule.trim()).not.toBe('');
        expect(ReportAudienceMarkerSchema.safeParse({ ...entry, set_by: INHERITED_REPORT_AUDIENCE, set_at: SHIPPED.set_at }).success).toBe(true);
        if (entry.internal_lines) expect(entry.audience).toBe('client');
    }
    const count = (audience, lines) => entries.filter(e => e.audience === audience && Boolean(e.internal_lines) === lines).length;
    expect([count('client', false), count('client', true), count('internal', false)]).toEqual([55, 14, 100]);
});
