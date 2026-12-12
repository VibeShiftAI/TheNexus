import test from 'node:test';
import assert from 'node:assert/strict';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { DispatchMap } from '../bridge/dispatch-map.tsx';
import { deriveCliLane, formatDuration } from '../../lib/cli-lane.ts';
import { deriveChatActivity } from '../../lib/chat-activity.ts';

const view = deriveCliLane({executors: {cliQueue: [], cliConcurrency: {
  limit: 3, active: 1, free: 2, queued: 0, burst: true, reason: 'burst: healthy',
}}});
const base = {view, available: true, activeItems: [], recentItems: [], council: null,
  councilAvailable: true, memory: {availPct: 52, availBytes: 32 * 1024 ** 3, totalBytes: 64 * 1024 ** 3},
  local: {running: 0, queued: 0, paused: false}, onInspect() {}};

async function mounted(props, check) {
  const container = document.createElement('div'); document.body.append(container);
  const root = createRoot(container);
  try { await act(async () => root.render(createElement(DispatchMap, {...base, ...props}))); await check(container); }
  finally { await act(async () => root.unmount()); container.remove(); }
}

test('dispatch map represents execution and council roles together without fake progress', async () => {
  let inspected;
  await mounted({
    onInspect: id => inspected = id,
    activeItems: [{id: 'r', executor: 'codex', phase: 'writing', channel: 'working', status: 'active', title: 'Build the cockpit'}],
    council: {phase: 'deliberation', topic: 'Next improvements', voices: [{name: 'cli:codex', status: 'running'}]},
  }, async container => {
    const pod = container.querySelector('[data-provider="codex"]');
    // The provider no longer wears one phase word: its run is a child node that
    // carries the live phase. The task's title is spoken and on hover, not drawn (task 52b5db3d).
    const run = pod.querySelector('[data-run]');
    assert.match(run.getAttribute('aria-label'), /Build the cockpit/);
    assert.match(run.getAttribute('title'), /^Build the cockpit\n/);
    assert.equal(run.querySelector('.dispatch-run-phase').textContent, 'writing');
    assert.match(pod.querySelector('.dispatch-provider-button').getAttribute('aria-label'), /; council deliberating$/);
    assert.equal(pod.querySelector('[role="progressbar"]'), null);
    await act(async () => pod.querySelector('button').click());
    assert.equal(inspected, 'codex');
    assert.ok(container.querySelector('a[href="/council"]'));
    assert.match(container.textContent, /52%/);
  });
});

test('central capacity instrument opens the existing full gate report and restores focus', async () => {
  await mounted({}, async container => {
    const button = container.querySelector('button[aria-label^="Inspect executor capacity"]');
    button.focus(); await act(async () => button.click());
    const dialog = document.querySelector('[role="dialog"]');
    assert.match(dialog.textContent, /burst: healthy/);
    assert.ok(dialog.querySelector('a[href="/ops"]'));
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true})));
    assert.equal(document.querySelector('[role="dialog"]'), null);
    assert.equal(document.activeElement, button);
  });
});

test('unavailable telemetry never animates cached executor activity', async () => {
  await mounted({available: false, activeItems: [{executor:'codex', channel:'working', status:'active'}]}, container => {
    assert.equal(container.querySelector('[data-provider="codex"]').getAttribute('data-active'), 'false');
    // The words are spoken and on hover now that every node, the local model's included, is its logo alone.
    for (const button of container.querySelectorAll('.dispatch-provider-button')) {
      assert.match(button.getAttribute('aria-label'), /: Signal delayed$/);
      assert.match(button.getAttribute('title'), /: Signal delayed\. /);
    }
    assert.equal(container.querySelector('.dispatch-local').getAttribute('data-active'), 'false');
  });
});

test('all reported lanes and each configured council seat survive roster expansion', async () => {
  const expandedView = {...view, executors: [...view.executors, {name:'future-worker',label:'Future worker',runs:[],slots:2,free:2,suspended:false}]};
  await mounted({view: expandedView, bench: {references:[{id:'api/a',label:'API A'},{id:'api/b',label:'API B'},{id:'api/c',label:'API C'}],aggregator:{id:'cli:codex',label:'Codex'}}}, container => {
    assert.ok(container.querySelector('[data-provider="future-worker"]'));
    const seats = container.querySelector('[aria-label="Council seats"]');
    for (const label of ['API A','API B','API C','Codex']) assert.ok(seats.textContent.includes(label));
    assert.equal(seats.querySelectorAll('a').length, 4);
  });
});

test('second-round council voices update the original seat and QA completion keeps review color', async () => {
  await mounted({recentItems:[{executor:'codex',channel:'qa',status:'recorded'}],council:{phase:'deliberation',voices:[
    {name:'cli:codex/gpt-test',model:'cli:codex/gpt-test',status:'success'},
    {name:'cli:codex/gpt-test (round 2)',model:'cli:codex/gpt-test',status:'running'},
  ]}}, container => {
    const seats=container.querySelector('[aria-label="Council seats"]');
    assert.equal(seats.querySelectorAll('a').length,1);
    assert.equal(seats.querySelector('a').dataset.status,'running');
    assert.equal(container.querySelector('[data-provider="codex"]').style.getPropertyValue('--module-color'),'#a78bfa');
    assert.match(container.querySelector('[data-provider="codex"] .dispatch-provider-button').getAttribute('aria-label'),/Review recorded/);
  });
});

