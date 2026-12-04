/**
 * The Tactical cards read the live task runs' working steps from Praxis
 * through this relay, GET /api/praxis/run-steps, when they connect mid-run or
 * miss a run's `executor.steps` frame.
 */
const express = require('express');

function listen(app) {
    return new Promise((resolve) => {
        const server = app.listen(0, '127.0.0.1', () =>
            resolve({ server, baseUrl: `http://127.0.0.1:${server.address().port}` }));
    });
}
const close = (handle) => new Promise((resolve) => {
    handle.server.closeAllConnections?.();
    handle.server.close(resolve);
});

async function relayTo(praxisAnswer) {
    const praxis = express();
    praxis.get('/stream', (_req, res) => {
        res.setHeader('Content-Type', 'text/event-stream');
        res.write(': connected\n\n');
    });
    let reads = 0;
    praxis.get('/api/dispatch/run-steps', (_req, res) => {
        reads += 1;
        praxisAnswer(res);
    });
    const praxisHandle = await listen(praxis);
    process.env.PRAXIS_URL = praxisHandle.baseUrl;
    jest.resetModules();
    const createPraxisStreamRouter = require('../routes/praxis-stream');
    const app = express();
    app.use('/api/praxis', createPraxisStreamRouter({ db: {} }));
    const handle = await listen(app);
    return {
        baseUrl: handle.baseUrl,
        reads: () => reads,
        async close() {
            await close(handle);
            await close(praxisHandle);
            delete process.env.PRAXIS_URL;
        },
    };
}

describe('praxis relay: run steps', () => {
    test('returns the live runs Praxis lists and the Praxis process that listed them, uncached', async () => {
        const runs = [{
            taskId: 'qa--abc', executor: 'codex', runStartedAt: '2026-12-03T10:00:00.000Z', seq: 4, stepCount: 1,
            steps: [{ id: 's1', seq: 1, kind: 'tool', text: 'Run git diff', status: 'done', started_ms: 1200 }],
        }];
        const epoch = Date.parse('2026-12-03T09:00:00.000Z');
        const relay = await relayTo((res) => res.json({ epoch, runs }));
        try {
            const response = await fetch(`${relay.baseUrl}/api/praxis/run-steps`);
            expect(response.status).toBe(200);
            expect(response.headers.get('cache-control')).toBe('no-store');
            expect(await response.json()).toEqual({ epoch, runs });
            expect(relay.reads()).toBe(1);
        } finally {
            await relay.close();
        }
        // A Praxis that names no process: the list alone.
        const unnamed = await relayTo((res) => res.json({ runs }));
        try {
            const response = await fetch(`${unnamed.baseUrl}/api/praxis/run-steps`);
            expect(await response.json()).toEqual({ runs });
        } finally {
            await unnamed.close();
        }
    });

    test('a malformed answer is a 502 with no partial data, and a Praxis error keeps its status', async () => {
        const malformed = await relayTo((res) => res.json({ runs: 'not a list' }));
        try {
            const response = await fetch(`${malformed.baseUrl}/api/praxis/run-steps`);
            expect(response.status).toBe(502);
            expect(await response.json()).toEqual({ error: 'Run steps are unavailable.' });
        } finally {
            await malformed.close();
        }
        const failed = await relayTo((res) => res.status(500).json({ error: 'boom' }));
        try {
            const response = await fetch(`${failed.baseUrl}/api/praxis/run-steps`);
            expect(response.status).toBe(500);
        } finally {
            await failed.close();
        }
    });
});
