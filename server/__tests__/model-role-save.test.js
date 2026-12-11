/**
 * PUT /api/model-control/roles/:role from the Model Control role picker, on a
 * temp database with the real db facade and router. The picker sends only the
 * assignment, so a save must keep the role's description, which used to be
 * written over with null (task f7c2a738, 2026-12-10).
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const express = require('express');

function freshDbFile() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-role-save-'));
    return { dir, file: path.join(dir, 'nexus.db') };
}

function loadDb(file) {
    process.env.NEXUS_DB_PATH = file;
    jest.resetModules();
    return require('../../db');
}

async function withServer(db, fn) {
    const createModelControlRouter = require('../routes/model-control');
    const app = express();
    app.use(express.json());
    app.use('/api/model-control', createModelControlRouter({ db, syncModelSources: async () => {}, callAI: async () => ({}), io: null }));
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
        return await fn(`http://127.0.0.1:${server.address().port}/api/model-control`);
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
}

async function put(base, role, body) {
    const res = await fetch(`${base}/roles/${encodeURIComponent(role)}`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    expect(res.status).toBe(200);
    return res.json();
}

describe('model-control role save', () => {
    let tmp;
    beforeEach(() => { tmp = freshDbFile(); });
    afterEach(() => {
        delete process.env.NEXUS_DB_PATH;
        jest.resetModules();
        fs.rmSync(tmp.dir, { recursive: true, force: true });
    });

    test('a save from the role picker changes the assignment and keeps the description and creation time', async () => {
        const db = loadDb(tmp.file);
        const seeded = await db.getModelRole('morning.rank');
        expect(seeded.description).toBe('Morning task ranking');

        await withServer(db, async (base) => {
            // The body the dashboard's upsertModelRole sends for a model or level change.
            const saved = await put(base, 'morning.rank', { assignment: 'cli:antigravity/gemini-4-neon@high', is_active: true });
            expect(saved).toMatchObject({
                role: 'morning.rank',
                assignment: 'cli:antigravity/gemini-4-neon@high',
                description: 'Morning task ranking',
                created_at: seeded.created_at,
            });
            const { roles } = await (await fetch(`${base}/roles`)).json();
            expect(roles.find(r => r.role === 'morning.rank')).toMatchObject({
                assignment: 'cli:antigravity/gemini-4-neon@high',
                description: 'Morning task ranking',
            });
        });
        expect(await loadDb(tmp.file).getModelRole('morning.rank')).toMatchObject({
            assignment: 'cli:antigravity/gemini-4-neon@high',
            description: 'Morning task ranking',
        });
    });

    test('a save that names a description replaces it, and an explicit null clears it', async () => {
        const db = loadDb(tmp.file);
        await withServer(db, async (base) => {
            expect(await put(base, 'morning.rank', { assignment: 'alias:local_default', description: 'Ranks the morning tasks' }))
                .toMatchObject({ description: 'Ranks the morning tasks' });
            expect(await put(base, 'morning.rank', { assignment: 'alias:local_default', description: null }))
                .toMatchObject({ description: null });
        });
    });

    test('a new role saved without a description has none', async () => {
        const db = loadDb(tmp.file);
        await withServer(db, async (base) => {
            const saved = await put(base, 'test.unseeded', { assignment: 'cli:antigravity', is_active: true });
            expect(saved).toMatchObject({ role: 'test.unseeded', assignment: 'cli:antigravity', description: null });
            expect(typeof saved.created_at).toBe('string');
        });
    });
});
