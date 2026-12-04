// The Tactical cards' live sections (task 488d899a): each card with a live run
// shows its model line and working steps, a review's on the reviewed task's
// card and labelled as the review, as plain text, from one snapshot read and
// the frames the live connection hands the step store. Mounted the way the
// home page mounts the station, with Praxis answered by a fetch stub.
import test from 'node:test';
import assert from 'node:assert/strict';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { BridgeActivityProvider } from '../bridge/activity-provider.tsx';
import { DispatchFlightDeck } from '../bridge/dispatch-flight-deck.tsx';
import { TaskBoardStation } from '../bridge/taskboard-station.tsx';
import { refreshDispatchState } from '../../hooks/use-dispatch-state.ts';
import { createTaskRunStepsStore, getTaskRunSteps, setTaskRunStepsForTests } from '../../lib/task-run-steps.ts';
import { MODEL_REGISTRY } from '../../../test/fixtures/model-registry.mjs';

const ago = (ms) => new Date(Date.now() - ms).toISOString();
const STARTED = ago(120_000);
const PREP_STARTED = ago(4_000);
const task = (id, status) => ({ id, title: `Task ${id}`, status, priority: 3, updated_at: ago(60_000) });
const BOARD = [{ id: 'p', name: 'Fixture project', tasks: [
  task('working', 'in_progress'), task('reviewing', 'in_progress'), task('idle', 'in_progress'), task('agy', 'in_progress'), task('preparing', 'todo'),
] }];
const run = (taskId, executor, extra = {}) => ({ taskId, executor, title: `Task ${taskId.replace(/^qa--/, '')}`, kind: taskId.startsWith('qa--') ? 'qa' : 'task', phase: 'writing', status: 'active', startedAt: STARTED, updatedAt: ago(1_000), ...extra });
const DISPATCH = {
  executors: {
    runs: [
      run('working', 'claude-code', { servedModel: 'claude-opus-5-5', requestedModel: 'claude-opus-5-5', requestedEffort: 'high' }),
      run('qa--reviewing', 'codex', { phase: 'testing', requestedModel: 'gpt-6-astra', requestedEffort: 'xhigh' }),
      run('agy', 'antigravity', { requestedModel: 'Gemini 4 Argon (High)' }),
      run('preparing', 'claude-code', { phase: 'dispatching', startedAt: PREP_STARTED, requestedModel: 'claude-sonnet-5-5' }),
    ],
    cliQueue: [],
  },
};
const step = (seq, text, status = 'done') => ({ id: `s${seq}`, seq, kind: 'tool', text, status });
const steps = (taskId, list, extra = {}) => ({ taskId, executor: 'claude-code', runStartedAt: STARTED, seq: list.length, stepCount: list.length, steps: list, ...extra });
const HOSTILE = '<img src=x onerror=alert(1)> **not markdown**';
const RUN_STEPS = { runs: [
  steps('working', [step(1, 'Read the brief'), step(2, HOSTILE), step(3, 'Search the repository'), step(4, 'Edit taskboard-station.tsx'), step(5, 'Run the dashboard tests', 'running')]),
  steps('qa--reviewing', [step(1, 'Read the diff'), step(2, 'Run npm test', 'running')], { executor: 'codex' }),
  steps('agy', [step(1, 'Hand the task to Antigravity'), step(2, 'Start the agy process')], { executor: 'antigravity' }),
  steps('preparing', [step(1, 'Hand the task to Claude Code', 'running')], { runStartedAt: PREP_STARTED }),
  // Praxis's snapshot can still hold a run the board no longer shows as live: no card shows it.
  steps('idle', [step(1, 'Left over from an earlier run')]),
] };

const calls = [];
const json = (body) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
async function fetchStub(url) {
  const target = String(url);
  calls.push(target);
  if (target.includes('dispatch-state')) return json(DISPATCH);
  if (target.includes('board-state')) return json(BOARD);
  if (target.includes('available-models')) return json(MODEL_REGISTRY);
  if (target.includes('/api/praxis/run-steps')) return json(RUN_STEPS);
  return json({});
}

