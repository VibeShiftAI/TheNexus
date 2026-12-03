import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { AllowanceTracker } from '../bridge/allowance-tracker.tsx';

/**
 * Task 3959c675: the weekly allowance tracker under the Praxis Core orb, and
 * the Now indicator's removal. The tracker is rendered here from fixture usage
 * state; scripts/allowance-tracker-browser-check.mjs proves the same on the
 * rendered page against the real usage state.
 */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const WEEK_MINUTES = 10_080;

/** Mount the tracker with /api/usage-monitor/state and /api/token-usage answered from the arguments. */
async function mount(usageState, tokenUsage = null) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const target = String(url);
    if (target.includes('/usage-monitor/state')) {
      return usageState === 'down'
        ? new Response('{"error":"unavailable"}', { status: 503 })
        : Response.json(usageState);
    }
    if (target.includes('/token-usage') && tokenUsage) return Response.json(tokenUsage);
    return new Response('{}', { status: 404 });
  };
  const node = document.createElement('div');
  document.body.append(node);
  const root = createRoot(node);
  await act(async () => root.render(React.createElement(AllowanceTracker)));
  // The shared polls resolve their first read across a few microtask turns.
  for (let i = 0; i < 5; i++) await act(async () => { await new Promise((r) => setImmediate(r)); });
  const tracker = node.querySelector('.allowance-tracker');
  const provider = (id) => tracker.querySelector(`[data-provider="${id}"]`);
  const text = (el, selector) => el.querySelector(selector)?.textContent ?? null;
  return {
    tracker, provider, text,
    window: (id, key) => provider(id).querySelector(`[data-window="${key}"]`),
    dispose: async () => { await act(async () => root.unmount()); node.remove(); globalThis.fetch = originalFetch; },
  };
}

function usageState(now) {
  const weekly = (extra) => ({ ts: now - 20_000, windowMinutes: WEEK_MINUTES, ...extra });
  return { generatedAt: now, recentDecisions: [], families: {
    claude: { meterStatus: 'reported', lastObservedAt: now - 20_000, rateLimits: [
      weekly({ windowId: 'seven_day', windowLabel: 'weekly', usedPercent: 80, resetsAt: now + 3.5 * DAY }),
      weekly({ windowId: 'seven_day_fable', windowLabel: 'fable weekly', usedPercent: 112.4, resetsAt: now + 3.5 * DAY }),
    ] },
    codex: { meterStatus: 'reported', lastObservedAt: now - 5 * HOUR, rateLimits: [
      { ts: now - 5 * HOUR, windowMinutes: WEEK_MINUTES, usedPercent: 16, resetsAt: now + 1.75 * DAY, planType: 'pro' },
    ] },
    antigravity: { meterStatus: 'reported', lastObservedAt: now - 20_000, rateLimits: [
      weekly({ windowId: '3p-weekly', windowLabel: 'Claude and GPT models weekly', usedPercent: 0, resetsAt: null }),
      { ts: now - 20_000, windowId: 'gemini-5h', windowLabel: 'Gemini Models 5h', windowMinutes: 300, usedPercent: 55, resetsAt: now + 2 * HOUR },
      weekly({ windowId: 'gemini-weekly', windowLabel: 'Gemini Models weekly', usedPercent: 37.91723847389221, resetsAt: now + 6 * DAY }),
    ] },
  } };
}

test('the tracker lists Claude, Codex and Antigravity with used share, week share, time left and pace', async () => {
  const h = await mount(usageState(Date.now()));
  try {
    assert.equal(h.tracker.dataset.state, 'ready');
    assert.deepEqual([...h.tracker.querySelectorAll('[data-provider]')].map((p) => p.dataset.provider), ['claude', 'codex', 'antigravity']);
    assert.deepEqual([...h.tracker.querySelectorAll('.allowance-provider-name')].map((n) => n.textContent), ['Claude', 'Codex', 'Antigravity']);

    const claude = h.window('claude', 'seven_day');
    assert.equal(h.text(claude, '.allowance-used'), '80% used');
    assert.equal(h.text(claude, '.allowance-elapsed'), '50% of week');
    assert.match(h.text(claude, '.allowance-left'), /^3d 1[12]h left$/);
    assert.equal(h.text(claude, '.allowance-pace'), '30 pts over pace');
    assert.equal(claude.dataset.pace, 'over');
    assert.equal(claude.dataset.stale, 'false');
    assert.equal(h.text(claude, '.allowance-stale'), null);
    // The bar: filled to the used share, ticked at the elapsed share.
    assert.equal(claude.querySelector('.allowance-fill').style.width, '80%');
    assert.match(claude.querySelector('.allowance-tick').style.left, /^50(\.0\d*)?%$/);
    const meter = claude.querySelector('[role="meter"]');
    assert.equal(meter.getAttribute('aria-valuenow'), '80');
    assert.match(meter.getAttribute('aria-valuetext'), /80% used, 50% of week elapsed, resets .+, 30 pts over pace/);

    // Every weekly window, the main one first; the 5-hour window is not one.
    assert.deepEqual([...h.provider('claude').querySelectorAll('[data-window]')].map((w) => w.dataset.window), ['seven_day', 'seven_day_fable']);
    assert.deepEqual([...h.provider('antigravity').querySelectorAll('[data-window]')].map((w) => w.dataset.window), ['gemini-weekly', '3p-weekly']);
    assert.equal(h.text(h.window('antigravity', 'gemini-weekly'), '.allowance-used'), '37.9% used');
  } finally { await h.dispose(); }
});