test('chat center has its own activity and opens the message receipt, independent of busy executors',async()=>{
 const now=Date.now();const idle=deriveChatActivity({now,conversationId:'chat',local:null,snapshot:{at:new Date(now).toISOString(),turns:[]}});
 await mounted({chat:idle,activeItems:[{executor:'codex',phase:'writing',channel:'working',status:'active'}]},container=>{
   assert.equal(container.querySelector('.dispatch-chat-core').dataset.active,'false');
   assert.equal(container.querySelector('[data-provider="codex"]').dataset.active,'true');
 });
 const chat=deriveChatActivity({now,conversationId:'chat',local:null,snapshot:{at:new Date(now).toISOString(),turns:[{id:'message',conversationId:'chat',phase:'received',preview:'Did you get this?',receivedAt:new Date(now-1000).toISOString(),updatedAt:new Date(now).toISOString()}]}});
 await mounted({chat},async container=>{
   const center=container.querySelector('.dispatch-chat-core');assert.equal(center.dataset.phase,'received');
   await act(async()=>center.click());
   const dialog=document.querySelector('[role="dialog"]');assert.match(dialog.textContent,/Did you get this\?/);assert.ok(dialog.querySelector('a[href="/#station-core"]'));
   assert.ok(container.querySelector('button[aria-label^="Inspect executor capacity"]'),'capacity remains separately clickable');
 });
});

test('quiet and queued map states reserve identical tracks and keep council captions mounted',async()=>{
 await mounted({},container=>{
   // The row tracks used to be an inline style sized for fixed pods. A provider
   // now grows with its run list, so the tracks live in globals.css and the map
   // carries no inline track sizes; a quiet map has no run nodes at all.
   assert.equal(container.querySelector('.dispatch-map').style.gridTemplateRows,'');
   // One provider column, to the right of the hub (task bf889b8a: the map reads left to right); it holds every provider.
   assert.equal(container.querySelectorAll('.dispatch-column').length,1);
   assert.equal(container.querySelectorAll('.dispatch-column [data-provider]').length,container.querySelectorAll('[data-provider]').length);
   assert.equal(container.querySelectorAll('[data-run]').length,0);
   assert.equal(container.querySelector('.dispatch-map').dataset.runs,'0');
   assert.ok(container.querySelector('[aria-label="Dispatch queue"]'));
   assert.equal(container.querySelectorAll('.dispatch-seat').length,view.executors.length);
 });
});


test('active providers and council seats show actual models, including multiple Claude models', async () => {
  await mounted({activeItems: [{executor:'claude-code',model:'claude-fable-5-1',phase:'writing',status:'active'}],
    council:{phase:'deliberation',voices:[{name:'cli:claude-code/claude-opus-5',model:'cli:claude-code/claude-opus-5',status:'running'}]},
  }, container => {
    // The provider is named by its own name (spoken and on hover since task
    // 52b5db3d); each model is on the run node it belongs to (before, the
    // label joined them: "Fable 5.1 · Opus 5").
    const pod = container.querySelector('[data-provider="claude-code"]');
    assert.match(pod.querySelector('.dispatch-provider-button').getAttribute('aria-label'), /^Inspect Claude Code: /);
    assert.deepEqual([...pod.querySelectorAll('.dispatch-run')].map(r => [r.dataset.role, r.querySelector('.dispatch-run-model').textContent]),
      [['building', 'Fable 5.1'], ['council', 'Opus 5']]);
    assert.equal(container.querySelector('.dispatch-voice span:last-child').textContent, 'Opus 5');
  });
});

// One child node per live run (task 56c15b54).
const NOW = Date.parse('2026-11-23T14:00:00.000Z');
const ago = ms => new Date(NOW - ms).toISOString();
const laneView = runs => deriveCliLane({executors: {runs: runs.map(r => ({status: 'active', ...r})), cliQueue: [],
  cliConcurrency: {limit: 6, active: runs.length, free: Math.max(0, 6 - runs.length), queued: 0, burst: true, reason: 'burst: healthy'}}}, NOW);

