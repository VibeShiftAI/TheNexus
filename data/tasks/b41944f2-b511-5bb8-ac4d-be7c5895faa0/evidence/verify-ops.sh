#!/bin/sh
# Run from the Praxis checkout beside TheNexus after building dashboard/.next-verify.
# NODE_PATH can point at playwright-core. CHECK_CHROME can select a Chromium executable.
set -eu
env -i PATH="$PATH" HOME="$HOME" NODE_PATH="${NODE_PATH:-}" CHECK_CHROME="${CHECK_CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}" PRAXIS_LOCAL_LANE_MODE=overnight node --import tsx --input-type=module - <<'NODE'
import './tests/bootstrap.ts';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const assert = require('node:assert/strict');
const path = require('node:path');
const { once } = require('node:events');
const { chromium } = require('playwright-core');
import { localLlmWorkSnapshot } from './src/local-llm/work-snapshot.ts';
const { createLocalModelWorkReader } = require('../TheNexus/server/services/local-model-work.js');
const queueRouter = require('../TheNexus/server/routes/local-queue.js');
const express = require('express');
const build = path.resolve('../TheNexus/dashboard/.next-verify');
const prefix = '0123456789'.repeat(20);
const stamp = '2026-11-27T17:00:00.000Z';
const queue = { worker: { paused: false, updatedAt: stamp }, jobs: [{
  id: 'leaf', type: 'ingest_item', status: 'queued', attempts: 1, maxAttempts: 3,
  priority: 5, createdAt: stamp, updatedAt: stamp, payload: { run_id: 'daytime', prompt: prefix + ' extra' }
}] };
(async () => {
  const app = express();
  const snapshot = localLlmWorkSnapshot(queue, { now: new Date(stamp) });
  const readWork = createLocalModelWorkReader({ readQueue: async () => snapshot,
    exec: async () => ({ stdout: '[]' }), readEvidence: async () => ({ available: true, batch: null }) });
  app.use('/api/local-queue', queueRouter({ readWork }));
  app.use('/_next/static', express.static(path.join(build, 'static')));
  app.get('/ops', (_req, res) => res.sendFile('ops.html', { root: path.join(build, 'server/app') }));
  app.use((_req, res) => res.sendStatus(503));
  const server = app.listen(0, '127.0.0.1');
  let browser;
  try {
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + server.address().port;
    browser = await chromium.launch({ executablePath: process.env.CHECK_CHROME });
    const page = await browser.newPage();
    await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    const response = page.waitForResponse(r => new URL(r.url()).pathname === '/api/local-queue/work');
    await page.goto(origin + '/ops');
    const { background } = await (await response).json();
    const reason = background.runs[0].waitReason;
    assert.equal(background.nextLocalRunId, 'ingest_item:daytime');
    assert.match(reason, /worker.*off the local model/i);
    assert.equal(background.jobs[0].payload.prompt, prefix + ' extra');
    await page.getByText(reason, { exact: false }).first().waitFor();
    const label = await page.locator('[data-job-id="leaf"] p').first().innerText();
    assert.ok(label.endsWith('Prompt · ' + prefix + '…'));
    console.log('Chrome ' + browser.version() + ' /ops, GET /api/local-queue/work');
    console.log('Next worker claim: ' + background.nextLocalRunId);
    console.log('Rendered reason: ' + reason);
    console.log('Rendered prompt: 200 characters plus ellipsis. API retained all ' + background.jobs[0].payload.prompt.length + ' characters.');
  } finally {
    if (browser) await browser.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
NODE
