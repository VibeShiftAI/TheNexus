const express = require('express');
const { createHmac } = require('node:crypto');
const createApiRateLimit = require('../middleware/api-rate-limit');
const createHealthRouter = require('../routes/health');

const key = 'test-runtime-key'.repeat(3);
const proof = createHmac('sha256', key).update('nexus:request-allowance:v1').digest('hex');
const runtime = { 'x-nexus-runtime-traffic': proof };
const bearer = { authorization: `Bearer ${key}` };
const browser = { 'user-agent': 'Mozilla/5.0' };

let server;
let log;
let previousKey;
beforeEach(async () => {
    previousKey = process.env.NEXUS_STAKEHOLDER_RUNTIME_KEY;
    process.env.NEXUS_STAKEHOLDER_RUNTIME_KEY = key;
    log = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const app = express();
    app.use('/api', createApiRateLimit(1));
    app.use('/api/health', createHealthRouter());
    app.get('/api/tasks', (_req, res) => res.json([]));
    server = await new Promise(resolve => {
        const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
    });
});

afterEach(async () => {
    await new Promise(resolve => server.close(resolve));
    if (previousKey === undefined) delete process.env.NEXUS_STAKEHOLDER_RUNTIME_KEY;
    else process.env.NEXUS_STAKEHOLDER_RUNTIME_KEY = previousKey;
    log.mockRestore();
});

function get(route, headers) {
    return fetch(`http://127.0.0.1:${server.address().port}${route}?private=omit`, { headers });
}

async function expectRefusal(route, headers, caller, lane) {
    const response = await get(route, headers);
    expect(response.status).toBe(429);
    expect(Number(response.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(response.headers.get('x-nexus-allowance')).toBe(lane);
    expect(log).toHaveBeenLastCalledWith('[ApiRateLimit]', {
        caller, method: 'GET', route, lane, reason: 'window_exhausted',
    });
    expect(JSON.stringify(log.mock.calls)).not.toContain('private=omit');
}

describe.each([
    ['health', '/api/health', '/api/tasks'],
    ['general', '/api/tasks', '/api/health'],
])('%s allowance', (lane, route, otherRoute) => {
    test('browser exhaustion leaves room for a verified local runtime request', async () => {
        expect((await get(route, browser)).status).toBe(200);
        await expectRefusal(route, browser, 'browser', lane);
        expect((await get(route, { 'x-nexus-runtime-traffic': 'invalid' })).status).toBe(429);
        expect((await get(route, runtime)).status).toBe(200);
        expect((await get(otherRoute, browser)).status).toBe(200);
    });

    test('runtime exhaustion leaves room for a browser request and the other runtime route', async () => {
        expect((await get(route, bearer)).status).toBe(200);
        await expectRefusal(route, runtime, 'praxis-runtime', lane);
        expect((await get(route, browser)).status).toBe(200);
        expect((await get(otherRoute, runtime)).status).toBe(200);
    });
});
