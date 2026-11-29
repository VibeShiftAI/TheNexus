// Foreground, isolated browser check. The terminal, operator relay, Praxis HTTP
// route and turn scheduler are real. A held CLI fixture makes queue order observable.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomBytes } from 'node:crypto';
import { build } from 'esbuild';

const dashboard = fileURLToPath(new URL('../', import.meta.url));
const praxis = path.resolve(process.env.CHECK_PRAXIS_REPO || path.join(dashboard, '../../Praxis'));
const load = (file) => import(pathToFileURL(path.join(praxis, file)).href);
await load('tests/bootstrap.ts');
const { createChatRouter } = await load('src/routes/chat.ts');
const cli = await load('src/chat-cli-session.ts');
const { configureOperatorProvenanceForTests } = await load('src/operator-provenance.ts');
const require = createRequire(path.join(dashboard, '../package.json'));
const express = require('express');
const access = require('./server/__tests__/helpers/operator-access');
const restoreAccess = access.configure();
const key = randomBytes(32).toString('hex');
process.env.PRAXIS_OPERATOR_KEY = key;
configureOperatorProvenanceForTests({ key });
const stops = [];
const prompts = [];
cli.resetChatSessionForTests(null);
cli.configureChatCliSpawnForTests(async opts => {
    const text = opts.stdinText.split('\n\n').at(-1);
    prompts.push(text);
    if (text.startsWith('Start reading')) {
        opts.onLine(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Reading so far.' }] } }));
        await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(Error('Browser did not interrupt')), 20_000);
            opts.onInterruptible(async () => { clearTimeout(timer); stops.push(text); resolve(); return true; });
        });
        return { exitCode: 1, timedOut: false, output: '' };
    }
    opts.onLine(JSON.stringify({ type: 'result', result: 'Answer to ' + text }));
    return { exitCode: 0, timedOut: false, output: '' };
});
const app = express(); app.use(express.json());
app.use(createChatRouter({ isLoopbackRequest: () => true }));
const rows = new Map();
const db = {
    getChatConversations: async () => [{ id: 'test-conversation', mode: 'praxis' }],
    getChatMessageById: async id => rows.get(id),
    saveChatMessage: async row => {
        if (rows.has(row.id)) return null;
        const saved = { ...row, created_at: new Date().toISOString() }; rows.set(row.id, saved); return saved;
    },
};
const posts = [];
app.use('/api/ai/chat', (req, _res, next) => {
    if (req.method === 'POST') posts.push(req.body);
    // Stand in for the authenticating edge, with a locally generated test JWT.
    req.headers['cf-access-jwt-assertion'] = access.token();
    next();
}, require('./server/routes/ai-chat')({ db }));
const directory = await mkdtemp(path.join(tmpdir(), 'interrupt-browser-'));
const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
const origin = 'http://127.0.0.1:' + server.address().port;
process.env.PRAXIS_URL = origin;
const hostFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => String(url).startsWith(origin + '/') ? hostFetch(url, init)
    : Response.json(String(url).includes('/cdn-cgi/access/certs') ? access.jwks
        : String(url).includes('/chat-backend') ? { backend: 'claude-code' } : { claudeModel: 'haiku' });

