// The Antigravity dial's detail says why it has no token count for today:
// no run recorded today (and the next one is counted), or no token signal to
// read (with Praxis's reason and the next step). Either way it is not a figure,
// never a zero, and it stays in the detail's idiom of labels, not sentences.
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { AllowanceTracker } from '../bridge/allowance-tracker.tsx';

const WEEK_MINUTES = 10_080;
const DAY_TOKENS = { date: '2026-12-10', claudeCode: 4_991_442, codex: 17_435_064, local: 0, cloud: 0, total: 22_426_506 };

async function mount(t, antigravity) {
  const now = Date.now();
  const weekly = { ts: now - 20_000, windowMinutes: WEEK_MINUTES, usedPercent: 20, resetsAt: now + 3 * 86_400_000 };
  const usageState = { generatedAt: now, recentDecisions: [], families: {
    claude: { meterStatus: 'reported', lastObservedAt: now, rateLimits: [{ ...weekly, windowId: 'seven_day', windowLabel: 'weekly' }] },
    codex: { meterStatus: 'reported', lastObservedAt: now, rateLimits: [{ ...weekly }] },
    antigravity: { meterStatus: 'reported', lastObservedAt: now, rateLimits: [{ ...weekly, windowId: 'gemini-weekly', windowLabel: 'Gemini Models weekly' }] },
  } };
  const tokenUsage = { today: DAY_TOKENS, record: { date: DAY_TOKENS.date, total: DAY_TOKENS.total }, days: [DAY_TOKENS], antigravity, windowDays: 30, computedAt: new Date(now).toISOString() };
  t.mock.method(globalThis, 'fetch', async (url) => {
    const target = String(url);
    if (target.includes('/usage-monitor/state')) return Response.json(usageState);
    if (target.includes('/token-usage')) return Response.json(tokenUsage);
    return new Response('{}', { status: 404 });
  });
  const node = document.createElement('div');
  document.body.append(node);
  const root = createRoot(node);
  t.after(async () => { await act(async () => root.unmount()); node.remove(); });
  await act(async () => root.render(React.createElement(AllowanceTracker)));
  for (let i = 0; i < 5; i++) await act(async () => { await new Promise((r) => setImmediate(r)); });
  const dial = node.querySelector('[data-provider="antigravity"] .allowance-dial');
  const described = () => (dial.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean).map((id) => document.getElementById(id)?.className ?? null);
  return { dial, gap: dial.querySelector('[data-measured-gap]'), described };
}

test('no Antigravity run today: the detail says so and that the next run is counted, with no figure', async (t) => {
  const h = await mount(t, null);
  assert.equal(h.gap?.dataset.measuredGap ?? null, 'idle');
  assert.equal(h.gap.textContent, "no Antigravity run is recorded in Praxis's token ledger today · the next run is counted when Praxis records it");
  assert.equal(h.dial.querySelector('.allowance-measured')?.textContent ?? null, null, 'not a figure, not a zero');
  assert.ok(h.gap.closest('.allowance-detail'), 'it is in the hover and focus detail');
  assert.deepEqual(h.described(), ['allowance-reading', 'allowance-measured-gap'], 'and in what the focused dial is described by');
});

test('no token signal: the detail says the tokens were not read, why, and the next step', async (t) => {
  const h = await mount(t, {
    today: null, estimated: false,
    signalMissing: {
      reason: 'the Praxis token ledger at /Users/example/.praxis-mind/cost_ledger.sqlite has no token measurement table yet',
      nextStep: 'Praxis adds it when it records its next CLI run',
    },
  });
  assert.equal(h.gap?.dataset.measuredGap ?? null, 'missing');
  assert.equal(
    h.gap.textContent,
    'tokens not read · the Praxis token ledger at /Users/example/.praxis-mind/cost_ledger.sqlite has no token measurement table yet · Praxis adds it when it records its next CLI run',
  );
  assert.equal(h.dial.querySelector('.allowance-measured')?.textContent ?? null, null);
  // The detail carries labels, not sentences (the tracker's own rule).
  assert.doesNotMatch(h.dial.querySelector('.allowance-detail').textContent, /[a-z]{2,}\.(\s|$)/);
});

test('a measured count shows its figure and no gap note', async (t) => {
  const h = await mount(t, { today: 28_242, estimated: false, measuredTurns: 2, missingTurns: 1 });
  assert.equal(h.gap?.textContent ?? null, null);
  assert.equal(h.dial.querySelector('.allowance-measured')?.textContent ?? null, 'Measured today 28k (1 without readings)');
});
