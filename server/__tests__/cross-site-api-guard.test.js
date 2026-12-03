// The API refuses cross-site requests before any route runs, except a top-level link and a document's own
// content (task a2bbf765). A reviewed HTML document in the preview frame has an opaque origin, so everything it
// sends carries Sec-Fetch-Site: cross-site; these are the requests it can still make once its CSP has refused
// fetch, XHR, beacons, sockets and forms.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const express = require('express');
const { createCrossSiteApiGuard, refusesCrossSiteApiRequest } = require('../middleware/cross-site-api-guard');

let server;
let reached;
beforeAll(async () => {
    const app = express();
    app.use('/api', createCrossSiteApiGuard());
    const hit = name => (req, res) => { reached.push(`${req.method} ${name}`); res.json({ ok: true }); };
    app.get('/api/tasks', hit('tasks'));
    app.post('/api/tasks', hit('tasks'));
    app.get('/api/documents/:id/raw', hit('raw'));
    app.get('/api/documents/:id/assets/:key', hit('asset'));
    app.post('/api/documents/:id/assets/:key', hit('asset'));
    app.get('/api/documents/:id/comments', hit('comments'));
    server = http.createServer(app);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
});
afterAll(() => new Promise(resolve => server.close(resolve)));
beforeEach(() => { reached = []; });

/** One request with exactly these headers (node's http client adds no Fetch Metadata of its own). */
function send(method, url, headers = {}) {
    return new Promise((resolve, reject) => {
        const request = http.request({ host: '127.0.0.1', port: server.address().port, path: url, method, headers }, response => {
            let body = '';
            response.on('data', chunk => { body += chunk; });
            response.on('end', () => resolve({ status: response.statusCode, body: body ? JSON.parse(body) : null }));
        });
        request.on('error', reject);
        request.end();
    });
}
const crossSite = (dest, extra = {}) => ({ 'sec-fetch-site': 'cross-site', 'sec-fetch-dest': dest, ...extra });

test('what a sandboxed preview document can still send is refused before any route runs', async () => {
    const refused = [
        ['GET', '/api/tasks', crossSite('image')], // <img src="/api/tasks">
        ['GET', '/api/tasks', crossSite('iframe', { 'sec-fetch-mode': 'navigate' })], // location = "/api/tasks" in its frame
        ['GET', '/api/tasks', crossSite('script')],
        ['GET', '/api/tasks', crossSite('style')],
        ['GET', '/api/tasks', crossSite('empty', { origin: 'null' })],
        ['POST', '/api/tasks', crossSite('iframe', { origin: 'null', 'sec-fetch-mode': 'navigate' })], // a form, were CSP to allow it
        ['POST', '/api/tasks', crossSite('document', { origin: 'https://elsewhere.example' })], // another site's top-level form
        ['GET', '/api/documents/d/comments', crossSite('iframe')],
        ['POST', '/api/documents/d/assets/primary', crossSite('empty', { origin: 'null' })],
        ['GET', '/api/documents/d/assets/primary/extra', crossSite('image')],
        ['GET', '/api/Documents/d/raw', crossSite('iframe')], // the exception is matched exactly; anything else fails closed
    ];
    for (const [method, url, headers] of refused) {
        const response = await send(method, url, headers);
        expect({ method, url, dest: headers['sec-fetch-dest'], status: response.status, body: response.body })
            .toEqual({ method, url, dest: headers['sec-fetch-dest'], status: 403, body: { error: 'Same-origin requests only', code: 'cross_site' } });
    }
    expect(reached).toEqual([]);
});

test('a link followed in its own tab and a document loading its own content keep working cross-site', async () => {
    expect((await send('GET', '/api/documents/d/raw?revision=r', crossSite('document', { 'sec-fetch-mode': 'navigate' }))).status).toBe(200);
    expect((await send('GET', '/api/tasks', crossSite('document', { 'sec-fetch-mode': 'navigate' }))).status).toBe(200);
    expect((await send('GET', '/api/documents/d/assets/primary?revision=r', crossSite('image'))).status).toBe(200);
    expect((await send('GET', '/api/documents/d/assets/member-2', crossSite('iframe'))).status).toBe(200);
    expect((await send('GET', '/api/documents/d/raw/', crossSite('iframe'))).status).toBe(200);
    expect((await send('HEAD', '/api/documents/d/assets/primary', crossSite('video'))).status).toBe(200);
    expect(reached).toEqual(['GET raw', 'GET tasks', 'GET asset', 'GET asset', 'GET raw', 'HEAD asset']);
});

test('same-origin, same-site and unlabelled requests are untouched', async () => {
    for (const site of ['same-origin', 'same-site', 'none', undefined]) {
        const headers = site ? { 'sec-fetch-site': site, 'sec-fetch-dest': 'empty' } : {};
        expect((await send('GET', '/api/tasks', headers)).status).toBe(200);
        expect((await send('POST', '/api/tasks', headers)).status).toBe(200);
    }
    expect(reached).toHaveLength(8);
    expect(refusesCrossSiteApiRequest({ method: 'GET', path: '/tasks', site: 'same-site', dest: 'image' })).toBe(false);
    expect(refusesCrossSiteApiRequest({ method: 'GET', path: '/tasks', site: 'cross-site', dest: 'image' })).toBe(true);
});

test('server.js mounts the guard on /api ahead of authentication and every route', () => {
    const source = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');
    const mount = source.indexOf("app.use('/api', createCrossSiteApiGuard());");
    expect(mount).toBeGreaterThan(0);
    expect(source).toContain("const { createCrossSiteApiGuard } = require('./middleware/cross-site-api-guard');");
    const firstApiUse = source.search(/app\.use\('\/api[/']/);
    expect(firstApiUse).toBeLessThan(mount); // only the rate limiter, on '/api', comes first
    expect(source.slice(firstApiUse, mount)).not.toMatch(/app\.use\('\/api\//);
    expect(mount).toBeLessThan(source.indexOf('function authenticate(req, res, next)'));
});
