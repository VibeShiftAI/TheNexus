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
      assert.equal(h.count(h.provider(id), '.allowance-logo [data-logo]'), 1, `${id} carries its vendor mark`);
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

    // The words, in the detail.
    const claude = h.window('claude', 'seven_day');
    assert.equal(h.text(claude, '.allowance-used'), '80% used');
    assert.equal(h.text(claude, '.allowance-elapsed'), '50% of week');
    assert.match(h.text(claude, '.allowance-left'), /^3d 1[12]h left$/);
    assert.equal(h.text(claude, '.allowance-pace'), '30 pts over pace');
    assert.match(h.text(claude, '.allowance-reset'), /^Resets \S+/);
    assert.match(h.text(claude, '.allowance-read'), /^Read \S+/);
    assert.equal(claude.dataset.pace, 'over');
    assert.equal(claude.dataset.stale, 'false');
    assert.equal(h.text(claude, '.allowance-stale'), null);
    assert.equal(claude.getAttribute('role'), 'meter');
    assert.equal(claude.getAttribute('aria-label'), 'Claude weekly allowance used');
    assert.equal(claude.getAttribute('aria-valuenow'), '80');
    assert.match(claude.getAttribute('aria-valuetext'), /^80% used, 50% of week elapsed, resets .+, 3d 1[12]h left, 30 pts over pace, read .+$/);

    // Every weekly window, the main one first; the 5-hour window is not one. Each has its arc and its words.
    for (const [id, keys] of [['claude', ['seven_day', 'seven_day_fable']], ['codex', [String(WEEK_MINUTES)]], ['antigravity', ['gemini-weekly', '3p-weekly']]]) {
      assert.deepEqual([...h.provider(id).querySelectorAll('.allowance-window')].map((w) => w.dataset.window), keys, id);
      assert.deepEqual([...h.provider(id).querySelectorAll('.allowance-arc')].map((w) => w.dataset.window), keys, id);
      assert.deepEqual([...h.provider(id).querySelectorAll('.allowance-arc')].map((w) => w.dataset.ring), keys.map((_, i) => (i ? 'inner' : 'lead')), id);
    }
    assert.equal(h.text(h.window('antigravity', 'gemini-weekly'), '.allowance-used'), '37.9% used');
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
      assert.equal(dial.querySelector('.allowance-detail').closest('[aria-hidden="true"]')?.className ?? 'none', 'none', 'the detail stays in the accessibility tree');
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
    assert.match(codex.getAttribute('aria-valuetext'), /stale: read 5h 0m ago$/);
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
    assert.equal(h.text(w, '.allowance-unknown'), 'reset time not reported');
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
    assert.equal(h.face('codex').textContent, 'Codexawaiting read');
    const w = h.window('codex', String(WEEK_MINUTES));
    assert.equal(w.dataset.expired, 'true');
    assert.equal(w.getAttribute('role'), null, 'no meter value is announced for it');
    assert.equal(h.count(w, '.allowance-used'), 0);
    assert.match(w.textContent, /window reset/);
    assert.match(w.textContent, /Awaiting a reading for the new week/);
    // The old figure appears once, in the sentence that says which window it belongs to.
    assert.match(h.text(w, '.allowance-previous'), /^Reset was due .+\. The last reading \(91%, 3h 0m ago\) is from the window before it\.$/);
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
      assert.match(h.text(p, '.allowance-note'), /^No weekly meter reported/, id);
      // A thin dashed ring, and neither a track nor a fill.
      assert.equal(h.count(p, '.allowance-track-none'), 1, id);
      assert.equal(h.count(p, '.allowance-track, .allowance-fill, .allowance-pin'), 0, id);
      assert.equal(h.face(id).textContent, `no meter${h.text(p, '.allowance-provider-name')}not reported`, id);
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
      assert.equal(h.count(p, '.allowance-track-none'), 1);
      assert.equal(h.count(p, '.allowance-track, .allowance-fill'), 0);
      assert.equal(p.querySelector('.allowance-face').textContent, `?${h.text(p, '.allowance-provider-name')}unreachable`);
    }
    assert.doesNotMatch(h.tracker.textContent, /\d\s*%|as of/);
  } finally { await h.dispose(); }
});