test('several runs on one provider each get a child node with task, model, role and elapsed time, and each opens the drill-down', async () => {
  const opened = [];
  await mounted({now: NOW, onInspect: id => opened.push(id), view: laneView([
    {taskId: 'a', executor: 'claude-code', title: 'Expand the Ops graphic', kind: 'task', startedAt: ago(754_000), requestedModel: 'claude-fable-5-1', requestedEffort: 'high', slotNumber: 2},
    {taskId: 'b', executor: 'claude-code', title: 'Repair the intake form', kind: 'task', startedAt: ago(61_000), servedModel: 'claude-opus-5'},
    {taskId: 'qa--c', executor: 'claude-code', title: 'Review: document decisions', kind: 'qa', startedAt: ago(9_000)},
    {taskId: 'd', executor: 'codex', title: 'Token usage scan', kind: 'task', startedAt: ago(3_000), model: 'gpt-5.5'},
  ])}, async container => {
    const pod = container.querySelector('[data-provider="claude-code"]');
    assert.equal(pod.dataset.expanded, 'true');
    assert.equal(pod.querySelector('.dispatch-provider-button').getAttribute('aria-label'), 'Inspect Claude Code: 2 building · 1 reviewing');
    const rows = [...pod.querySelectorAll('.dispatch-run')].map(r => ({
      key: r.dataset.run, role: r.querySelector('.dispatch-run-role').textContent, title: r.getAttribute('title').split('\n')[0],
      model: r.querySelector('.dispatch-run-model').textContent, elapsed: r.querySelector('.dispatch-run-elapsed').textContent,
      slot: r.querySelector('.dispatch-run-slot')?.textContent ?? null, effort: r.querySelector('.dispatch-run-effort')?.textContent ?? null,
    }));
    assert.deepEqual(rows, [
      {key: 'a', role: 'building', title: 'Expand the Ops graphic', model: 'Fable 5.1', elapsed: formatDuration(754_000), slot: 'S2', effort: 'high'},
      {key: 'b', role: 'building', title: 'Repair the intake form', model: 'Opus 5', elapsed: formatDuration(61_000), slot: null, effort: null},
      {key: 'qa--c', role: 'reviewing', title: 'Review: document decisions', model: 'unknown', elapsed: formatDuration(9_000), slot: null, effort: null},
    ]);
    assert.equal(pod.querySelector('[data-run="qa--c"] .dispatch-run-model').dataset.known, 'false');
    assert.equal(container.querySelectorAll('[data-provider="codex"] .dispatch-run').length, 1);
    assert.equal(container.querySelector('.dispatch-map').dataset.runs, '4');
    for (const run of pod.querySelectorAll('.dispatch-run')) await act(async () => run.click());
    await act(async () => container.querySelector('[data-provider="codex"] .dispatch-run').click());
    assert.deepEqual(opened, ['claude-code', 'claude-code', 'claude-code', 'codex']);
  });
});

// Task 52b5db3d: the slot tag identifies the run, so the title is no longer drawn.
test('run nodes draw no task title: a slotted run leads with S<number>, an unslotted run with its role word; the title stays on hover and in the aria-label', async () => {
  await mounted({now: NOW, view: laneView([
    {taskId: 'a', executor: 'codex', title: 'Tagged run', kind: 'task', startedAt: ago(5_000), slotNumber: 7, requestedModel: 'gpt-5.5', requestedEffort: 'high'},
    {taskId: 'b', executor: 'codex', title: 'Untagged run', kind: 'task', startedAt: ago(4_000)},
    {taskId: 'qa--c', executor: 'codex', title: 'Review: untagged review', kind: 'qa', startedAt: ago(3_000)},
  ])}, container => {
    const [withSlot, without, review] = container.querySelectorAll('[data-provider="codex"] .dispatch-run');
    for (const [node, title] of [[withSlot, 'Tagged run'], [without, 'Untagged run'], [review, 'Review: untagged review']]) {
      assert.equal(node.querySelector('.dispatch-run-title')?.textContent ?? null, null);
      assert.doesNotMatch(node.textContent, new RegExp(title));
      assert.equal(node.getAttribute('title').split('\n')[0], title);
      assert.match(node.getAttribute('aria-label'), new RegExp(`(^|; )${title}; `));
    }
    // Slotted: the slot tag first, then model, effort, role, elapsed; the role word is not doubled.
    assert.equal(withSlot.firstElementChild.className, 'dispatch-run-slot');
    assert.equal(withSlot.firstElementChild.textContent, 'S7');
    assert.deepEqual([...withSlot.children].map(c => c.textContent), ['S7', 'gpt-5.5', 'high', 'building', formatDuration(5_000)]);
    assert.match(withSlot.getAttribute('aria-label'), /^Slot 7; Tagged run; building on Codex/);
    // Unslotted: the role word stands in at the head, outlined, never an empty head and never a fake slot.
    for (const [node, role] of [[without, 'building'], [review, 'reviewing']]) {
      assert.equal(node.querySelector('.dispatch-run-slot')?.textContent ?? null, null);
      assert.equal(node.firstElementChild.className, 'dispatch-run-standin dispatch-run-role');
      assert.equal(node.firstElementChild.textContent, role);
      assert.equal(node.querySelectorAll('.dispatch-run-role').length, 1);
      assert.doesNotMatch(node.getAttribute('aria-label'), /slot/i);
    }
  });
});

