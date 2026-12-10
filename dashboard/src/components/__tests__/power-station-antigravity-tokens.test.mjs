// The power station's Antigravity row: a day with no Antigravity run reads 0,
// like an idle CLI's row, while a missing token signal stays Unknown; an
// estimate is marked "~"; the row's title says which; and the dot is
// Antigravity's fuchsia, as elsewhere on the dashboard.
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { PowerStation } from '../bridge/power-station.tsx';

const DAY = { date: '2026-12-10', claudeCode: 4_991_442, codex: 0, local: 0, cloud: 0, total: 4_991_442 };

async function mount(t, { antigravity, todayAntigravity }) {
  const today = todayAntigravity === undefined ? DAY : { ...DAY, antigravity: todayAntigravity, total: DAY.total + todayAntigravity };
  const body = { today, record: { date: today.date, total: today.total }, days: [today], antigravity, windowDays: 30, computedAt: new Date().toISOString() };
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (String(url).includes('/api/token-usage')) return Response.json(body);
    return Response.json({ error: 'offline in this test' }, { status: 503 });
  });
  const node = document.createElement('div');
  document.body.append(node);
  const root = createRoot(node);
  t.after(async () => { await act(async () => root.unmount()); node.remove(); });
  await act(async () => root.render(React.createElement(PowerStation)));
  for (let i = 0; i < 5; i++) await act(async () => { await new Promise((r) => setImmediate(r)); });
  const row = (label) => [...node.querySelectorAll('a')].find((a) => a.querySelector('span:nth-child(2)')?.textContent === label);
  return { row };
}

const value = (row) => row.querySelector('span:last-child').textContent;

test('a day with no Antigravity run reads 0, like an idle CLI, and the title says nothing ran', async (t) => {
  const { row } = await mount(t, { antigravity: null });
  const agy = row('antigravity');
  assert.equal(value(agy), '0');
  assert.equal(value(row('codex')), '0', 'the same reading an idle CLI gets');
  assert.equal(agy.getAttribute('title'), "No Antigravity run is recorded in Praxis's token ledger today. The next run is counted when Praxis records it.");
  assert.equal(agy.querySelector('span:first-child').style.backgroundColor, 'rgb(232, 121, 249)', 'the fuchsia #e879f9');
});

test('a missing Antigravity token signal stays Unknown, with the reason and next step in the title', async (t) => {
  const signalMissing = { reason: 'no Praxis token ledger at /Volumes/Projects/Praxis/data/ledger.db', nextStep: 'the count returns once Praxis writes its ledger again' };
  const { row } = await mount(t, { antigravity: { today: null, estimated: false, signalMissing } });
  const agy = row('antigravity');
  assert.equal(value(agy), 'Unknown');
  assert.equal(agy.getAttribute('title'), `Antigravity tokens not read: ${signalMissing.reason}. The count returns once Praxis writes its ledger again.`);
});

test('a measured Antigravity day shows its count, and an estimate is marked as one', async (t) => {
  const measured = await mount(t, { antigravity: { today: 12_000, estimated: false, measuredTurns: 3, missingTurns: 0 }, todayAntigravity: 12_000 });
  assert.equal(value(measured.row('antigravity')), '12k');
});

test('an estimated Antigravity day is marked "~"', async (t) => {
  const estimated = await mount(t, { antigravity: { today: 5_000, estimated: true } });
  assert.equal(value(estimated.row('antigravity')), '~5k');
  assert.equal(estimated.row('antigravity').getAttribute('title'), 'Estimated from dispatch text volume. Excluded from daily totals.');
});
