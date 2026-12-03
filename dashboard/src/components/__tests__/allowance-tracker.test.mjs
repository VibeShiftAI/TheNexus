import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { AllowanceTracker } from '../bridge/allowance-tracker.tsx';

/**
 * The weekly allowance tracker under the Praxis Core orb (task 3959c675),
 * redrawn as three dials (task 585afa5a): per provider, an arc per weekly
 * window with a pin at the share of the week elapsed, and the words in a
 * detail that shows on hover and focus. The tracker is rendered here from
 * fixture usage state; scripts/allowance-tracker-browser-check.mjs proves the
 * same on the rendered page against the real usage state.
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
  const count = (el, selector) => el.querySelectorAll(selector).length;
  return {
    tracker, provider, text, count,
    /** What is on screen at rest for a provider: the dial's face. */
    face: (id) => provider(id).querySelector('.allowance-face'),
    /** The drawn arc of one weekly window. */
    arc: (id, key) => provider(id).querySelector(`.allowance-arc[data-window="${key}"]`),
    /** The words for one weekly window, in the hover and focus detail. */
    window: (id, key) => provider(id).querySelector(`.allowance-window[data-window="${key}"]`),
    /**
     * The elements a provider's dial names in aria-describedby, in order. Each
     * must exist, once, inside that dial. (What a browser computes from them is
     * read from its accessibility tree in the browser check.)
     */
    describedBy: (id) => {
      const dial = provider(id).querySelector('.allowance-dial');
      return (dial.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean).map((ref) => {
        const matches = [...document.querySelectorAll('[id]')].filter((el) => el.id === ref);
        assert.equal(matches.length, 1, `${id}: exactly one element has the id ${ref}`);
        assert.ok(dial.contains(matches[0]), `${id}: ${ref} is inside the dial`);
        return matches[0];
      });
    },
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

test('the tracker draws a dial each for Claude, Codex and Antigravity, with the used share and the week share on one arc', async () => {
  const h = await mount(usageState(Date.now()));
  try {
    assert.equal(h.tracker.dataset.state, 'ready');
    assert.deepEqual([...h.tracker.querySelectorAll('[data-provider]')].map((p) => p.dataset.provider), ['claude', 'codex', 'antigravity']);
    assert.deepEqual([...h.tracker.querySelectorAll('.allowance-provider-name')].map((n) => n.textContent), ['Claude', 'Codex', 'Antigravity']);
    for (const id of ['claude', 'codex', 'antigravity']) {
      assert.equal(h.count(h.provider(id), '.allowance-gauge > svg'), 1, `${id} is drawn`);
      assert.equal(h.count(h.provider(id), '.allowance-nameplate .allowance-logo [data-logo]'), 1, `${id} carries its vendor mark beside its name`);
      // A dial face: a graduation at every tenth of the scale, longer at the ends and the half, one needle and one hub.
      assert.equal(h.count(h.provider(id), '.allowance-ticks .allowance-tick'), 11, `${id} has its graduations`);
      assert.equal(h.count(h.provider(id), '.allowance-tick[data-major="true"]'), 3, id);
      assert.equal(h.count(h.provider(id), '.allowance-needle'), 1, `${id} has one needle, for its main window`);
      assert.equal(h.count(h.provider(id), '.allowance-hub'), 1, id);
      assert.equal(h.count(h.provider(id), '.allowance-gauge > .allowance-readout > .allowance-figure'), 1, `${id} has its figure in the window at the foot of the dial`);
    }

    // The drawing: the arc is filled to the used share and pinned at the elapsed share, on the same scale.
    const arc = h.arc('claude', 'seven_day');
    assert.equal(arc.dataset.ring, 'lead');
    assert.equal(arc.dataset.pace, 'over');
    assert.equal(arc.dataset.stale, 'false');
    assert.equal(arc.querySelector('.allowance-fill').getAttribute('stroke-dasharray'), '80 100');
    assert.equal(arc.querySelector('.allowance-fill').getAttribute('pathLength'), '100');
    assert.equal(arc.querySelector('.allowance-fill').getAttribute('d'), arc.querySelector('.allowance-track').getAttribute('d'), 'the fill runs along the track');
    const pin = arc.querySelector('.allowance-pin');
    assert.ok(Math.abs(Number(pin.dataset.elapsed) - 50) < 0.01);
    // Half way round a 270 degree scale that starts at 135 degrees.
    assert.match(pin.getAttribute('style'), /rotate\(270\.0\ddeg\)/);
    assert.equal(h.count(pin, '.allowance-pin-head'), 1);
    // The needle points at the used share on that same scale: 80% of 270 degrees on from 135.
    const needle = h.provider('claude').querySelector('.allowance-needle');
    assert.equal(needle.dataset.used, '80');
    assert.equal(needle.dataset.stale, 'false');
    assert.match(needle.getAttribute('style'), /rotate\(351\.0\ddeg\)/);
    assert.equal(h.count(needle, 'polygon.allowance-needle-hand'), 1);
    // Antigravity's needle reads its main (Gemini) window; a further window has an arc and a pin, never a needle.
    assert.match(h.provider('antigravity').querySelector('.allowance-needle').getAttribute('style'), /rotate\(237\.3\ddeg\)/);
    assert.equal(h.count(h.arc('claude', 'seven_day_fable'), '.allowance-needle'), 0);

    // The words, in the detail.
    const claude = h.window('claude', 'seven_day');
    assert.equal(h.text(claude, '.allowance-used'), '80% used');
    assert.equal(h.text(claude, '.allowance-elapsed'), '50% of week');
    assert.match(h.text(claude, '.allowance-left'), /^3d 1[12]h left$/);
    assert.equal(h.text(claude, '.allowance-pace'), '30 pts over pace');
    assert.match(h.text(claude, '.allowance-reset'), /^Resets \S+/);
    assert.equal(claude.dataset.pace, 'over');
    assert.equal(claude.dataset.stale, 'false');
    assert.equal(h.text(claude, '.allowance-stale'), null);
    assert.equal(claude.getAttribute('role'), 'meter');
    assert.equal(claude.getAttribute('aria-label'), 'Claude weekly allowance used');
    assert.equal(claude.getAttribute('aria-valuenow'), '80');
    assert.match(claude.getAttribute('aria-valuetext'), /^80% used, 50% of week, 30 pts over pace, resets .+, 3d 1[12]h left$/);
    // Figures and labels only: label, used share, week share, pace, reset moment, time left.
    assert.deepEqual([...claude.children].map((el) => el.className), ['allowance-label', 'allowance-used', 'allowance-elapsed', 'allowance-pace', 'allowance-reset', 'allowance-left']);

    // Every weekly window, the main one first; the 5-hour window is not one. Each has its arc and its words.
    for (const [id, keys] of [['claude', ['seven_day', 'seven_day_fable']], ['codex', [String(WEEK_MINUTES)]], ['antigravity', ['gemini-weekly', '3p-weekly']]]) {
      assert.deepEqual([...h.provider(id).querySelectorAll('.allowance-window')].map((w) => w.dataset.window), keys, id);
      assert.deepEqual([...h.provider(id).querySelectorAll('.allowance-arc')].map((w) => w.dataset.window), keys, id);
      assert.deepEqual([...h.provider(id).querySelectorAll('.allowance-arc')].map((w) => w.dataset.ring), keys.map((_, i) => (i ? 'inner' : 'lead')), id);
    }
    // The provider's long figure is given to one decimal place wherever it is read: the face, the detail and the meter.
    const gemini = h.window('antigravity', 'gemini-weekly');
    assert.equal(h.text(gemini, '.allowance-used'), '37.9% used');
    assert.equal(gemini.getAttribute('aria-valuenow'), '37.9');
    assert.match(gemini.getAttribute('aria-valuetext'), /^37\.9% used, /);
    assert.equal(h.text(h.face('antigravity'), '.allowance-figure'), '37.9%');
    assert.equal(h.count(h.provider('claude'), '.allowance-more'), 0, 'no window is left undrawn');
  } finally { await h.dispose(); }
});