test('an executor node is the logo alone: no name or status text, both kept in the aria-label and title, and it still opens the runs', async () => {
  const opened = [];
  const lanes = laneView([
    {taskId: 'a', executor: 'claude-code', title: 'One', kind: 'task', startedAt: ago(5_000)},
    {taskId: 'qa--b', executor: 'claude-code', title: 'Two', kind: 'qa', startedAt: ago(4_000)},
  ]);
  const view = {...lanes, executors: [...lanes.executors, {name: 'openrouter', label: 'OpenRouter', runs: [], slots: 1, free: 1, suspended: false}]};
  await mounted({now: NOW, onInspect: id => opened.push(id), view}, async container => {
    assert.ok(container.querySelector('[data-provider="openrouter"]'));
    for (const pod of container.querySelectorAll('[data-provider]')) {
      const button = pod.querySelector('.dispatch-provider-button');
      // A provider without a vendor logo file draws a glyph as its logo; that glyph is the logo, not a label.
      const glyph = pod.querySelector('.dispatch-logo-glyph')?.textContent ?? '';
      assert.equal(button.textContent.replace(glyph, '').trim(), '', `${pod.dataset.provider} shows no text besides its logo`);
      assert.deepEqual([...button.children].map(c => c.className), ['dispatch-logo']);
      assert.equal(pod.querySelector('.dispatch-provider-label')?.textContent ?? null, null);
      assert.equal(pod.querySelector('.dispatch-phase')?.textContent ?? null, null);
    }
    const busy = container.querySelector('[data-provider="claude-code"] .dispatch-provider-button');
    assert.equal(busy.getAttribute('aria-label'), 'Inspect Claude Code: 1 building · 1 reviewing');
    assert.equal(busy.getAttribute('title'), 'Claude Code: 1 building · 1 reviewing. Open Claude Code runs and reports');
    const idle = container.querySelector('[data-provider="codex"] .dispatch-provider-button');
    assert.equal(idle.getAttribute('aria-label'), 'Inspect Codex: Standing by');
    assert.match(idle.getAttribute('title'), /^Codex: Standing by\. /);
    await act(async () => busy.click());
    assert.deepEqual(opened, ['claude-code']);
  });
});

test('a council seat keeps its meaning on the logo node: a corner mark, and the words in the label and title', async () => {
  await mounted({council: {phase: 'deliberation', topic: 'Seat check', voices: [{name: 'cli:codex', status: 'running'}]}}, container => {
    const button = container.querySelector('[data-provider="codex"] .dispatch-provider-button');
    assert.ok(button.querySelector('.dispatch-seat svg'));
    assert.equal(button.querySelector('.dispatch-seat').dataset.council, 'deliberating');
    assert.match(button.getAttribute('title'), /; council deliberating\. /);
    assert.equal(container.querySelector('[data-provider="claude-code"] .dispatch-seat').children.length, 0);
    assert.equal(container.querySelector('[data-provider="claude-code"] .dispatch-seat').dataset.council ?? null, null);
  });
  // Each caption state keeps its own mark: the verdict writer a gavel, a seat that has reported its own colour.
  await mounted({council: {phase: 'deliberation', voices: [{name: 'cli:codex', status: 'success'}, {name: 'cli:claude-code (aggregator)', status: 'running'}]}}, container => {
    const seat = id => container.querySelector(`[data-provider="${id}"] .dispatch-seat`);
    assert.equal(seat('codex').dataset.council, 'reported');
    assert.match(container.querySelector('[data-provider="codex"] .dispatch-provider-button').getAttribute('title'), /; council reported\. /);
    assert.equal(seat('claude-code').dataset.council, 'writer');
    assert.match(container.querySelector('[data-provider="claude-code"] .dispatch-provider-button').getAttribute('title'), /; council verdict writer\. /);
    assert.notEqual(seat('claude-code').innerHTML, seat('codex').innerHTML, 'the writer draws a different glyph');
  });
});

test('trouble shows on the logo itself: failed, suspended and signal-delayed executors each get their own ring and badge, healthy ones none', async () => {
  const lanes = laneView([{taskId: 'a', executor: 'claude-code', title: 'Healthy run', kind: 'task', startedAt: ago(5_000)}]);
  const view = {...lanes, executors: lanes.executors.map(e => e.name === 'codex' ? {...e, suspended: true} : e)};
  const failedAt = new Date(NOW - 5_000).toISOString();
  await mounted({now: NOW, view, recentItems: [{id: 'f', at: failedAt, executor: 'antigravity', channel: 'completed', status: 'failed', title: 'Task failed'}]}, container => {
    const trouble = id => {
      const pod = container.querySelector(`[data-provider="${id}"]`);
      return {pod: pod.dataset.trouble ?? null, logo: pod.querySelector('.dispatch-logo').dataset.trouble ?? null,
        badge: pod.querySelector('.dispatch-logo-badge')?.dataset.trouble ?? null, glyph: Boolean(pod.querySelector('.dispatch-logo-badge svg')),
        label: pod.querySelector('.dispatch-provider-button').getAttribute('aria-label')};
    };
    assert.deepEqual(trouble('antigravity'), {pod: 'failed', logo: 'failed', badge: 'failed', glyph: true, label: 'Inspect Antigravity: Run failed'});
    assert.deepEqual(trouble('codex'), {pod: 'suspended', logo: 'suspended', badge: 'suspended', glyph: true, label: 'Inspect Codex: Suspended'});
    assert.deepEqual(trouble('claude-code'), {pod: null, logo: null, badge: null, glyph: false, label: 'Inspect Claude Code: 1 building'});
  });
  await mounted({available: false}, container => {
    for (const pod of container.querySelectorAll('[data-provider]')) {
      assert.equal(pod.querySelector('.dispatch-logo').dataset.trouble, 'delayed');
      assert.equal(pod.querySelector('.dispatch-logo-badge').dataset.trouble, 'delayed');
      assert.match(pod.querySelector('.dispatch-provider-button').getAttribute('aria-label'), /: Signal delayed$/);
    }
  });
});

