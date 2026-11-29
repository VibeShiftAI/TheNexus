const { createHash } = require('node:crypto');
const Database = require('better-sqlite3');
const { carryOverReportAudience } = require('../../db/report-audience-inherited');
const shipped = require('../../db/report-audience-inherited-v1.json');

const at = '2026-11-25T12:00:00.000Z';
const entry = { audience: 'client', inherited_rule: 'shown as recorded' };
const inherited = { ...entry, set_by: 'inherited', set_at: at };
const hash = values => createHash('sha256').update(JSON.stringify(values)).digest('hex');
const taskHash = hash([at, 'Calendar', 'Original description', null]);
const cpHash = hash([at, at, 'Opening', 'Launch', 'Spring']);

function fixture() {
    const db = new Database(':memory:');
    db.exec(`CREATE TABLE tasks (id TEXT PRIMARY KEY, project_id TEXT, name TEXT, description TEXT, created_at TEXT, updated_at TEXT, metadata TEXT);
        CREATE TABLE projects (id TEXT PRIMARY KEY, checkpoints TEXT, updated_at TEXT)`);
    const taskIds = ['unchanged', 'moved', 'renamed', 'description', 'next', 'cleared', 'writer', 'blank', 'private', 'unknown'];
    const tasks = Object.fromEntries(taskIds.map(id => [id, entry]));
    tasks.private = { ...entry, internal_lines: ['summary'] };
    const taskSources = Object.fromEntries(taskIds.filter(id => id !== 'unknown').map(id =>
        [id, { hash: taskHash, summary: ['blank', 'private'].includes(id) ? '' : 'Published calendar.' }]));
    const cps = [{ id: 'stable', title: 'Opening', goal: 'Launch', target: 'Spring', created_at: at, definition_revision: at },
        { id: 'edited', title: 'Opening', goal: 'Launch', target: 'Private target', created_at: at, definition_revision: at }];
    db.prepare('INSERT INTO projects VALUES (?,?,?)').run('garden', JSON.stringify({ items: cps, archived: [] }), at);
    const add = db.prepare('INSERT INTO tasks VALUES (?,?,?,?,?,?,?)');
    for (const id of taskIds) {
        const metadata = id === 'next' ? { next_step: 'Private' } : id === 'writer' ? { report_summary: 'The writer chose this.' } : {};
        add.run(id, id === 'moved' ? 'different-project' : 'garden', id === 'renamed' ? 'Replacement stage' : 'Calendar',
            id === 'description' ? 'Private instructions' : 'Original description', at, at, JSON.stringify(metadata));
    }
    const snapshot = { migration: 'fixture-audiences-v1', set_at: at, projects: { garden: { tasks,
        checkpoints: { stable: entry, edited: entry }, task_sources: taskSources,
        checkpoint_sources: { stable: cpHash, edited: cpHash } } }, source_revision: 2 };
    return { db, snapshot, metadata: id => JSON.parse(db.prepare('SELECT metadata FROM tasks WHERE id=?').get(id).metadata) };
}

test('migration binds a starting marker to its captured project and content, including stages and checkpoint targets', () => {
    const { db, snapshot, metadata } = fixture();
    try {
        carryOverReportAudience(db, snapshot);
        for (const id of ['moved', 'renamed', 'description', 'next', 'unknown']) {
            expect(metadata(id).report_audience).toBeUndefined();
            expect(metadata(id).report_summary).toBeUndefined();
        }
        for (const [id, summary] of [['unchanged', 'Published calendar.'], ['blank', ''], ['private', ''], ['writer', 'The writer chose this.']]) {
            expect(metadata(id)).toMatchObject({ report_summary: summary, report_audience: { audience: 'client', set_by: 'inherited' } });
        }
        expect(metadata('private').report_audience.internal_lines).toEqual(['summary']);
        const { items } = JSON.parse(db.prepare('SELECT checkpoints FROM projects').get().checkpoints);
        expect(items.map(cp => cp.report_audience?.audience)).toEqual(['client', undefined]);
        expect(carryOverReportAudience(db, snapshot)).toEqual([]);
    } finally { db.close(); }
});