test('use past 100% keeps the provider figure and a full bar', async () => {
  const h = await mount(usageState(Date.now()));
  try {
    const fable = h.window('claude', 'seven_day_fable');
    assert.equal(h.text(fable, '.allowance-used'), '112.4% used');
    assert.equal(fable.querySelector('.allowance-fill').style.width, '100%');
    assert.equal(fable.dataset.spent, 'true');
    assert.equal(fable.querySelector('[role="meter"]').getAttribute('aria-valuemax'), '112.4');
  } finally { await h.dispose(); }
});

test('a reading older than one percent of the week is marked stale, with its age', async () => {
  const h = await mount(usageState(Date.now()));
  try {
    const codex = h.window('codex', String(WEEK_MINUTES));
    assert.equal(codex.dataset.stale, 'true');
    assert.equal(h.text(codex, '.allowance-stale'), 'stale · read 5h 0m ago');
    // The last figure stays visible beside the mark.
    assert.equal(h.text(codex, '.allowance-used'), '16% used');
    assert.match(codex.querySelector('[role="meter"]').getAttribute('aria-valuetext'), /stale: read 5h 0m ago/);
  } finally { await h.dispose(); }
});

test('a window with no reported reset time shows no week share, no time left and no pace', async () => {
  const h = await mount(usageState(Date.now()));
  try {
    const w = h.window('antigravity', '3p-weekly');
    assert.equal(h.text(w, '.allowance-used'), '0% used');
    assert.equal(h.text(w, '.allowance-unknown'), 'reset time not reported');
    assert.equal(h.text(w, '.allowance-pace'), 'pace unknown');
    assert.equal(w.dataset.pace, 'unknown');
    assert.equal(w.querySelector('.allowance-elapsed'), null);
    assert.equal(w.querySelector('.allowance-left'), null);
    assert.equal(w.querySelector('.allowance-tick'), null);
    assert.doesNotMatch(w.textContent, /\bleft\b|of week/);
  } finally { await h.dispose(); }
});

test('a reading whose reset time has passed is not shown as current use', async () => {
  const now = Date.now();
  const state = usageState(now);
  state.families.codex.rateLimits = [{ ts: now - 3 * HOUR, windowMinutes: WEEK_MINUTES, usedPercent: 91, resetsAt: now - 10 * 60_000 }];
  const h = await mount(state);
  try {
    const w = h.window('codex', String(WEEK_MINUTES));
    assert.equal(w.dataset.expired, 'true');
    assert.equal(w.querySelector('.allowance-used'), null);
    assert.equal(w.querySelector('.allowance-fill'), null);
    assert.equal(w.querySelector('[role="meter"]'), null);
    assert.match(w.textContent, /window reset/);
    assert.match(w.textContent, /Awaiting a reading for the new week/);
    assert.doesNotMatch(w.textContent, /\d\s*%/);
  } finally { await h.dispose(); }
});

test('a provider with no weekly meter reads as unreported, never 0%', async () => {
  const now = Date.now();
  const h = await mount({ generatedAt: now, recentDecisions: [], families: {
    // No Claude family at all; Codex has only a 5-hour window; Antigravity reports no meter.
    codex: { meterStatus: 'reported', lastObservedAt: now, rateLimits: [{ ts: now, windowMinutes: 300, usedPercent: 12, resetsAt: now + 2 * HOUR }] },
    antigravity: { meterStatus: 'no_meter', lastObservedAt: now - 30_000, rateLimits: [] },
  } });
  try {
    for (const id of ['claude', 'codex', 'antigravity']) {
      const p = h.provider(id);
      assert.equal(p.dataset.meter, 'unreported', id);
      assert.equal(p.querySelectorAll('[data-window]').length, 0, id);
      assert.match(h.text(p, '.allowance-note'), /^No weekly meter reported/, id);
      assert.ok(p.querySelector('.allowance-track-empty'), id);
      assert.equal(p.querySelector('.allowance-fill'), null, id);
      assert.doesNotMatch(p.textContent, /\d\s*%/, id);
    }
    assert.match(h.text(h.provider('antigravity'), '.allowance-note'), /provider last heard from at /);
  } finally { await h.dispose(); }
});