test('more runs than fit one row: every run is present with its own title and wire, nothing merged or counted away', async () => {
  const runs = Array.from({length: 23}, (_, i) => ({taskId: `t${i}`, executor: i % 3 === 0 ? 'codex' : 'claude-code',
    title: `Concurrent task number ${i}`, kind: i % 4 === 0 ? 'qa' : 'task', startedAt: ago((30 - i) * 1000), requestedModel: 'claude-fable-5-1'}));
  await mounted({now: NOW, view: laneView(runs)}, container => {
    const shown = [...container.querySelectorAll('.dispatch-run')];
    assert.equal(shown.length, 23);
    assert.deepEqual(shown.map(r => r.dataset.run).sort(), runs.map(r => r.taskId).sort());
    for (const r of runs) assert.equal(container.querySelector(`[data-run="${r.taskId}"]`).getAttribute('title').split('\n')[0], r.title);
    assert.doesNotMatch(container.querySelector('[data-provider="claude-code"]').textContent, /\+\d+ more|and \d+ more/);
    assert.equal(container.querySelectorAll('path[data-wire="run"]').length, 23);
    assert.equal(container.querySelectorAll('path[data-wire="run-flow"].module-flow').length, 23);
  });
});

test('work flows on the wires of busy providers only; an idle provider collapses to no run list', async () => {
  await mounted({now: NOW, view: laneView([{taskId: 'a', executor: 'codex', title: 'Only run', kind: 'task', startedAt: ago(2_000)}])}, container => {
    const flowing = [...container.querySelectorAll('path[data-wire="spoke-flow"].module-flow')].map(p => p.parentElement.dataset.wires);
    assert.deepEqual(flowing, ['codex']);
    const idle = container.querySelector('[data-provider="claude-code"]');
    assert.equal(idle.dataset.expanded, 'false');
    assert.equal(idle.querySelector('.dispatch-runs'), null);
    assert.match(idle.querySelector('.dispatch-provider-button').getAttribute('aria-label'), /Standing by/);
    assert.equal(container.querySelectorAll('[data-wires="claude-code"] path[data-wire="run"]').length, 0);
  });
});

test('the four named vendors draw their logo file; OpenRouter and an unknown worker keep a glyph', async () => {
  const extra = laneView([]);
  const withFuture = {...extra, executors: [...extra.executors, {name: 'openrouter', label: 'OpenRouter', runs: [], slots: 1, free: 1, suspended: false},
    {name: 'future-worker', label: 'Future worker', runs: [], slots: 1, free: 1, suspended: false}]};
  await mounted({view: withFuture}, container => {
    for (const [id, src] of [['claude-code', '/brand/claude-color.svg'], ['antigravity', '/brand/antigravity-color.svg']])
      assert.equal(container.querySelector(`[data-provider="${id}"] img[data-logo]`).getAttribute('src'), src);
    assert.match(container.querySelector('[data-provider="codex"] [data-logo="codex"]').style.mask ?? container.querySelector('[data-provider="codex"] [data-logo="codex"]').getAttribute('style'), /\/brand\/codex\.svg/);
    assert.ok(container.querySelector('.dispatch-local [data-logo="local-llm"]'));
    assert.equal(container.querySelector('[data-provider="openrouter"] [data-logo]'), null);
    assert.equal(container.querySelector('[data-provider="openrouter"] .dispatch-logo-glyph').textContent, '↗');
    assert.equal(container.querySelector('[data-provider="future-worker"] .dispatch-logo-glyph').textContent, 'F');
  });
});

