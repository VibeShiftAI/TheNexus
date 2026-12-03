// Task bf889b8a (2026-12-03): every Tactical row whose task holds a slot number
// today wears its tag, coloured by the stage the task is in; the Ops run nodes
// and queue wear the same tag in the same colour. The station is mounted for
// real, inside the activity provider and the flight deck, over a stubbed fetch
// that answers as the Nexus API does (dispatch state from Praxis, the board).
import test from 'node:test';
import assert from 'node:assert/strict';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { BridgeActivityProvider } from '../bridge/activity-provider.tsx';
import { DispatchFlightDeck } from '../bridge/dispatch-flight-deck.tsx';
import { DispatchMap } from '../bridge/dispatch-map.tsx';
import { TaskBoardStation } from '../bridge/taskboard-station.tsx';
import { refreshDispatchState } from '../../hooks/use-dispatch-state.ts';
import { deriveCliLane } from '../../lib/cli-lane.ts';
import { SLOT_STAGE, createSlotLookup } from '../../lib/slot-stage.ts';

const ago = (ms) => new Date(Date.now() - ms).toISOString();
const task = (id, status) => ({ id, title: `Task ${id}`, status, priority: 3, updated_at: ago(60_000) });
const BOARD = [{ id: 'p', name: 'Fixture project', tasks: [
  task('blocked', 'blocked'), task('waiting', 'todo'), task('preparing', 'todo'), task('working', 'in_progress'), task('reviewing', 'in_progress'),
  task('idle', 'in_progress'), task('next', 'todo'), task('bare', 'todo'), task('passed', 'done'), task('broke', 'in_progress'),
] }];
const run = (taskId, extra = {}) => ({ taskId, executor: 'codex', title: `Task ${taskId.replace(/^qa--/, '')}`, kind: taskId.startsWith('qa--') ? 'qa' : 'task', phase: 'writing', status: 'active', startedAt: ago(120_000), updatedAt: ago(1_000), ...extra });
// What Praxis's day ledger holds: one number per task that joined today's schedule. "bare" never did.
const LEDGER = { blocked: 1, waiting: 2, preparing: 3, working: 4, reviewing: 5, idle: 6, next: 7, passed: 8, broke: 9 };
const dispatchState = (overrides = {}) => ({
  slotNumbers: { day: '2026-12-03', tasks: LEDGER },
  executors: {
    runs: [
      run('preparing', { phase: 'dispatching', startedAt: ago(4_000), slotNumber: 3 }),
      run('working', { slotNumber: 4 }),
      run('qa--reviewing', { slotNumber: 5, phase: 'testing' }),
      run('passed', { status: 'completed', phase: 'completed', updatedAt: ago(30_000), slotNumber: 8 }),
      run('broke', { status: 'failed', phase: 'failed', updatedAt: ago(20_000), slotNumber: 9 }),
    ],
    cliQueue: [{ taskId: 'waiting', title: 'Task waiting', executor: 'codex', enqueuedAt: ago(9_000), slotNumber: 2 }],
    cliConcurrency: { limit: 3, active: 3, free: 0, queued: 1, burst: true, reason: 'fixture' },
  },
  ...overrides,
});

let state = dispatchState();
let dispatchFails = false;
const json = (body) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
async function fetchStub(url) {
  const target = String(url);
  if (target.includes('dispatch-state')) return dispatchFails ? new Response('{"error":"down"}', { status: 502, headers: { 'content-type': 'application/json' } }) : json(state);
  if (target.includes('board-state')) return json(BOARD);
  return json({});
}

/** Each lane's rows: the task title and the row's slot tag, read from the laid-out station. */
function rowsOf(container) {
  const lane = (el) => el.closest('[data-lane]')?.dataset.lane ?? (el.closest('#tactical-attention-rows') ? 'attention' : null);
  return [...container.querySelectorAll('[data-tactical-node]')].map((node) => {
    const tag = node.querySelector('.dispatch-run-slot');
    return {
      // Fixture titles are "Task <lowercase key>"; the project name follows the title with no space in textContent.
      lane: lane(node), title: node.textContent.match(/Task [a-z]+/)?.[0] ?? null,
      tag: tag?.textContent ?? null, stage: tag?.dataset.slotStage ?? null, color: tag?.style.getPropertyValue('--module-color') ?? null,
      spoken: tag?.getAttribute('aria-label') ?? null, hover: tag?.getAttribute('title') ?? null, role: tag?.getAttribute('role') ?? null,
      // The row keeps its own words beside the tag.
      text: node.textContent,
    };
  });
}