test('at rest a dial shows the provider, one figure and the time left, and nothing else in words', async () => {
  const h = await mount(usageState(Date.now()));
  try {
    assert.match(h.face('claude').textContent, /^80%Claude3d 1[12]h left$/);
    assert.match(h.face('codex').textContent, /^16%Codex1d 1[78]h left$/);
    assert.match(h.face('antigravity').textContent, /^37\.9%Antigravity5d 23h left$|^37\.9%Antigravity6d 0h left$/);
    for (const id of ['claude', 'codex', 'antigravity']) {
      const dial = h.provider(id).querySelector('.allowance-dial');
      // The face is for the eye; the group's name and the detail carry the same for assistive technology.
      assert.equal(h.face(id).getAttribute('aria-hidden'), 'true');
      assert.equal(dial.getAttribute('role'), 'group');
      assert.equal(dial.getAttribute('tabindex'), '0', 'the dial takes focus, which shows its detail');
      assert.equal(dial.getAttribute('aria-label'), `${h.text(h.provider(id), '.allowance-provider-name')} weekly allowance`);
      assert.equal(h.count(dial, '.allowance-detail'), 1);
      // At rest the detail is hidden by the attribute, not by a style rule; it is never aria-hidden, so it is read once shown.
      assert.equal(dial.querySelector('.allowance-detail').hidden, true, id);
      assert.equal(dial.querySelector('.allowance-detail').closest('[aria-hidden="true"]')?.className ?? 'none', 'none');
    }
    // One way to Model Control, for the 5-hour windows and holds.
    const links = [...h.tracker.querySelectorAll('a[href]')];
    assert.deepEqual(links.map((a) => a.getAttribute('href')), ['/model-control']);
    assert.equal(links[0].getAttribute('aria-label'), 'Model Control: 5-hour windows and holds');
  } finally { await h.dispose(); }
});

test('over pace and under pace differ in shape: the fill past the pin is drawn wider', async () => {
  const h = await mount(usageState(Date.now()));
  try {
    const over = h.arc('claude', 'seven_day');
    const flare = over.querySelector('.allowance-over');
    assert.ok(Number(flare.getAttribute('stroke-width')) > Number(over.querySelector('.allowance-fill').getAttribute('stroke-width')));
    // From the pin (the top of the dial at 50%) on to the end of the fill.
    assert.match(flare.getAttribute('d'), /^M40\.00 10\.00A30 30 0 0 1 /);
    const under = h.arc('codex', String(WEEK_MINUTES));
    assert.equal(under.dataset.pace, 'under');
    assert.equal(h.count(under, '.allowance-over'), 0);
    assert.ok(Number(under.querySelector('.allowance-fill').dataset.used) < Number(under.querySelector('.allowance-pin').dataset.elapsed));
  } finally { await h.dispose(); }
});

test("use past 100% keeps the provider's figure, a full arc and a block on the end stop", async () => {
  const h = await mount(usageState(Date.now()));
  try {
    const fable = h.window('claude', 'seven_day_fable');
    assert.equal(h.text(fable, '.allowance-used'), '112.4% used');
    assert.equal(fable.dataset.spent, 'true');
    assert.equal(fable.getAttribute('aria-valuemax'), '112.4');
    const arc = h.arc('claude', 'seven_day_fable');
    assert.equal(arc.querySelector('.allowance-fill').getAttribute('stroke-dasharray'), '100 100');
    assert.equal(arc.dataset.spent, 'true');
    assert.equal(h.count(arc, '.allowance-pegged'), 1);
    assert.equal(h.count(h.arc('claude', 'seven_day'), '.allowance-pegged'), 0);
  } finally { await h.dispose(); }
});