let chrome;
try {
    // Reuse the dashboard's isolated navigation, socket and history fixtures.
    // The composer, transcript, uploads, stream reader and HTTP sends use production modules.
    const stubs = path.join(dashboard, 'test/stubs');
    const bundle = await build({ absWorkingDir: dashboard, bundle: true, write: false, jsx: 'automatic',
        stdin: { resolveDir: dashboard, contents: `import React from 'react'; import {createRoot} from 'react-dom/client';
            import {AITerminal} from './src/components/ai-terminal'; createRoot(document.getElementById('root')).render(React.createElement(AITerminal,{mode:'inline'}));` },
        alias: { '@/components/cortex-provider': path.join(stubs, 'cortex-provider.mjs'), '@/lib/active-client': path.join(stubs, 'active-client.mjs'),
            'next/navigation': path.join(stubs, 'next-navigation.mjs'), 'next/link': path.join(stubs, 'next-link.mjs'),
            'socket.io-client': path.join(stubs, 'socket-io-client.mjs'), 'mermaid': path.join(stubs, 'mermaid.mjs') },
        define: { 'process.env.NODE_ENV': '"production"', 'process.env': '{}' },
    });
    // Compile the same Tailwind styles as the dashboard so hit tests exercise phone layout.
    const dashboardRequire = createRequire(path.join(dashboard, 'package.json'));
    const stylesheet = path.join(dashboard, 'src/app/globals.css');
    const css = await dashboardRequire('postcss')([dashboardRequire('@tailwindcss/postcss')({base: dashboard})])
        .process(await readFile(stylesheet, 'utf8'), { from: stylesheet });
    app.get('/', (_req, res) => res.send('<meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/chat.css"><div id="root" style="height:90vh"></div><script src="/terminal.js"></script>'));
    app.get('/chat.css', (_req, res) => res.type('css').send(css.css));
    app.get('/terminal.js', (_req, res) => res.type('js').send(bundle.outputFiles[0].text));

    chrome = spawn(process.env.CHECK_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        ['--headless=new', '--disable-gpu', '--no-first-run', '--remote-debugging-pipe', '--disable-background-networking', '--user-data-dir=' + directory, 'about:blank'],
        { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
    const calls = new Map(); let id = 0, buffer = '';
    chrome.stdio[4].setEncoding('utf8').on('data', chunk => {
        const lines = (buffer + chunk).split('\0'); buffer = lines.pop();
        for (const line of lines) { const frame = JSON.parse(line); calls.get(frame.id)?.(frame); calls.delete(frame.id); }
    });
    const cdp = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
        const requestId = ++id;
        const timer = setTimeout(() => reject(Error('Browser timed out: ' + method)), 25_000);
        calls.set(requestId, frame => { clearTimeout(timer); frame.error ? reject(Error(frame.error.message)) : resolve(frame.result); });
        chrome.stdio[3].write(JSON.stringify({ id: requestId, method, params, sessionId }) + '\0');
    });
    for (const [width, height, mobile] of [[1440, 900, false], [390, 844, true]]) {
        const { targetId } = await cdp('Target.createTarget', { url: 'about:blank' });
        const { sessionId } = await cdp('Target.attachToTarget', { targetId, flatten: true });
        const tab = (method, params = {}) => cdp(method, params, sessionId);
        await tab('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
        if (mobile) await tab('Emulation.setTouchEmulationEnabled', { enabled: true });
        await tab('Page.navigate', { url: origin });
        const js = async expr => {
            const { result, exceptionDetails } = await tab('Runtime.evaluate', { expression: expr, returnByValue: true });
            if (exceptionDetails) throw Error(exceptionDetails.exception?.description || exceptionDetails.text);
            return result.value;
        };
        const wait = async expr => { const end = Date.now() + 10_000; while (!await js("Boolean(" + expr + ")")) {
            if (Date.now() > end) throw Error('Page did not reach ' + expr + ': ' + await js('document.body.innerText'));
            await new Promise(resolve => setTimeout(resolve, 50));
        } };
        const button = label => `document.querySelector('button[aria-label="${label}"]')`;
        const click = async selector => {
            await wait(selector);
            const point = await js(`(()=>{const b=${selector}, r=b.getBoundingClientRect(), x=r.x+r.width/2,y=r.y+r.height/2;
                return { x,y, inside:x>=0 && x<innerWidth && b.contains(document.elementFromPoint(x,y)) };})()`);
            assert.ok(point.inside, 'control must be visible and hit-testable');
            if (mobile) {
                await tab('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: point.x, y: point.y }] });
                await tab('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
            } else {
                await tab('Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount: 1 });
                await tab('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: 1 });
            }
        };
        const type = async text => { await js("document.querySelector('textarea').focus()"); await tab('Input.insertText', {text}); };
        await wait("document.querySelector('textarea')");
        assert.ok(!await js('Boolean(' + button('Interrupt reply') + ')'));
        const offset = posts.length;
        await type('Start reading ' + width); await click(button('Send message'));
        await wait(button('Interrupt reply'));
        await type('Queued ' + width); await click(button('Send message'));
        await click(button('Interrupt reply')); await type('Redirect ' + width); await click(button('Send interrupt instructions'));
        await wait(`document.body.innerText.includes('Answer to Queued ${width}')`);
        assert.equal(posts[offset + 1].interruptTurnId, undefined);
        assert.equal(posts[offset + 2].interruptTurnId, posts[offset].clientMessageId);
        assert.deepEqual(prompts.slice(-3), ['Start reading ' + width, 'Redirect ' + width, 'Queued ' + width]);
        assert.match(await js('document.body.innerText'), /Interrupted by you/);
        assert.match(rows.get(posts[offset].clientMessageId + ':reply').content, /Reading so far\./);
        assert.equal(rows.get(posts[offset + 2].clientMessageId).metadata.interruptTurnId, posts[offset].clientMessageId);
        console.log(`${width}×${height} — ${mobile ? 'tapped' : 'clicked'} Send and Interrupt, signed correction answered first, user instruction and stopped reply archived.`);
        await cdp('Target.closeTarget', { targetId });
    }
    assert.equal(stops.length, 2);
} finally {
    if (chrome && chrome.exitCode === null) { const exited = once(chrome, 'exit'); chrome.kill(); await exited; }
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
    globalThis.fetch = hostFetch; restoreAccess(); await rm(directory, { recursive: true, force: true, maxRetries: 3 });
}