test('the detail carries the read time, the token counts labelled measured or estimated, and never an allotment', async () => {
  const now = Date.now();
  const day = { date: '2026-12-03', claudeCode: 4_991_442, codex: 17_435_064, local: 0, cloud: 0, total: 22_426_506 };
  const usage = (antigravity) => ({ today: day, record: { date: day.date, total: day.total }, days: [day], antigravity, windowDays: 30, computedAt: new Date(now).toISOString() });
  /** The tracker's words without the one sentence that says there is no cap. */
  const withoutCapNote = (tracker) => { const copy = tracker.cloneNode(true); for (const note of copy.querySelectorAll('.allowance-cap-note')) note.remove(); return copy.textContent; };
  let h = await mount(usageState(now), usage({ today: 340_000, estimated: true }));
  try {
    assert.equal(h.text(h.provider('claude'), '.allowance-measured strong'), '5.0M measured today');
    assert.match(h.text(h.provider('claude'), '.allowance-measured'), /4,991,442 tokens, measured from the CLI's own session logs\. Not an allowance\.$/);
    assert.equal(h.text(h.provider('codex'), '.allowance-measured strong'), '17.4M measured today');
    // Antigravity has no token signal: its figure is an estimate and says so.
    assert.equal(h.text(h.provider('antigravity'), '.allowance-measured strong'), '~340k estimated today');
    assert.match(h.text(h.provider('antigravity'), '.allowance-measured'), /an estimate from text volume/);
    for (const id of ['claude', 'codex', 'antigravity']) {
      assert.equal(h.text(h.provider(id), '.allowance-cap-note'), 'The provider reports a share used, never a token cap.', id);
      assert.match(h.text(h.provider(id), '.allowance-as-of'), /^Usage state as of \d/, id);
      // None of it is on the dial's face.
      assert.equal(h.count(h.face(id), '.allowance-measured, .allowance-cap-note, .allowance-as-of'), 0, id);
    }
    assert.doesNotMatch(withoutCapNote(h.tracker), /tokens (left|remaining)|allotment|\bcap\b/i);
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

test('a third weekly window is drawn as a further arc and the figure moves out of the centre', async () => {
  const now = Date.now();
  const state = usageState(now);
  const extra = (i) => ({ ts: now - 20_000, windowMinutes: WEEK_MINUTES, windowId: `extra-${i}`, windowLabel: `extra ${i} weekly`, usedPercent: 10 * i, resetsAt: now + 3.5 * DAY });
  state.families.claude.rateLimits.push(extra(1));
  let h = await mount(state);
  try {
    assert.deepEqual([...h.provider('claude').querySelectorAll('.allowance-arc')].map((w) => w.dataset.window), ['seven_day', 'seven_day_fable', 'extra-1']);
    assert.equal(h.count(h.provider('claude'), '.allowance-center .allowance-figure'), 0);
    assert.match(h.face('claude').textContent, /^Claude80%3d 1[12]h left$/);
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

test('the dials stop easing under prefers-reduced-motion, and the detail shows on hover and focus', () => {
  const css = read('src/app/globals.css');
  assert.match(css, /\.allowance-fill \{[^}]*transition: stroke-dasharray/);
  assert.match(css, /\.allowance-pin \{[^}]*transition: transform/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{ \.allowance-fill, \.allowance-pin, \.allowance-detail \{ transition: none; \} \}/);
  // Hidden by opacity only, so it is never out of the accessibility tree.
  assert.match(css, /\.allowance-detail \{[^}]*opacity: 0;/);
  assert.doesNotMatch(css.match(/\.allowance-detail \{[^}]*\}/)[0], /display: none|visibility/);
  assert.match(css, /\n\.allowance-dial:focus \.allowance-detail \{ opacity: 1; \}/);
  assert.match(css, /@media \(hover: hover\) \{ \.allowance-dial:hover \.allowance-detail \{ opacity: 1; \} \}/);
});