test('a reading older than one percent of the week is drawn in segments and marked stale, with its age', async () => {
  const h = await mount(usageState(Date.now()));
  try {
    const codex = h.window('codex', String(WEEK_MINUTES));
    assert.equal(codex.dataset.stale, 'true');
    assert.equal(h.text(codex, '.allowance-stale'), 'stale · read 5h 0m ago');
    // The last figure stays beside the mark.
    assert.equal(h.text(codex, '.allowance-used'), '16% used');
    assert.match(codex.getAttribute('aria-valuetext'), /, stale, read 5h 0m ago$/);
    const arc = h.arc('codex', String(WEEK_MINUTES));
    assert.equal(arc.dataset.stale, 'true');
    assert.equal(arc.querySelector('.allowance-fill').getAttribute('stroke-dasharray'), '16 100');
    const mask = arc.querySelector('mask');
    assert.equal(arc.querySelector('.allowance-fill').getAttribute('mask'), `url(#${mask.id})`);
    assert.ok(mask.querySelector('path').getAttribute('stroke-dasharray'), 'the mask cuts the fill into segments');
    // At rest: the figure, marked, with a glyph.
    const figure = h.face('codex').querySelector('.allowance-figure');
    assert.equal(figure.dataset.stale, 'true');
    assert.equal(h.count(figure, 'svg'), 1);
    // Its needle is marked stale too (drawn as an outline), still pointing at the last figure.
    const needle = h.provider('codex').querySelector('.allowance-needle');
    assert.equal(needle.dataset.stale, 'true');
    assert.equal(needle.dataset.used, '16');
    assert.equal(h.provider('claude').querySelector('.allowance-needle').dataset.stale, 'false');
    // A current reading has none of it.
    assert.equal(h.count(h.arc('claude', 'seven_day'), 'mask'), 0);
    assert.equal(h.arc('claude', 'seven_day').querySelector('.allowance-fill').getAttribute('mask'), null);
    assert.equal(h.count(h.face('claude'), '.allowance-figure svg'), 0);
  } finally { await h.dispose(); }
});

test('a window with no reported reset time has no pin, no week share, no time left and no pace', async () => {
  const now = Date.now();
  const h = await mount(usageState(now));
  try {
    const w = h.window('antigravity', '3p-weekly');
    assert.equal(h.text(w, '.allowance-used'), '0% used');
    assert.equal(h.text(w, '.allowance-unknown'), 'no reset time');
    assert.equal(w.getAttribute('aria-valuetext'), '0% used, no reset time, pace unknown');
    assert.equal(h.text(w, '.allowance-pace'), 'pace unknown');
    assert.equal(w.dataset.pace, 'unknown');
    assert.equal(h.count(w, '.allowance-elapsed, .allowance-left, .allowance-reset'), 0);
    assert.doesNotMatch(w.textContent, /\bleft\b|of week/);
    const arc = h.arc('antigravity', '3p-weekly');
    assert.equal(arc.dataset.reset, 'unreported');
    assert.equal(h.count(arc, '.allowance-pin'), 0);
    assert.equal(h.count(arc, '.allowance-over'), 0);
    // A window that did report its reset is marked so, which is what the dotted track keys on.
    assert.equal(h.arc('antigravity', 'gemini-weekly').dataset.reset, 'reported');
  } finally { await h.dispose(); }
  // As a provider's main window: the dial says so where the time left would be.
  const state = usageState(now);
  state.families.codex.rateLimits = [{ ts: now - 20_000, windowMinutes: WEEK_MINUTES, usedPercent: 0, resetsAt: null }];
  const lone = await mount(state);
  try {
    assert.equal(lone.face('codex').textContent, '0%Codexno reset time');
    assert.equal(lone.count(lone.arc('codex', String(WEEK_MINUTES)), '.allowance-pin'), 0);
    // The use is known, so the needle is there, on the zero stop (the scale's start angle).
    assert.match(lone.provider('codex').querySelector('.allowance-needle').getAttribute('style'), /rotate\(135\.00deg\)/);
  } finally { await lone.dispose(); }
});