test('every Tactical lane shows the slot tag of a numbered task in its stage colour, the stage in words, and no tag for a task without a number', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = fetchStub;
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const settle = async () => { await act(async () => { await refreshDispatchState(); }); await act(async () => document.dispatchEvent(new window.Event('visibilitychange'))); };
  try {
    await act(async () => root.render(createElement(BridgeActivityProvider, null, createElement(DispatchFlightDeck, null, createElement(TaskBoardStation)))));
    await settle();
    await act(async () => container.querySelector('button[aria-controls="tactical-attention-rows"]').click());

    const rows = rowsOf(container);
    const byTitle = Object.fromEntries(rows.map((row) => [`${row.lane}:${row.title}`, row]));
    const expected = {
      'attention:Task blocked': ['S1', 'attention'],
      'prep:Task preparing': ['S3', 'preparing'],
      'prep:Task waiting': ['S2', 'waiting'],
      'flight:Task working': ['S4', 'working'],
      'flight:Task reviewing': ['S5', 'review'],
      'flight:Task idle': ['S6', 'idle'],
      'flight:Task broke': ['S9', 'failed'],
      'queued:Task next': ['S7', 'queued'],
      'queued:Task bare': [null, null],
      'results:Task passed': ['S8', 'passed'],
      'results:Task broke': ['S9', 'failed'],
    };
    assert.deepEqual(Object.keys(byTitle).sort(), Object.keys(expected).sort(), 'the rows on the board');
    for (const [key, [tag, stage]] of Object.entries(expected)) {
      const row = byTitle[key];
      assert.equal(row.tag, tag, `${key}: tag`);
      assert.equal(row.stage, stage, `${key}: stage`);
      if (!stage) continue;
      assert.equal(row.color, SLOT_STAGE[stage].color, `${key}: the stage's colour`);
      // The stage is said in words on the tag itself, as its accessible name and its hover title.
      assert.equal(row.spoken, `Slot ${tag.slice(1)}: ${SLOT_STAGE[stage].label}`, `${key}: spoken`);
      assert.equal(row.hover, row.spoken);
      assert.equal(row.role, 'img');
    }
    // The numbers are the ledger's, one for one: nothing invented, nothing renumbered.
    for (const row of rows.filter((r) => r.tag)) assert.equal(Number(row.tag.slice(1)), LEDGER[row.title.slice(5)], `${row.title} wears the ledger's number`);
    // Working and in QA review are told apart by colour and by words.
    assert.notEqual(byTitle['flight:Task working'].color, byTitle['flight:Task reviewing'].color);
    assert.match(byTitle['flight:Task reviewing'].text, /QA/);
    assert.match(byTitle['flight:Task idle'].text, /No live run/);
    assert.match(byTitle['prep:Task waiting'].text, /waiting for a lane/);
    assert.match(byTitle['prep:Task preparing'].text, /preparing/);
    // Each row is still a link to its task.
    for (const node of container.querySelectorAll('[data-tactical-node]')) assert.match(node.querySelector('a').getAttribute('href'), /^\/task\//);

    // The stage moves on and the tag's colour moves with it; the number stays.
    state = dispatchState();
    state.executors.cliQueue = [];
    state.executors.runs = [...state.executors.runs.filter((r) => r.taskId !== 'working' && r.taskId !== 'preparing'), run('waiting', { phase: 'dispatching', startedAt: ago(1_000), slotNumber: 2 }), run('qa--working', { slotNumber: 4, phase: 'reading' })];
    await settle();
    const next = Object.fromEntries(rowsOf(container).map((row) => [`${row.lane}:${row.title}`, row]));
    assert.deepEqual([next['prep:Task waiting'].tag, next['prep:Task waiting'].stage, next['prep:Task waiting'].color], ['S2', 'preparing', SLOT_STAGE.preparing.color]);
    assert.deepEqual([next['flight:Task working'].tag, next['flight:Task working'].stage, next['flight:Task working'].color], ['S4', 'review', SLOT_STAGE.review.color]);

    // A new day. Praxis keeps yesterday's finished runs in its answer with the numbers they held yesterday (its
    // registry preserves them), and yesterday's unfinished run and queue entry are still there too. The new day's
    // ledger lists two tasks: "next", and "working", which Praxis renumbered because it is still running. Only those
    // two wear a tag, with the ledger's number; every other row stays on the board without one, the passed and
    // failed results included. (QA round 1: this step used to clear the runs, which hid a stale S9 on a result row.)
    state = dispatchState({ slotNumbers: { day: '2026-12-04', tasks: { next: 1, working: 2 } } });
    state.executors.runs = [
      run('working', { slotNumber: 4, slotDay: '2026-12-03' }),
      run('qa--reviewing', { slotNumber: 5, slotDay: '2026-12-03', phase: 'testing' }),
      run('passed', { status: 'completed', phase: 'completed', updatedAt: ago(30_000), slotNumber: 8, slotDay: '2026-12-03' }),
      run('broke', { status: 'failed', phase: 'failed', updatedAt: ago(20_000), slotNumber: 9, slotDay: '2026-12-03' }),
    ];
    state.executors.cliQueue = [{ taskId: 'waiting', title: 'Task waiting', executor: 'codex', enqueuedAt: ago(9_000), slotNumber: 2, slotDay: '2026-12-03' }];
    await settle();
    const tomorrow = Object.fromEntries(rowsOf(container).map((row) => [`${row.lane}:${row.title}`, row.tag]));
    assert.deepEqual(tomorrow, {
      'attention:Task blocked': null,
      'prep:Task waiting': null,
      'flight:Task working': 'S2',
      'flight:Task reviewing': null,
      'flight:Task idle': null,
      'flight:Task broke': null,
      'queued:Task next': 'S1',
      'queued:Task preparing': null,
      'queued:Task bare': null,
      'results:Task passed': null,
      'results:Task broke': null,
    });

    // A Praxis that does not send the ledger block yet: the same runs number nobody on Tactical.
    state = { executors: state.executors };
    await settle();
    assert.deepEqual(rowsOf(container).filter((row) => row.tag), []);
    assert.ok(rowsOf(container).some((row) => row.lane === 'results'), 'the results rows themselves stay');
    state = dispatchState({ slotNumbers: { day: '2026-12-04', tasks: { next: 1 } } });
    await settle();
    assert.deepEqual(rowsOf(container).filter((row) => row.tag).map((row) => [row.title, row.tag]), [['Task next', 'S1']]);

    // An answer that failed says nothing about today: no tag is drawn from the last good one.
    dispatchFails = true;
    await settle();
    assert.deepEqual(rowsOf(container).filter((row) => row.tag), []);
    assert.ok(rowsOf(container).length > 0, 'the rows themselves stay');
  } finally {
    dispatchFails = false;
    await act(async () => root.unmount());
    container.remove();
    globalThis.fetch = original;
  }
});