// Praxis accepts an Antigravity verdict writer since 2026-12-10 and says so in
// the arbiter state's seats; "auto" still alternates Claude Code and Codex.
test('Antigravity gets an arbiter pin when Praxis lists its seat, and its title says auto alternates Claude Code and Codex', async () => {
  const pinned = [];
  const arbiter = {preference: 'cli:antigravity', next: 'cli:antigravity',
    seats: ['cli:claude-code', 'cli:codex', 'cli:antigravity'], autoSeats: ['cli:claude-code', 'cli:codex']};
  await mounted({arbiter, onSetArbiter: seat => pinned.push(seat)}, async container => {
    const pin = container.querySelector('[data-provider="antigravity"] .dispatch-arbiter');
    assert.ok(pin, 'the Antigravity lane has a pin');
    assert.equal(pin.getAttribute('aria-pressed'), 'true');
    assert.equal(pin.dataset.selected, 'true');
    assert.equal(pin.getAttribute('aria-label'), 'Release Antigravity arbiter pin');
    assert.equal(pin.getAttribute('title'), 'Pinned verdict writer · click for auto rotation, which alternates Claude Code and Codex');
    await act(async () => pin.click());
    assert.deepEqual(pinned, ['cli:antigravity']);
    const codex = container.querySelector('[data-provider="codex"] .dispatch-arbiter');
    assert.equal(codex.getAttribute('aria-pressed'), 'false');
    assert.equal(codex.getAttribute('title'), 'Pin as verdict writer');
  });
  await mounted({arbiter: {...arbiter, preference: 'auto', next: 'cli:codex'}, onSetArbiter() {}}, async container => {
    const pin = container.querySelector('[data-provider="antigravity"] .dispatch-arbiter');
    assert.equal(pin.getAttribute('aria-pressed'), 'false');
    assert.equal(pin.dataset.selected, 'false');
    assert.equal(pin.getAttribute('aria-label'), 'Pin Antigravity as council arbiter');
    assert.equal(pin.getAttribute('title'), 'Pin as verdict writer · auto rotation alternates Claude Code and Codex');
    assert.equal(container.querySelector('[data-provider="codex"] .dispatch-arbiter').getAttribute('title'), 'Next verdict writer · click to pin');
  });
});

test('an arbiter state without seats (a Praxis older than 2026-12-10) keeps the pins on Claude Code and Codex only', async () => {
  await mounted({arbiter: {preference: 'auto', next: 'cli:claude-code'}, onSetArbiter() {}}, async container => {
    assert.equal(container.querySelector('[data-provider="antigravity"] .dispatch-arbiter'), null);
    assert.ok(container.querySelector('[data-provider="codex"] .dispatch-arbiter'));
    assert.equal(container.querySelector('[data-provider="claude-code"] .dispatch-arbiter').getAttribute('title'), 'Next verdict writer · click to pin');
  });
});

test('the local model is a logo node at the foot of the provider column, on its own spoke from the hub, with no arbiter pin and no pill row', async () => {
  const opened = [];
  const arbiter = {preference: 'auto', next: 'cli:codex', seats: ['cli:claude-code', 'cli:codex']};
  await mounted({local: {summary: '1 resident', busy: false}, arbiter, onSetArbiter() {}, onInspect: id => opened.push(id)}, async container => {
    const column = container.querySelector('.dispatch-column');
    const node = container.querySelector('.dispatch-local');
    // In the provider column, after every executor; not a row of the map's own grid any more.
    assert.equal(column.lastElementChild, node);
    assert.equal([...container.querySelector('.dispatch-map').children].includes(node), false);
    assert.equal(container.querySelectorAll('.dispatch-local').length, 1);
    // Drawn as an executor is: the logo alone (the LM Studio mark), no visible words, no pin, no run list.
    const button = node.querySelector('.dispatch-provider-button');
    assert.deepEqual([...button.children].map(c => c.className), ['dispatch-logo']);
    assert.equal(button.textContent.trim(), '');
    assert.ok(button.querySelector('.dispatch-logo [data-logo="local-llm"]'));
    assert.equal(node.querySelector('.dispatch-arbiter'), null);
    assert.ok(container.querySelector('[data-provider="codex"] .dispatch-arbiter'), 'the CLI lanes keep their pin');
    assert.equal(node.querySelector('.dispatch-runs'), null);
    assert.doesNotMatch(container.textContent, /Local LLM/, 'the old pill text is gone');
    // Its summary is spoken and on hover, as an executor's status is.
    assert.equal(button.getAttribute('aria-label'), 'Inspect Local LLM: 1 resident');
    assert.equal(button.getAttribute('title'), 'Local LLM: 1 resident. Open the local model inspector');
    assert.equal(button.getAttribute('aria-haspopup'), 'dialog');
    // Idle: slate ring, a still dashed spoke that takes the executors' curve from the hub.
    assert.equal(node.dataset.active, 'false');
    assert.equal(node.style.getPropertyValue('--module-color'), '#64748b');
    const wire = container.querySelector('.dispatch-wires path[data-wire="local"]');
    assert.ok(wire);
    assert.match(wire.getAttribute('d'), /^M-?\d+ -?\d+ C/);
    assert.equal(wire.getAttribute('fill'), 'none');
    assert.equal(wire.getAttribute('stroke-dasharray'), '3 7');
    assert.equal(wire.getAttribute('stroke'), '#334155');
    assert.equal(wire.classList.contains('module-flow'), false);
    await act(async () => button.click());
    assert.deepEqual(opened, ['local-llm']);
  });
  // Busy: green ring and glow, and work flows along its spoke.
  await mounted({local: {summary: 'Knowledge ingestion · 3 of 9 finished', busy: true}}, container => {
    const node = container.querySelector('.dispatch-local');
    assert.equal(node.dataset.active, 'true');
    assert.equal(node.style.getPropertyValue('--module-color'), '#34d399');
    assert.equal(node.dataset.trouble ?? null, null);
    const wire = container.querySelector('.dispatch-wires path[data-wire="local"]');
    assert.equal(wire.getAttribute('stroke'), '#34d399');
    assert.ok(wire.classList.contains('module-flow'));
    assert.match(node.querySelector('button').getAttribute('aria-label'), /: Knowledge ingestion · 3 of 9 finished$/);
  });
  // A stale signal marks it as it marks every executor, and it never reads busy.
  await mounted({available: false, local: {summary: '1 resident', busy: true}}, container => {
    const node = container.querySelector('.dispatch-local');
    assert.equal(node.dataset.active, 'false');
    assert.equal(node.dataset.trouble, 'delayed');
    assert.equal(node.querySelector('.dispatch-logo').dataset.trouble, 'delayed');
    assert.equal(node.querySelector('.dispatch-logo-badge').dataset.trouble, 'delayed');
    assert.equal(node.querySelector('button').getAttribute('aria-label'), 'Inspect Local LLM: Signal delayed');
    assert.equal(container.querySelector('path[data-wire="local"]').classList.contains('module-flow'), false);
  });
});