test('a reading whose reset time has passed is not shown as current use', async () => {
  const now = Date.now();
  const state = usageState(now);
  state.families.codex.rateLimits = [{ ts: now - 3 * HOUR, windowMinutes: WEEK_MINUTES, usedPercent: 91, resetsAt: now - 10 * 60_000 }];
  const h = await mount(state);
  try {
    const arc = h.arc('codex', String(WEEK_MINUTES));
    assert.equal(arc.dataset.expired, 'true');
    assert.equal(h.count(arc, '.allowance-fill, .allowance-pin, .allowance-over, .allowance-pegged'), 0);
    assert.equal(h.count(arc, '.allowance-track-hollow'), 1);
    // At rest: a reset glyph where the figure would be, and no percentage.
    assert.equal(h.count(h.face('codex'), '.allowance-figure'), 0);
    assert.equal(h.count(h.face('codex'), '.allowance-reset-glyph'), 1);
    // No needle either: there is no reading for the new week to point at. The scale stays.
    assert.equal(h.count(h.face('codex'), '.allowance-needle, .allowance-hub, .allowance-readout'), 0);
    assert.equal(h.count(h.face('codex'), '.allowance-tick'), 11);
    assert.equal(h.face('codex').textContent, 'Codexawaiting read');
    const w = h.window('codex', String(WEEK_MINUTES));
    assert.equal(w.dataset.expired, 'true');
    assert.equal(w.getAttribute('role'), null, 'no meter value is announced for it');
    assert.equal(h.count(w, '.allowance-used'), 0);
    // Labels and figures, in pairs: the window and its state, when the reset was due and what is awaited, and the
    // old figure once, under a label that says which window it belongs to.
    assert.deepEqual([...w.children].map((el) => el.className), ['allowance-label', 'allowance-stale', 'allowance-due', 'allowance-awaiting', 'allowance-previous-label', 'allowance-previous']);
    assert.equal(h.text(w, '.allowance-stale'), 'window reset');
    assert.match(h.text(w, '.allowance-due'), /^Due \S+/);
    assert.equal(h.text(w, '.allowance-awaiting'), 'awaiting read');
    assert.equal(h.text(w, '.allowance-previous-label'), 'previous window');
    assert.equal(h.text(w, '.allowance-previous'), '91% · 3h 0m ago');
    const rest = w.cloneNode(true);
    rest.querySelector('.allowance-previous').remove();
    assert.doesNotMatch(rest.textContent, /\d\s*%/);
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
      assert.equal(h.count(p, '[data-window]'), 0, id);
      assert.match(h.text(p, '.allowance-note'), /^no weekly meter( · last heard \S.*)?$/, id);
      // A thin dashed ring, and neither a track nor a fill.
      assert.equal(h.count(p, '.allowance-track-none'), 1, id);
      assert.equal(h.count(p, '.allowance-track, .allowance-fill, .allowance-pin, .allowance-needle, .allowance-hub, .allowance-tick, .allowance-readout'), 0, id);
      assert.equal(h.face(id).textContent, `no meter${h.text(p, '.allowance-provider-name')}not reported`, id);
      assert.doesNotMatch(p.textContent, /\d\s*%/, id);
    }
    assert.match(h.text(h.provider('antigravity'), '.allowance-note'), /^no weekly meter · last heard \d/);
    assert.equal(h.text(h.provider('claude'), '.allowance-note'), 'no weekly meter');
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
      assert.equal(h.text(p, '.allowance-note'), 'usage state unreachable');
      assert.equal(h.count(p, '.allowance-track-none'), 1);
      assert.equal(h.count(p, '.allowance-track, .allowance-fill'), 0);
      assert.equal(p.querySelector('.allowance-face').textContent, `?${h.text(p, '.allowance-provider-name')}unreachable`);
    }
    assert.doesNotMatch(h.tracker.textContent, /\d\s*%|as of/);
  } finally { await h.dispose(); }
});

const DAY_TOKENS = { date: '2026-12-03', claudeCode: 4_991_442, codex: 17_435_064, local: 0, cloud: 0, total: 22_426_506 };
const tokenUsage = (now, antigravity) => ({ today: DAY_TOKENS, record: { date: DAY_TOKENS.date, total: DAY_TOKENS.total }, days: [DAY_TOKENS], antigravity, windowDays: 30, computedAt: new Date(now).toISOString() });

test("the detail gives today's tokens as a bare figure under a short label, an estimate labelled as one, and never an allotment", async () => {
  const now = Date.now();
  let h = await mount(usageState(now), tokenUsage(now, { today: 340_000, estimated: true }));
  try {
    assert.equal(h.text(h.provider('claude'), '.allowance-measured'), 'Tokens today 5.0M');
    assert.equal(h.text(h.provider('claude'), '.allowance-measured strong'), '5.0M');
    assert.equal(h.text(h.provider('codex'), '.allowance-measured'), 'Tokens today 17.4M');
    // Antigravity has no token signal: its figure is an estimate and is labelled as one, never as a count.
    assert.equal(h.text(h.provider('antigravity'), '.allowance-measured'), 'Estimated today ~340k');
    for (const id of ['claude', 'codex', 'antigravity']) {
      // None of it is on the dial's face, and the detail is headed by the provider's name alone.
      assert.equal(h.count(h.face(id), '.allowance-measured'), 0, id);
      assert.equal(h.text(h.provider(id), '.allowance-detail-title'), h.text(h.provider(id), '.allowance-provider-name'), id);
    }
    assert.doesNotMatch(h.tracker.textContent, /tokens (left|remaining)|allotment|\bcap\b|\bof\s+~?[\d.,]+\s*[kM]?\s*(tokens|allowance)/i);
  } finally { await h.dispose(); }
  // No Antigravity activity today: no figure, not a zero.
  h = await mount(usageState(now), tokenUsage(now, null));
  try {
    assert.equal(h.provider('antigravity').querySelector('.allowance-measured'), null);
  } finally { await h.dispose(); }
  // Token usage not loaded: no figures at all.
  h = await mount(usageState(now));
  try {
    assert.equal(h.tracker.querySelector('.allowance-measured'), null);
  } finally { await h.dispose(); }
});