const card = (container, key) => container.querySelector(`[data-tactical-card="${key}"]`);
const live = (container, key) => [...(card(container, key)?.querySelectorAll('[data-tactical-live]') ?? [])];
const modelText = (section) => section.querySelector('[data-run-model] [aria-hidden="true"]').textContent;
/** Where the line says the model and the thinking level it leads with came from. */
const sources = (section) => [section.querySelector('[data-model-source]').dataset.modelSource, section.querySelector('[data-effort-source]').dataset.effortSource];
const stepTexts = (section) => [...section.querySelectorAll('li[data-step-status]')].map((li) => li.textContent.replace(/(running|done|failed|did not finish)$/, ''));

test('each card with a live run shows its model line and steps; a review shows on the reviewed task as the review; no live run, no feed', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = fetchStub;
  setTaskRunStepsForTests(createTaskRunStepsStore());
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const settle = async () => {
    await act(async () => { await refreshDispatchState(); });
    await act(async () => { await getTaskRunSteps().settled(); await new Promise((resolve) => setImmediate(resolve)); });
    await act(async () => document.dispatchEvent(new window.Event('visibilitychange')));
  };
  try {
    await act(async () => root.render(createElement(BridgeActivityProvider, null, createElement(DispatchFlightDeck, null, createElement(TaskBoardStation)))));
    await settle();
    await settle();

    // Worker: the model the CLI reported, by its registry name, is the actual model. No CLI reports its
    // thinking level, so that reads unknown, with the level Praxis passed kept apart as the request.
    const [worker] = live(container, 'flight:working');
    assert.ok(worker, 'the working card has a live section');
    assert.equal(worker.dataset.role, 'worker');
    assert.equal(worker.getAttribute('aria-label'), 'Worker run: Task working');
    assert.equal(modelText(worker), 'Claude Opus 5.5 · thinking unknown (requested High)');
    assert.deepEqual(sources(worker), ['reported', 'unknown']);
    assert.match(worker.querySelector('[data-run-model]').getAttribute('title'), /^Model Claude Opus 5\.5, as Claude Code itself reported it\. Thinking level unknown: no CLI reports the level it runs at\. Praxis asked for High at dispatch\.$/);
    // Closed: the latest three steps, and how many of how many.
    assert.deepEqual(stepTexts(worker), ['Search the repository', 'Edit taskboard-station.tsx', 'Run the dashboard tests']);
    assert.match(worker.textContent, /Latest 3 of 5 steps · show all/);

    // Review: on the reviewed task's card, labelled as the review. Codex reports no model, so the model reads
    // unknown; what Praxis asked for is kept apart as the request, never shown as the model.
    const [review] = live(container, 'flight:reviewing');
    assert.equal(review.dataset.role, 'review');
    assert.equal(review.getAttribute('aria-label'), 'Review run: Task reviewing');
    assert.match(review.textContent, /^Review/);
    assert.equal(modelText(review), 'model unknown (requested GPT-6 Astra) · thinking unknown (requested X-High)');
    assert.deepEqual(sources(review), ['unknown', 'unknown']);
    assert.match(review.querySelector('[data-run-model]').getAttribute('title'), /^Model unknown: Codex does not report the model it runs\. Praxis asked for GPT-6 Astra at dispatch, which does not confirm what runs\./);
    assert.deepEqual(stepTexts(review), ['Read the diff', 'Run npm test']);
    assert.equal(review.dataset.tacticalLive, 'qa--reviewing');

    // No live run, no feed, even though Praxis's snapshot listed steps for it.
    assert.equal(live(container, 'flight:idle').length, 0);
    assert.match(card(container, 'flight:idle').textContent, /No live run/);

    // Antigravity names no model and reports no tool steps: the requested level comes from the display name, and the card says why it is quiet.
    const [agy] = live(container, 'flight:agy');
    assert.equal(modelText(agy), 'model unknown (requested Gemini 4 Argon) · thinking unknown (requested High)');
    assert.deepEqual(sources(agy), ['unknown', 'unknown']);
    assert.match(agy.textContent, /Antigravity does not report its working steps, so only the launch steps show here\./);

    // Being prepared: the run's own section on its row under "preparing for dispatch". Claude Code has not reported
    // its model yet, so the model reads unknown beside the request; a level nobody recorded has no request beside it.
    const [prep] = live(container, 'prep:preparing');
    assert.ok(prep, 'the preparing card has a live section');
    assert.equal(modelText(prep), 'model unknown (requested Claude Sonnet 5.5) · thinking unknown');
    assert.deepEqual(sources(prep), ['unknown', 'unknown']);
    assert.deepEqual(stepTexts(prep), ['Hand the task to Claude Code']);

    // The sections sit beside the nodes the wires and the dispatch flight measure, never inside them.
    for (const node of container.querySelectorAll('[data-tactical-node]')) assert.equal(node.querySelector('[data-tactical-live]'), null);

    // Plain text: markup in a step is shown as written, never rendered.
    await act(async () => worker.querySelector('button[aria-expanded]').click());
    assert.equal(worker.querySelector('button[aria-expanded]').getAttribute('aria-expanded'), 'true');
    assert.ok(stepTexts(worker).includes(HOSTILE), 'the step reads exactly as Praxis sent it');
    assert.equal(worker.querySelector('img, strong, b, em'), null);
    assert.match(worker.querySelector('[data-tactical-live] > p')?.textContent ?? '', /^Model Claude Opus 5\.5, as Claude Code itself reported it\. Thinking level unknown: no CLI reports the level it runs at\. Praxis asked for High at dispatch\.$/, 'open, the card says where each value came from');
    assert.equal(stepTexts(worker).length, 5);

    // One snapshot read for every card on the station.
    assert.equal(calls.filter((url) => url.includes('/api/praxis/run-steps')).length, 1);

    // A frame from the live connection: the open list grows, with no read.
    await act(async () => {
      getTaskRunSteps().ingest({ type: 'executor.steps', eventId: 'live-1', at: ago(0), runs: [steps('working', [step(5, 'Run the dashboard tests'), step(6, 'Commit the change', 'running')], { seq: 6, stepCount: 6 })] });
    });
    assert.deepEqual(stepTexts(worker).slice(-2), ['Run the dashboard tests', 'Commit the change']);
    assert.match(worker.textContent, /6 steps · show the latest 3/);
    await act(async () => worker.querySelector('button[aria-expanded]').click());
    assert.deepEqual(stepTexts(worker), ['Edit taskboard-station.tsx', 'Run the dashboard tests', 'Commit the change']);
    assert.equal(calls.filter((url) => url.includes('/api/praxis/run-steps')).length, 1, 'no card fetches or polls');
  } finally {
    await act(async () => root.unmount());
    container.remove();
    globalThis.fetch = original;
    setTaskRunStepsForTests(null);
  }
});