// Task 2ef98fde (2026-12-12): what runs on the local model is drawn under its node, as an executor's runs are.
test('local work hangs under the Local node as connected rows that open its inspector and never count as CLI runs', async () => {
  const opened = [];
  const row = {key: 'job:a', name: 'Overnight ingestion', source: 'Paper A', step: 'Triage', live: true, model: 'google/gemma-4-31b-qat',
    status: null, workerPaused: false, elapsedMs: 150_000, detail: ['Paper A', 'Step: Triage']};
  const still = {...row, key: 'job:b', name: 'Nightly synthesis', source: null, step: null, live: false, model: null, status: 'no local call now', workerPaused: true, elapsedMs: null, detail: []};
  const local = {summary: 'Knowledge ingestion', busy: true, rows: [row, still]};
  await mounted({local, onInspect: id => opened.push(id)}, async container => {
    const node = container.querySelector('.dispatch-local');
    const buttons = [...node.querySelectorAll('.dispatch-runs > li > button')];
    assert.deepEqual(buttons.map(b => [...b.children].map(c => c.textContent)), [
      ['Overnight ingestion', 'google/gemma-4-31b-qat', 'Triage', '2m', 'Paper A'],
      ['Nightly synthesis', 'no local call now', 'worker paused'],
    ]);
    assert.equal(buttons[0].getAttribute('aria-label'), 'Overnight ingestion; Paper A; Step: Triage; running 2m. Open the local model inspector');
    // Every row is wired to the logo; only the row with a call in flight flows.
    const wires = [...container.querySelectorAll('[data-local-run-wire]')];
    assert.deepEqual(wires.map(w => [w.dataset.localRunWire, w.querySelectorAll('.module-flow').length]), [['job:a', 1], ['job:b', 0]]);
    for (const b of buttons) await act(async () => b.click());
    assert.deepEqual(opened, ['local-llm', 'local-llm']);
    assert.equal(container.querySelector('.dispatch-map').dataset.runs, '0');
    assert.match(container.querySelector('.dispatch-capacity-readout').textContent, /^1\/3 lanes/);
  });
  await mounted({local: {...local, busy: false, rows: [still]}}, container => {
    assert.equal(container.querySelector('.dispatch-local').dataset.active, 'false');
    assert.equal(container.querySelector('path[data-wire="local"]').classList.contains('module-flow'), false);
  });
  // A stale signal says nothing about current work.
  await mounted({local, available: false}, container => assert.equal(container.querySelectorAll('[data-local-run]').length, 0));
});

