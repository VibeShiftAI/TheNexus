import test from 'node:test';
import assert from 'node:assert/strict';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { BridgeActivityProvider } from '../bridge/activity-provider.tsx';
import { DispatchStation } from '../bridge/dispatch-station.tsx';
import { refreshDispatchState } from '../../hooks/use-dispatch-state.ts';

// Task 2ef98fde (2026-12-12): the panel ends at the queue, and Local work reads in the graph.
test('the panel ends at the queue in every state while local rows follow the work', async t => {
  const start = Date.parse('2026-12-12T04:20:00Z');
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: start });
  const worker = { paused: false };
  const running = { id: 'ingest_item:tonight', runId: 'tonight', type: 'ingest_item', name: 'Knowledge ingestion', started: true,
    finished: 90, total: 396, queued: 305, running: 1, allowedNow: true,
    items: [{ id: 'a', type: 'ingest_item', name: 'Knowledge ingestion', sourceTitle: 'Paper A', executionLane: 'local',
      startedAt: new Date(start - 125_000).toISOString(), localCallInFlight: true }] };
  const cron = [{ key: 'brief', label: 'Morning brief', category: 'morning', running: false, paused: false, nextRun: new Date(start + 60_000).toISOString() }];
  const lmStudio = { reachable: true, models: [{ id: 'gemma', type: 'llm', state: 'loaded' }] };
  let localLlm = { overnightProgressAvailable: true, worker, runs: [running] };
  let executors = {};
  let step = 'Triage';
  let down = false;
  let overnightReads = 0;
  t.mock.method(globalThis, 'fetch', async url => {
    const path = String(url);
    if (path.includes('dispatch-state') && down) return Response.json({}, { status: 503 });
    if (path.includes('runs/overnight')) {
      overnightReads++;
      return step ? Response.json({ run: { run_id: 'tonight', items: [{ job: { id: 'a', status: 'running', step } }] } }) : Response.json({}, { status: 502 });
    }
    return Response.json(path.includes('dispatch-state') ? { localLlm, lmStudio, cron, executors }
      : path.includes('council/sessions') ? { sessions: [] } : path.includes('council/benches') ? { benches: [] }
      : path.includes('board') ? [] : {});
  });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  t.after(() => { act(() => root.unmount()); container.remove(); });
  await act(async () => root.render(createElement(BridgeActivityProvider, null, createElement(DispatchStation))));
  const rows = () => [...container.querySelectorAll('[data-local-run]')].map(b => [...b.children].map(c => c.textContent));
  // The clock moves with each update, as it does between two polls.
  const update = async () => { t.mock.timers.setTime(Date.now() + 1_000); await act(refreshDispatchState); await act(async () => {}); };
  const endsAtQueue = pattern => {
    const queue = container.querySelector('.dispatch-queue');
    assert.match(queue.textContent, pattern);
    for (let el = queue; !el.classList.contains('dispatch-station'); el = el.parentElement) {
      assert.equal(el.nextElementSibling, null, `nothing follows ${el.className}`);
    }
    assert.doesNotMatch(container.textContent, /next scheduled|Morning brief|your attention|Assigned models|Run details|standing by/i);
  };

  assert.deepEqual(rows(), [['Overnight ingestion', 'gemma', 'Triage', '2m', 'Paper A']]);
  endsAtQueue(/^Dispatch queue clear$/);

  // The item moves to a step another model serves: the row goes still and names no local model.
  step = 'Extract';
  localLlm = { ...localLlm, runs: [{ ...running, items: [{ ...running.items[0], localCallInFlight: false }] }] };
  await update();
  assert.deepEqual(rows(), [['Overnight ingestion', 'no local call now', 'Extract', '2m', 'Paper A']]);
  assert.equal(container.querySelector('.dispatch-local').dataset.active, 'false');
  // The step read fails: the step goes, the row stays.
  step = null;
  await update();
  assert.deepEqual(rows(), [['Knowledge ingestion', 'no local call now', '2m', 'Paper A']]);

  // Another kind of job beside a direct call, with the queue occupied and a run stalled.
  localLlm = { ...localLlm, directCallers: ['gateway.reader'], directCallsInFlight: 1, runs: [{ id: 'job:s', runId: null, type: 'nightly_synthesis',
    name: 'Nightly synthesis', running: 1, queued: 0, finished: null, total: null,
    items: [{ id: 's', name: 'Nightly synthesis', executionLane: 'local', localCallInFlight: true, startedAt: new Date(start).toISOString() }] }] };
  executors = { cliQueue: [{ taskId: 'q1', title: 'Queued work', executor: 'codex', enqueuedAt: new Date(start).toISOString() }],
    attemptStalls: { pending: 1 } };
  const reads = overnightReads;
  await update();
  assert.deepEqual(rows(), [['Nightly synthesis', 'gemma', '<1m'], ['Gateway reader', 'gemma', 'direct call']]);
  assert.equal(overnightReads, reads, 'no overnight read without ingestion on the lane');
  endsAtQueue(/^1 stalled · inspect01Queued work/);
  assert.equal(container.querySelector('.dispatch-queue a').getAttribute('href'), '/ops');
  assert.equal(container.querySelector('.dispatch-queue a[href*="q1"]').textContent.includes('Queued work'), true);

  // Done: the rows clear.
  localLlm = { worker, runs: [] };
  executors = {};
  await update();
  assert.deepEqual(rows(), []);
  endsAtQueue(/^Dispatch queue clear$/);

  // A failed signal keeps no row alive.
  localLlm = { overnightProgressAvailable: true, worker, runs: [running] };
  await update();
  assert.equal(rows().length, 1);
  down = true;
  await update();
  assert.deepEqual(rows(), []);
  endsAtQueue(/signal delayed/);
});