test('the dial that takes focus is described by its whole reading in figures and labels, and each meter speaks its window', async () => {
  const now = Date.now();
  const usage = tokenUsage(now, { today: 340_000, estimated: true });
  const words = (els) => els.map((el) => el.textContent.replace(/\s+/g, ' ').trim()).join(' ');
  const state = usageState(now);
  let h = await mount(state, usage);
  try {
    // Claude: two current windows, one of them past 100%.
    let parts = h.describedBy('claude');
    assert.deepEqual(parts.map((el) => el.className), ['allowance-reading', 'allowance-measured']);
    // The windows' figures are a description only: not rendered, so they are neither seen nor read a second time.
    assert.equal(parts[0].hidden, true);
    assert.equal(parts[0].closest('.allowance-detail'), null);
    assert.match(words(parts), /^Weekly: 80% used, 50% of week, 30 pts over pace, resets .+, 3d 1[12]h left; Fable weekly: 112\.4% used, 50% of week, 62 pts over pace, resets .+, 3d 1[12]h left Tokens today 5\.0M$/);
    // Each meter says its window's part of that word for word.
    for (const key of ['seven_day', 'seven_day_fable']) {
      const meter = h.window('claude', key);
      assert.ok(parts[0].textContent.split('; ').includes(`${h.text(meter, '.allowance-label')}: ${meter.getAttribute('aria-valuetext')}`), key);
    }

    // Codex: a stale reading keeps its age.
    assert.match(words(h.describedBy('codex')), /^Weekly: 16% used, 75% of week, 59 pts under pace, resets .+, 1d 1[78]h left, stale, read 5h 0m ago Tokens today 17\.4M$/);

    // Antigravity: the long figure to one decimal place, a window with no reset time, and an estimate labelled as one.
    assert.match(words(h.describedBy('antigravity')), /^Gemini Models weekly: 37\.9% used, 14% of week, 24 pts over pace, resets .+, (5d 23h|6d 0h) left; Claude and GPT models weekly: 0% used, no reset time, pace unknown Estimated today ~340k$/);
  } finally { await h.dispose(); }

  // A window whose reset has passed: the description says so, and gives the old figure only as the previous window's.
  state.families.codex.rateLimits = [{ ts: now - 3 * HOUR, windowMinutes: WEEK_MINUTES, usedPercent: 91.25, resetsAt: now - 10 * 60_000 }];
  h = await mount(state, usage);
  try {
    assert.match(words(h.describedBy('codex')), /^Weekly: window reset, awaiting read, due .+, previous window 91\.3%, 3h 0m ago Tokens today 17\.4M$/);
    assert.equal(h.text(h.window('codex', String(WEEK_MINUTES)), '.allowance-previous'), '91.3% · 3h 0m ago');
  } finally { await h.dispose(); }

  // No weekly meter: the dial is described by the label that says so, with no percentage.
  h = await mount({ generatedAt: now, recentDecisions: [], families: { antigravity: { meterStatus: 'no_meter', lastObservedAt: now - 30_000, rateLimits: [] } } });
  try {
    for (const id of ['claude', 'codex', 'antigravity']) {
      const parts = h.describedBy(id);
      assert.deepEqual(parts.map((el) => el.className), ['allowance-note'], id);
      assert.match(words(parts), /^no weekly meter/, id);
      assert.doesNotMatch(words(parts), /\d\s*%/, id);
      assert.equal(h.count(h.provider(id), '.allowance-reading'), 0, id);
    }
  } finally { await h.dispose(); }

  // Usage state unreachable: described as that.
  h = await mount('down');
  try {
    for (const id of ['claude', 'codex', 'antigravity']) assert.equal(words(h.describedBy(id)), 'usage state unreachable', id);
  } finally { await h.dispose(); }
});

/**
 * Everything a person or a screen reader can be given by the tracker: the text
 * of every element (the hidden detail and the hidden description included) and
 * every attribute that is read out or shown as a tooltip.
 */
function everythingSaid(tracker) {
  const said = [tracker.textContent];
  for (const el of [tracker, ...tracker.querySelectorAll('*')]) {
    for (const name of ['aria-label', 'aria-valuetext', 'aria-description', 'aria-roledescription', 'title', 'alt', 'placeholder']) {
      if (el.hasAttribute(name)) said.push(el.getAttribute(name));
    }
    for (const title of el.querySelectorAll(':scope > title, :scope > desc')) said.push(title.textContent);
  }
  return said;
}
/** The sentences the detail used to carry, and its title line; none of them may come back in any form. */
const BOILERPLATE = [/measured from the CLI/i, /session logs/i, /not an allowance/i, /reports a share used/i, /never a token cap/i, /needle and arc/i, /share of the week gone/i, /usage state as of/i, /· weekly allowance/i, /text volume/i, /not a measurement/i, /is from the window before it/i, /awaiting a reading/i];

test('none of the boilerplate is said anywhere, no sentence is, and every percentage has one decimal place at most', async () => {
  const now = Date.now();
  const usage = tokenUsage(now, { today: 340_000, estimated: true });
  const expired = usageState(now);
  expired.families.codex.rateLimits = [{ ts: now - 3 * HOUR, windowMinutes: WEEK_MINUTES, usedPercent: 91.25, resetsAt: now - 10 * 60_000 }];
  expired.families.claude.rateLimits[0].usedPercent = 100 / 3;
  const states = {
    mixed: usageState(now), expired,
    unreported: { generatedAt: now, recentDecisions: [], families: { antigravity: { meterStatus: 'no_meter', lastObservedAt: now - 30_000, rateLimits: [] } } },
    unreachable: 'down',
  };
  for (const [name, state] of Object.entries(states)) {
    const h = await mount(state, usage);
    try {
      const said = everythingSaid(h.tracker);
      for (const text of said) {
        for (const phrase of BOILERPLATE) assert.doesNotMatch(text, phrase, name);
        // A percentage is whole or has one decimal: never two digits after the point.
        assert.doesNotMatch(text, /\d\.\d{2,}\s*%/, name);
      }
      for (const meter of h.tracker.querySelectorAll('[role="meter"]')) {
        for (const attr of ['aria-valuenow', 'aria-valuemax', 'aria-valuemin']) assert.match(meter.getAttribute(attr), /^\d+(\.\d)?$/, `${name} ${attr}`);
      }
      // The detail and the dial's description are figures and labels: nothing in them ends like a sentence.
      for (const el of h.tracker.querySelectorAll('.allowance-detail, .allowance-reading')) assert.doesNotMatch(el.textContent, /[a-z]{2,}\.(\s|$)/, name);
      for (const meter of h.tracker.querySelectorAll('[role="meter"]')) assert.doesNotMatch(meter.getAttribute('aria-valuetext'), /[a-z]{2,}\.(\s|$)/, name);
    } finally { await h.dispose(); }
  }
});