// Task a17b5209 (2026-12-07): a system agent run read "unknown". It now reads as
// the agent, what its caller declared it is doing, the subject linked to its page,
// the model and the time it started; a run whose caller declared nothing says so.
test('a system agent run reads as its agent, its declared purpose with the subject linked, its model and its start time; an undeclared one says so, never "unknown"', async () => {
  const startedAt = ago(125_000);
  const clock = new Date(Date.parse(startedAt)).toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'});
  await mounted({now: NOW, agentLookup: {projectName: id => id === 'proj-bowery' ? 'Bowery Princes' : undefined}, view: laneView([
    {taskId: 'agent-document-decisions-1765131900000', executor: 'codex', title: 'Agent: document-decisions', kind: 'agent', startedAt, model: 'gpt-5.5',
      agentRun: {agent: 'document-decisions', purpose: {
        summary: "Carry out Robert's answers to the decisions in a document he reviewed",
        subject: {kind: 'document', id: 'doc-41', title: 'Bowery Princes site design', projectId: 'proj-bowery'},
        trigger: 'Robert finished his review and answered the open decisions'}}},
    {taskId: 'agent-morning-routine-1765131900001', executor: 'codex', title: 'Agent: morning-routine', kind: 'agent', startedAt: ago(60_000),
      agentRun: {agent: 'morning-routine', purpose: null}},
    {taskId: 'agent-system-1765131900002', executor: 'codex', title: 'Agent: system', kind: 'agent', startedAt: ago(30_000)},
  ])}, async container => {
    const pod = container.querySelector('[data-provider="codex"]');
    const items = [...pod.querySelectorAll('.dispatch-runs > li')];
    assert.equal(items.length, 3, 'every agent run keeps its own node');
    const [declared, undeclared, bare] = items;

    // Declared: the agent's name heads the node, the model is the one recorded, and the purpose line follows.
    const node = declared.querySelector('.dispatch-run');
    assert.equal(node.dataset.role, 'agent');
    assert.equal(node.firstElementChild.className, 'dispatch-run-standin dispatch-run-agent');
    assert.equal(node.firstElementChild.textContent, 'document-decisions');
    assert.equal(node.querySelector('.dispatch-run-model').textContent, 'gpt-5.5');
    assert.match(node.getAttribute('aria-label'), /^document-decisions agent: Carry out Robert's answers to the decisions in a document he reviewed; Document: Bowery Princes site design; project Bowery Princes; started because Robert finished his review/);
    assert.match(node.getAttribute('aria-label'), new RegExp(`started ${clock}`));
    const line = declared.querySelector('.dispatch-run-purpose');
    assert.equal(line.dataset.declared, 'true');
    assert.equal(line.querySelector('.dispatch-run-summary').textContent, "Carry out Robert's answers to the decisions in a document he reviewed");
    assert.equal(line.querySelector('.dispatch-run-summary').getAttribute('title'), 'Started because Robert finished his review and answered the open decisions');
    const subject = line.querySelector('a.dispatch-run-subject');
    assert.equal(subject.getAttribute('href'), '/documents/doc-41');
    assert.equal(subject.textContent, 'Document: Bowery Princes site design');
    const project = line.querySelector('a.dispatch-run-project');
    assert.equal(project.getAttribute('href'), '/project/proj-bowery');
    assert.equal(project.textContent, 'Project: Bowery Princes');
    assert.equal(line.querySelector('.dispatch-run-since').textContent, `since ${clock}`);
    // The link sits beside the node's button, never inside it.
    assert.equal(node.querySelector('a'), null);

    // Undeclared: the agent is named, the purpose says it was not declared; no model on the record says that in words.
    for (const [item, agent] of [[undeclared, 'morning-routine'], [bare, 'System agent']]) {
      const n = item.querySelector('.dispatch-run');
      assert.equal(n.firstElementChild.textContent, agent);
      const l = item.querySelector('.dispatch-run-purpose');
      assert.equal(l.dataset.declared, 'false');
      assert.equal(l.querySelector('.dispatch-run-summary').textContent, 'Purpose not declared');
      assert.equal(l.querySelector('a'), null);
      assert.equal(n.querySelector('.dispatch-run-model').textContent, 'model not reported');
      assert.doesNotMatch(item.textContent, /unknown/i);
      assert.doesNotMatch(n.getAttribute('aria-label'), /unknown/i);
      assert.doesNotMatch(n.getAttribute('title'), /unknown/i);
    }
  });
});

// QA round 1 on task a17b5209: a subject or project with no name to show is
// labelled by its whole declared id on the panel, never a shortened one.
test('an agent run whose subject has no title shows the whole declared ids, linked', async () => {
  const id = '8d41c0f2-3a5e-4b7d-9c21-6f0e2a9b7c13';
  const projectId = 'c11f3f92-0645-4746-a7d3-0b0722e5a2d3';
  await mounted({now: NOW, view: laneView([
    {taskId: 'agent-document-decisions-1765131900003', executor: 'codex', title: 'Agent: document-decisions', kind: 'agent', startedAt: ago(40_000), model: 'gpt-5.5',
      agentRun: {agent: 'document-decisions', purpose: {summary: "Carry out Robert's answers to the decisions in a document he reviewed", subject: {kind: 'document', id, projectId}}}},
  ])}, container => {
    const line = container.querySelector('[data-provider="codex"] .dispatch-run-purpose');
    const subject = line.querySelector('a.dispatch-run-subject');
    assert.equal(subject.textContent, `Document: ${id}`);
    assert.equal(subject.getAttribute('href'), `/documents/${id}`);
    const project = line.querySelector('a.dispatch-run-project');
    assert.equal(project.textContent, `Project: ${projectId}`);
    assert.equal(project.getAttribute('href'), `/project/${projectId}`);
    const node = container.querySelector('[data-provider="codex"] .dispatch-run');
    assert.match(node.getAttribute('aria-label'), new RegExp(`Document: ${id}; project ${projectId}; `));
  });
});