test('an already-applied v1 only repairs its own marks once and respects later operator decisions', () => {
    const { db, snapshot, metadata } = fixture();
    try {
        db.exec('CREATE TABLE report_audience_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
        db.prepare('INSERT INTO report_audience_migrations VALUES (?, ?)').run(snapshot.migration, at);
        const save = db.prepare('UPDATE tasks SET metadata = ? WHERE id = ?');
        for (const id of ['unchanged', 'moved', 'renamed', 'writer']) save.run(JSON.stringify({ ...metadata(id), report_audience: inherited }), id);
        save.run(JSON.stringify({ report_audience: { audience: 'internal', set_by: 'robert' } }), 'description');
        carryOverReportAudience(db, snapshot);
        expect(metadata('unchanged')).toEqual({ report_audience: inherited, report_summary: 'Published calendar.' });
        expect(metadata('writer').report_summary).toBe('The writer chose this.');
        expect(metadata('moved').report_audience).toBeUndefined();
        expect(metadata('renamed').report_audience).toBeUndefined();
        expect(metadata('description')).toEqual({ report_audience: { audience: 'internal', set_by: 'robert' } });
        expect(metadata('cleared')).toEqual({});
        save.run('{}', 'unchanged');
        expect(carryOverReportAudience(db, snapshot)).toEqual([]);
        expect(metadata('unchanged')).toEqual({});
    } finally { db.close(); }
});

test('every shipped row has a captured identity and each client task has its exact prior summary, including empty summaries', () => {
    const summaries = [];
    for (const p of Object.values(shipped.projects)) {
        expect(Object.keys(p.task_sources || {}).sort()).toEqual(Object.keys(p.tasks).sort());
        expect(Object.keys(p.checkpoint_sources || {}).sort()).toEqual(Object.keys(p.checkpoints).sort());
        for (const [id, decision] of Object.entries(p.tasks)) {
            const source = p.task_sources[id];
            expect(source.hash).toMatch(/^[a-f0-9]{64}$/);
            if (decision.audience === 'client') {
                expect(typeof source.summary).toBe('string');
                summaries.push(source.summary);
                if (decision.internal_lines?.includes('summary')) expect(source.summary).toBe('');
            } else {
                expect(source.summary).toBeUndefined();
            }
        }
    }
    expect(summaries).toHaveLength(69);
    expect(summaries.filter(s => s === '')).toHaveLength(31);
});

test.each([false, true])('a captured public work excerpt survives initial and previously applied migrations (prior v1: %p)', prior => {
    const { db, snapshot, metadata } = fixture();
    try {
        const project = snapshot.projects.garden;
        const old = { audience: 'internal', inherited_rule: 'the original title was private' };
        const excerpt = { id: 'calendar-public-copy', title: 'Client review', kind: 'in_progress', summary: 'Ready for review.' };
        project.tasks.unchanged = old;
        project.task_sources.unchanged = { hash: taskHash, client_excerpt: excerpt };
        if (prior) {
            db.exec('CREATE TABLE report_audience_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
            db.prepare('INSERT INTO report_audience_migrations VALUES (?, ?)').run(snapshot.migration, at);
            db.prepare('UPDATE tasks SET metadata=? WHERE id=?').run(JSON.stringify({ report_audience: { ...old, set_by: 'inherited', set_at: at } }), 'unchanged');
        }
        carryOverReportAudience(db, snapshot);
        expect(metadata('unchanged')).toMatchObject({ report_summary: 'Ready for review.',
            report_audience: { audience: 'client', set_by: 'inherited', client_excerpt: excerpt } });
        expect(carryOverReportAudience(db, snapshot)).toEqual([]);
    } finally { db.close(); }
});

test('the frozen snapshot carries all six old public work excerpts and identifies the same Meeple statement across periods', () => {
    const excerpts = Object.values(shipped.projects).flatMap(p => Object.values(p.task_sources).map(s => s.client_excerpt).filter(Boolean));
    expect(excerpts).toHaveLength(6);
    expect(new Set(excerpts.map(e => e.id)).size).toBe(5);
    const meeple = shipped.projects['14477ec1-0860-47d1-bb38-67621262872e'].task_sources;
    expect(meeple['31282eee-7202-4e7e-b4e7-c446f9e03c8a'].client_excerpt).toEqual(meeple['16ea7baf-b37e-4017-a05d-45fc28cb152b'].client_excerpt);
    for (const excerpt of excerpts) expect(excerpt).toMatchObject({ kind: 'in_progress', summary: 'Client review is pending verification.' });
});