test('with usage state unreachable every provider reads unknown, with no figure', async () => {
  const h = await mount('down');
  try {
    assert.equal(h.tracker.dataset.state, 'unavailable');
    assert.equal(h.tracker.dataset.asOf, undefined);
    assert.equal(h.tracker.querySelectorAll('[data-provider]').length, 3);
    for (const p of h.tracker.querySelectorAll('[data-provider]')) {
      assert.equal(p.dataset.meter, 'unknown');
      assert.equal(h.text(p, '.allowance-note'), 'Unknown: usage state is unreachable');
    }
    assert.doesNotMatch(h.tracker.textContent, /\d\s*%|as of/);
  } finally { await h.dispose(); }
});

test('token counts beside the meters are labelled measured or estimated, and are never an allotment', async () => {
  const now = Date.now();
  const day = { date: '2026-12-03', claudeCode: 4_991_442, codex: 17_435_064, local: 0, cloud: 0, total: 22_426_506 };
  const usage = (antigravity) => ({ today: day, record: { date: day.date, total: day.total }, days: [day], antigravity, windowDays: 30, computedAt: new Date(now).toISOString() });
  let h = await mount(usageState(now), usage({ today: 340_000, estimated: true }));
  try {
    assert.equal(h.text(h.provider('claude'), '.allowance-measured'), '5.0M measured today');
    assert.equal(h.text(h.provider('codex'), '.allowance-measured'), '17.4M measured today');
    // Antigravity has no token signal: its figure is an estimate and says so.
    assert.equal(h.text(h.provider('antigravity'), '.allowance-measured'), '~340k estimated today');
    assert.doesNotMatch(h.tracker.textContent, /tokens (left|remaining)|allotment|\bcap\b/i);
  } finally { await h.dispose(); }
  // No Antigravity activity today: no figure, not a zero.
  h = await mount(usageState(now), usage(null));
  try {
    assert.equal(h.provider('antigravity').querySelector('.allowance-measured'), null);
  } finally { await h.dispose(); }
  // Token usage not loaded: no figures at all.
  h = await mount(usageState(now));
  try {
    assert.equal(h.tracker.querySelector('.allowance-measured'), null);
  } finally { await h.dispose(); }
});

// PraxisCore pulls in a dozen live hooks, so the panel's own wiring is read
// from source (as main-viewer-without-crew.test.ts does); the browser check
// proves it on the rendered page.
const read = (file) => fs.readFileSync(path.join(process.cwd(), file), 'utf-8');

test('the Praxis Core panel has no Now strip and no state readout under the orb', () => {
  const core = read('src/components/bridge/praxis-core.tsx');
  assert.equal(fs.existsSync(path.join(process.cwd(), 'src/components/bridge/now-strip.tsx')), false, 'the Now strip component is gone');
  assert.doesNotMatch(core, /NowStrip|now-strip|headerCenter/);
  assert.doesNotMatch(core, /praxis-core-label|praxis-core-summary/);
  assert.doesNotMatch(read('src/components/bridge/hud.tsx'), /headerCenter/, 'the header slot only the Now strip used is gone');
  assert.doesNotMatch(read('src/app/globals.css'), /praxis-core-label|praxis-core-summary/);
  // The tracker comes straight after the orb button.
  assert.match(core, /<CoreCanvas state=\{core\} size=\{150\} \/><\/button>\s*<AllowanceTracker \/>/);
});

test("the orb's state stays in its accessible name and in the activity modal", () => {
  const core = read('src/components/bridge/praxis-core.tsx');
  assert.match(core, /aria-label=\{`Praxis core status: \$\{core\.label\}\. \$\{coreDetail\}\. Inspect core activity\.`\}/);
  // The state line is the first thing inside the activity modal.
  assert.match(core, /<HudModal title="Praxis core activity" onClose=\{\(\) => setActivityOpen\(false\)\} wide><p [^>]*data-core-state=\{core\.label\}>.*\{core\.label\}<\/span> · \{coreDetail\}<\/p>/);
});

test('the tracker bars stop easing under prefers-reduced-motion', () => {
  const css = read('src/app/globals.css');
  assert.match(css, /\.allowance-fill \{[^}]*transition: width/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{ \.allowance-fill, \.allowance-tick \{ transition: none; \} \}/);
});