test('a third weekly window is drawn as a further arc and the figure stays in the window at the foot of the dial', async () => {
  const now = Date.now();
  const state = usageState(now);
  const extra = (i) => ({ ts: now - 20_000, windowMinutes: WEEK_MINUTES, windowId: `extra-${i}`, windowLabel: `extra ${i} weekly`, usedPercent: 10 * i, resetsAt: now + 3.5 * DAY });
  state.families.claude.rateLimits.push(extra(1));
  let h = await mount(state);
  try {
    assert.deepEqual([...h.provider('claude').querySelectorAll('.allowance-arc')].map((w) => w.dataset.window), ['seven_day', 'seven_day_fable', 'extra-1']);
    assert.equal(h.count(h.provider('claude'), '.allowance-center'), 0, 'nothing but the hub is at the centre of a dial with a reading');
    assert.equal(h.count(h.provider('claude'), '.allowance-readout > .allowance-figure'), 1);
    assert.match(h.face('claude').textContent, /^80%Claude3d 1[12]h left$/);
  } finally { await h.dispose(); }
  // More windows than the dial has room for: the count left undrawn is stated, and every window keeps its words.
  for (let i = 2; i <= 5; i++) state.families.claude.rateLimits.push(extra(i));
  h = await mount(state);
  try {
    assert.equal(h.count(h.provider('claude'), '.allowance-window'), 7);
    assert.equal(h.count(h.provider('claude'), '.allowance-arc'), 5);
    assert.equal(h.text(h.face('claude'), '.allowance-more'), '+2 in detail');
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

const trackerCss = () => {
  const css = read('src/app/globals.css');
  const block = css.slice(css.indexOf('Weekly allowance tracker'), css.indexOf('On a phone, put the stat tiles'));
  assert.ok(block.length > 0, 'the tracker block is found in globals.css');
  return block;
};

test('the hands ease and stop easing under prefers-reduced-motion; the stylesheet neither sizes, paints nor hides the dials', () => {
  const css = trackerCss();
  assert.match(css, /\.allowance-fill \{[^}]*transition: stroke-dasharray/);
  assert.match(css, /\.allowance-pin \{[^}]*transition: transform/);
  assert.match(css, /\.allowance-needle \{[^}]*transition: transform/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{ \.allowance-fill, \.allowance-pin, \.allowance-needle \{ transition: none; \} \}/);
  // Size, the row, paint and the hiding of the detail belong to the component (next test), so a page without this
  // block still has them. The block has no stroke or fill, no dial size, no row, and no opacity or visibility switch.
  assert.doesNotMatch(css, /[\s;{](fill|stroke|stroke-width|stroke-dasharray|opacity|visibility|max-width|transform-origin):/);
  assert.doesNotMatch(css, /\.allowance-(providers|gauge)\b/);
  // The one display rule on the detail's hiding repeats the attribute; it does not replace it.
  assert.match(css, /\n\.allowance-detail\[hidden\] \{ display: none; \}/);
});

/** The fixture with all three providers at one used share, half way through the week, read just now. */
function evenState(now, usedPercent) {
  const weekly = { ts: now - 20_000, windowMinutes: WEEK_MINUTES, usedPercent, resetsAt: now + 3.5 * DAY };
  return { generatedAt: now, recentDecisions: [], families: {
    claude: { meterStatus: 'reported', lastObservedAt: now, rateLimits: [{ ...weekly, windowId: 'seven_day', windowLabel: 'weekly' }] },
    codex: { meterStatus: 'reported', lastObservedAt: now, rateLimits: [weekly] },
    antigravity: { meterStatus: 'reported', lastObservedAt: now, rateLimits: [{ ...weekly, windowId: 'gemini-weekly', windowLabel: 'Gemini Models weekly' }] },
  } };
}

test('with no stylesheet at all the dials keep their size, their row and their paint, and the detail stays hidden', async () => {
  // jsdom loads no stylesheet here, so what is asserted is what the markup itself states.
  const now = Date.now();
  const expired = usageState(now);
  expired.families.codex.rateLimits = [{ ts: now - 3 * HOUR, windowMinutes: WEEK_MINUTES, usedPercent: 91, resetsAt: now - 10 * 60_000 }];
  const states = { mixed: usageState(now), expired, unreported: { generatedAt: now, recentDecisions: [], families: {} }, unreachable: 'down', spent: evenState(now, 100) };
  for (const [name, state] of Object.entries(states)) {
    const h = await mount(state, tokenUsage(now, { today: 340_000, estimated: true }));
    try {
      // One row of three.
      const row = h.tracker.querySelector('.allowance-providers');
      assert.equal(row.style.display, 'grid', name);
      assert.equal(row.style.gridTemplateColumns, 'repeat(3, minmax(0, 1fr))', name);
      assert.equal(row.style.listStyle, 'none', name);
      for (const id of ['claude', 'codex', 'antigravity']) {
        const where = `${name} ${id}`;
        // A fixed upper size: the drawing's own 80 by 68 as attributes, and never wider than 96px whatever holds it.
        const gauge = h.provider(id).querySelector('.allowance-gauge');
        const svg = gauge.querySelector('svg');
        assert.equal(gauge.style.maxWidth, '96px', where);
        assert.equal(gauge.style.width, '100%', where);
        assert.deepEqual([svg.getAttribute('width'), svg.getAttribute('height'), svg.getAttribute('viewBox')], ['80', '68', '0 0 80 68'], where);
        assert.equal(svg.style.width, '100%', where);
        assert.equal(svg.style.height, 'auto', where);
        // Every drawn shape states its own fill and stroke: nothing falls back to the default black fill.
        const shapes = [...svg.querySelectorAll('path, line, polygon, circle, rect, ellipse')];
        assert.ok(shapes.length > 0, where);
        for (const shape of shapes) {
          const what = `${where} ${shape.getAttribute('class') ?? shape.parentNode.tagName}`;
          const [fill, stroke] = [shape.getAttribute('fill'), shape.getAttribute('stroke')];
          assert.match(fill ?? 'missing', /^(none|#[0-9A-Fa-f]{3,6})$/, what);
          assert.match(stroke ?? 'missing', /^#[0-9A-Fa-f]{3,6}$/, what);
          assert.ok(shape.getAttribute('stroke-width') !== null, what);
          for (const paint of [fill, stroke]) assert.doesNotMatch(paint, /^#0{3}(0{3})?$/, what);
        }
        // The hands turn about the dial's centre without a style rule to say so.
        for (const hand of svg.querySelectorAll('.allowance-pin, .allowance-needle')) assert.equal(hand.style.transformOrigin, '40px 40px', where);
        // The detail and the description are out of sight by the attribute.
        assert.equal(h.provider(id).querySelector('.allowance-detail').hidden, true, where);
        for (const reading of h.provider(id).querySelectorAll('.allowance-reading')) assert.equal(reading.hidden, true, where);
      }
    } finally { await h.dispose(); }
  }
});

test('the detail opens while a mouse is on the dial or the dial has focus, and at no other time', async () => {
  const h = await mount(usageState(Date.now()));
  const view = h.tracker.ownerDocument.defaultView;
  const pointer = (el, type, pointerType) => act(async () => { el.dispatchEvent(new view.PointerEvent(type, { bubbles: true, pointerType })); });
  try {
    const dial = (id) => h.provider(id).querySelector('.allowance-dial');
    const shown = () => ['claude', 'codex', 'antigravity'].filter((id) => !dial(id).querySelector('.allowance-detail').hidden);
    assert.deepEqual(shown(), []);
    await act(async () => dial('codex').focus());
    assert.deepEqual(shown(), ['codex']);
    assert.equal(dial('codex').dataset.open, 'true');
    await act(async () => dial('antigravity').focus());
    assert.deepEqual(shown(), ['antigravity'], 'focus moving on closes the one it left');
    await act(async () => dial('antigravity').blur());
    assert.deepEqual(shown(), []);
    // A mouse over the dial.
    await pointer(dial('claude'), 'pointerover', 'mouse');
    assert.deepEqual(shown(), ['claude']);
    await pointer(dial('claude'), 'pointerout', 'mouse');
    assert.deepEqual(shown(), []);
    // A pen hovers as a mouse does.
    await pointer(dial('codex'), 'pointerover', 'pen');
    assert.deepEqual(shown(), ['codex']);
    await pointer(dial('codex'), 'pointerout', 'pen');
    assert.deepEqual(shown(), []);
    // A touch reports a pointer entering and none leaving: it must not hold the detail open.
    await pointer(dial('claude'), 'pointerover', 'touch');
    assert.deepEqual(shown(), []);
    // The open detail keeps its meters, so they are read while it is shown.
    await act(async () => dial('claude').focus());
    assert.equal(h.count(dial('claude'), '.allowance-detail:not([hidden]) [role="meter"]'), 2);
  } finally { await h.dispose(); }
});

const BRAND = { claude: '#D97757', codex: '#E2E8F0', antigravity: '#3186FF' };
const YELLOW = '#FFE600';
const RED = '#FF1744';
const MUTED = '#94A3B8';
/** The background an element's inline style states, as upper-case hex. */
function inlineBackground(el) {
  const value = el.style.backgroundColor || el.style.background;
  const rgb = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(value);
  return (rgb ? `#${rgb.slice(1).map((c) => Number(c).toString(16).padStart(2, '0')).join('')}` : value).toUpperCase();
}

test("at or under pace each dial is in its provider's brand colour; over pace it is yellow, then red, and red when spent", async () => {
  const now = Date.now();
  // Half the week gone. 75% is the turn: 25 points over pace with 25 left.
  for (const [used, tone, colorOf] of [[0, 'brand', (id) => BRAND[id]], [20, 'brand', (id) => BRAND[id]], [50, 'brand', (id) => BRAND[id]], [60, 'yellow', () => YELLOW], [75, 'yellow', () => YELLOW], [80, 'red', () => RED], [100, 'red', () => RED], [112.4, 'red', () => RED]]) {
    const h = await mount(evenState(now, used));
    try {
      for (const id of ['claude', 'codex', 'antigravity']) {
        const where = `${id} at ${used}%`;
        const arc = h.provider(id).querySelector('.allowance-arc');
        assert.equal(arc.dataset.tone, tone, where);
        const strokes = [...arc.querySelectorAll('.allowance-fill, .allowance-over, .allowance-pegged')].map((el) => el.getAttribute('stroke'));
        assert.ok(strokes.length >= 1, where);
        assert.deepEqual([...new Set(strokes)], [colorOf(id)], where);
        // The figure's window repeats a warning, and only a warning.
        const figure = h.face(id).querySelector('.allowance-figure');
        assert.equal(figure.dataset.tone, tone, where);
        assert.equal(inlineBackground(figure), tone === 'brand' ? '#020617' : colorOf(id), where);
        // Colour is never the only signal: the needle, the pace pin and the pace label are all there.
        assert.equal(h.count(h.provider(id), '.allowance-needle'), 1, where);
        assert.equal(h.count(arc, '.allowance-pin'), 1, where);
        assert.match(h.text(h.provider(id), '.allowance-pace'), used > 50 ? /^\d+ pts over pace$/ : used < 50 ? /^\d+ pts under pace$/ : /^on pace$/, where);
        assert.equal(h.count(arc, '.allowance-over'), used > 50 ? 1 : 0, where);
      }
      // The pace colours this replaces are nowhere in the markup.
      // (Fractional overruns have their own test below.)
      assert.doesNotMatch(h.tracker.innerHTML, /#34d399|#22d3ee|#fbbf24|#fb7185/i);
    } finally { await h.dispose(); }
  }
});

test('over pace by a fraction of a point is already a warning, half way through the week and near its end, and the label says so', async () => {
  const now = Date.now();
  const weekly = (extra) => ({ ts: now - 20_000, windowMinutes: WEEK_MINUTES, ...extra });
  // 99.6% of the week gone: the turn from yellow to red is at 99.8% used.
  const nearEnd = now + 0.004 * WEEK_MINUTES * 60_000;
  const h = await mount({ generatedAt: now, recentDecisions: [], families: {
    claude: { meterStatus: 'reported', lastObservedAt: now, rateLimits: [weekly({ windowId: 'seven_day', windowLabel: 'weekly', usedPercent: 50.4, resetsAt: now + 3.5 * DAY })] },
    codex: { meterStatus: 'reported', lastObservedAt: now, rateLimits: [weekly({ usedPercent: 99.95, resetsAt: nearEnd })] },
    antigravity: { meterStatus: 'reported', lastObservedAt: now, rateLimits: [weekly({ windowId: 'gemini-weekly', windowLabel: 'Gemini Models weekly', usedPercent: 99.7, resetsAt: nearEnd })] },
  } });
  try {
    for (const [id, tone, color] of [['claude', 'yellow', YELLOW], ['codex', 'red', RED], ['antigravity', 'yellow', YELLOW]]) {
      const arc = h.provider(id).querySelector('.allowance-arc');
      assert.equal(arc.dataset.tone, tone, id);
      assert.equal(arc.dataset.pace, 'over', id);
      const strokes = [...arc.querySelectorAll('.allowance-fill, .allowance-over, .allowance-pegged')].map((el) => el.getAttribute('stroke'));
      assert.deepEqual([...new Set(strokes)], [color], id);
      assert.equal(inlineBackground(h.face(id).querySelector('.allowance-figure')), color, id);
      // Not colour alone: the wider stretch past the pin is drawn, and the label and the screen-reader words name the side.
      assert.equal(h.count(arc, '.allowance-over'), 1, id);
      assert.equal(h.text(h.provider(id), '.allowance-pace'), '<1 pt over pace', id);
      assert.match(h.provider(id).querySelector('[role="meter"]').getAttribute('aria-valuetext'), /, <1 pt over pace, resets /, id);
    }
  } finally { await h.dispose(); }
});

test('a stale reading, a window with no reset time, a window that has reset and a provider with no meter are never in a warning colour', async () => {
  const now = Date.now();
  const warning = new RegExp(`${YELLOW}|${RED}|rgb\\(255, 230, 0\\)|rgb\\(255, 23, 68\\)`, 'i');
  const weekly = (extra) => ({ ts: now - 20_000, windowMinutes: WEEK_MINUTES, ...extra });
  // Each of these would be red if it were a current reading against the week.
  const h = await mount({ generatedAt: now, recentDecisions: [], families: {
    claude: { meterStatus: 'reported', lastObservedAt: now, rateLimits: [weekly({ windowId: 'seven_day', windowLabel: 'weekly', ts: now - 5 * HOUR, usedPercent: 95, resetsAt: now + 3.5 * DAY })] },
    codex: { meterStatus: 'reported', lastObservedAt: now, rateLimits: [weekly({ usedPercent: 104, resetsAt: null })] },
    antigravity: { meterStatus: 'reported', lastObservedAt: now, rateLimits: [weekly({ windowId: 'gemini-weekly', windowLabel: 'Gemini Models weekly', usedPercent: 99, resetsAt: now - 60_000 })] },
  } });
  try {
    assert.equal(h.arc('claude', 'seven_day').dataset.stale, 'true');
    assert.equal(h.arc('codex', String(WEEK_MINUTES)).dataset.reset, 'unreported');
    assert.equal(h.arc('antigravity', 'gemini-weekly').dataset.expired, 'true');
    for (const id of ['claude', 'codex', 'antigravity']) {
      assert.equal(h.provider(id).querySelector('.allowance-arc').dataset.tone, 'muted', id);
      assert.doesNotMatch(h.provider(id).innerHTML, warning, id);
    }
    // The muted drawings keep their own marks: a stale fill in the muted colour, cut into segments, and its flare.
    const stale = h.arc('claude', 'seven_day');
    assert.deepEqual([...new Set([...stale.querySelectorAll('.allowance-fill, .allowance-over')].map((el) => el.getAttribute('stroke')))], [MUTED]);
    assert.equal(h.count(stale, 'mask'), 1);
    // No reset time: a dotted track, and the end-stop block for use past 100% in the muted colour.
    const dotted = h.arc('codex', String(WEEK_MINUTES));
    assert.equal(dotted.querySelector('.allowance-track').getAttribute('stroke-dasharray'), '1 2.5');
    assert.equal(dotted.querySelector('.allowance-pegged').getAttribute('stroke'), MUTED);
    assert.equal(inlineBackground(h.face('codex').querySelector('.allowance-figure')), '#020617');
  } finally { await h.dispose(); }
  // No meter, and usage state unreachable.
  for (const state of [{ generatedAt: now, recentDecisions: [], families: {} }, 'down']) {
    const none = await mount(state);
    try { assert.doesNotMatch(none.tracker.innerHTML, warning); } finally { await none.dispose(); }
  }
});