test("a live section is not remounted (which would close an open one) when its run's start time reaches dispatch state after the run shows as live", async () => {
  const original = globalThis.fetch;
  // JSON drops the undefined start: dispatch state lists the run before it knows when it started.
  const dispatch = { executors: { runs: [run('working', 'claude-code', { startedAt: undefined, servedModel: 'claude-opus-5-5' })], cliQueue: [] } };
  globalThis.fetch = async (url) => {
    const target = String(url);
    if (target.includes('dispatch-state')) return json(dispatch);
    if (target.includes('board-state')) return json(BOARD);
    if (target.includes('available-models')) return json(MODEL_REGISTRY);
    if (target.includes('/api/praxis/run-steps')) return json({ runs: [] });
    return json({});
  };
  setTaskRunStepsForTests(createTaskRunStepsStore());
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const settle = async () => {
    await act(async () => { await refreshDispatchState(); });
    await act(async () => { await getTaskRunSteps().settled(); await new Promise((resolve) => setImmediate(resolve)); });
    await act(async () => document.dispatchEvent(new window.Event('visibilitychange')));
  };
  try {
    await act(async () => root.render(createElement(BridgeActivityProvider, null, createElement(DispatchFlightDeck, null, createElement(TaskBoardStation)))));
    await settle();
    await settle();
    const [before] = live(container, 'flight:working');
    assert.ok(before, 'the run shows as live before its start time is known');
    dispatch.executors.runs = [run('working', 'claude-code', { servedModel: 'claude-opus-5-5' })];
    await settle();
    const [after] = live(container, 'flight:working');
    assert.ok(after, 'still live once the start time is known');
    // A boolean, not the elements: a failing comparison of two jsdom nodes formats them until the heap runs out.
    assert.equal(after === before, true, 'the same section, not a remounted one');
  } finally {
    await act(async () => root.unmount());
    container.remove();
    globalThis.fetch = original;
    setTaskRunStepsForTests(null);
  }
});