test('the Ops run nodes and the queue wear the same tag in the same stage colour as Tactical', async () => {
  const NOW = Date.now();
  const source = dispatchState();
  const view = deriveCliLane(source, NOW);
  // The lookup the stations share, over the same answer: the review run's owner is in QA review, the dispatching run is being prepared.
  const slotOf = createSlotLookup(new Map(Object.entries(LEDGER)), {
    prep: [{ taskId: 'waiting', stage: 'queued', review: false }, { taskId: 'preparing', stage: 'preparing', review: false }], launching: new Set(),
    live: [{ taskId: 'working', channel: 'working', at: ago(1_000) }, { taskId: 'qa--reviewing', channel: 'qa', at: ago(1_000) }], results: [], lanes: new Map(),
  });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const props = { view, available: true, activeItems: [], recentItems: [], council: null, councilAvailable: true, memory: { availPct: 52 }, local: { summary: 'idle', busy: false }, onInspect() {}, now: NOW };
  const read = () => Object.fromEntries([...container.querySelectorAll('.dispatch-run-slot')].map((tag) => [tag.textContent, { stage: tag.dataset.slotStage, color: tag.style.getPropertyValue('--module-color'), spoken: tag.getAttribute('aria-label'), in: tag.closest('[data-run]') ? 'run' : 'queue' }]));
  try {
    for (const withLookup of [true, false]) {
      await act(async () => root.render(createElement(DispatchMap, { ...props, slotOf: withLookup ? slotOf : undefined })));
      const tags = read();
      // With the shared lookup, and without it (the run's own phase and role decide), the active runs read the same.
      assert.deepEqual(tags.S3, { stage: 'preparing', color: SLOT_STAGE.preparing.color, spoken: 'Slot 3: preparing', in: 'run' }, `lookup ${withLookup}`);
      assert.deepEqual(tags.S4, { stage: 'working', color: SLOT_STAGE.working.color, spoken: 'Slot 4: working', in: 'run' }, `lookup ${withLookup}`);
      assert.deepEqual(tags.S5, { stage: 'review', color: SLOT_STAGE.review.color, spoken: 'Slot 5: in QA review', in: 'run' }, `lookup ${withLookup}`);
      assert.deepEqual(tags.S2, { stage: 'waiting', color: SLOT_STAGE.waiting.color, spoken: 'Slot 2: waiting for a lane', in: 'queue' }, `lookup ${withLookup}`);
      // The run node says the stage in its own label and title too, and keeps its role colour on its edge.
      const working = container.querySelector('[data-run="working"]');
      assert.match(working.getAttribute('aria-label'), /^Slot 4; Task working; building on Codex.*; stage: working\. Open Codex runs$/);
      assert.match(working.getAttribute('title'), /\nSlot 4: working$/);
      assert.equal(working.style.getPropertyValue('--module-color'), '#22d3ee');
      assert.equal(container.querySelector('[data-run="qa--reviewing"]').style.getPropertyValue('--module-color'), '#a78bfa');
    }
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
