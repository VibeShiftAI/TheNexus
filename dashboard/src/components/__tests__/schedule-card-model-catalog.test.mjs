// The day approval card says when a worker's model list is stale or missing
// (one note per worker the slate uses, with Praxis's reason and the next step;
// a missing registry is said once, naming each worker), and the Monday QA
// spot-audit names the author and reviewer
// CLIs, or says which one was not recorded, instead of a bare "?".
import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import { ScheduleHitlCard, BoardMaintenanceHitlCard } from '../schedule-hitl-card.tsx';
import { resetAvailableModels } from '../../hooks/use-available-models.ts';
import { MODEL_REGISTRY } from '../../../test/fixtures/model-registry.mjs';

const REFRESH = 'curl -X POST http://127.0.0.1:54322/api/models/available/refresh';

const slot = (n, executor) => ({
    slotNumber: n, nexusTaskId: `task-${n}`, title: `Task ${n}`, workspace: '/Volumes/Projects/Example',
    estimatedMinutes: 30, startTime: '2026-12-10T14:00:00.000Z', executor,
});
const dayRequest = {
    id: 'day-2026-12-10',
    metadata: {
        kind: 'day-schedule', date: '2026-12-10', nightlySummary: null,
        slots: [slot(1, 'antigravity'), slot(2, 'claude-code'), slot(3, 'antigravity')],
    },
};

function stubFetch(t, registryResponse) {
    t.mock.method(globalThis, 'fetch', async (url) => {
        const path = String(url);
        if (path === '/api/model-control/available-models') return registryResponse();
        return Response.json({ error: 'offline in this test' }, { status: 503 });
    });
}

async function mount(t, element) {
    resetAvailableModels();
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    t.after(() => { act(() => root.unmount()); container.remove(); resetAvailableModels(); });
    await act(async () => root.render(element));
    for (let i = 0; i < 4; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    return container;
}

const notes = (container) => [...container.querySelectorAll('[data-model-catalog]')];

test('a stale Antigravity list is named once under the slate with Praxis\'s reason, the last read and the refresh command; a fresh Claude Code list adds nothing', async (t) => {
    const stale = {
        ...MODEL_REGISTRY,
        executors: {
            ...MODEL_REGISTRY.executors,
            antigravity: { ...MODEL_REGISTRY.executors.antigravity, stale: '`agy models` failed: timed out', fetchedAt: '2026-12-08T10:15:00.000Z' },
        },
    };
    stubFetch(t, () => Response.json(stale));
    const container = await mount(t, createElement(ScheduleHitlCard, { request: dayRequest, resolving: false, onResolve: async () => {} }));

    const shown = notes(container);
    assert.deepEqual(shown.map((n) => [n.dataset.executor, n.dataset.modelCatalog]), [['antigravity', 'stale']], 'two Antigravity slots share one note');
    assert.match(
        shown[0].textContent,
        /^Antigravity model list is stale: `agy models` failed: timed out; last read .+\. Praxis reads each CLI's list again at its daily Executor CLI and model check \(5:15 AM ET\); to read it now, run curl -X POST http:\/\/127\.0\.0\.1:54322\/api\/models\/available\/refresh on the Mac running Praxis\.$/,
    );
    assert.equal(shown[0].querySelector('code')?.textContent ?? null, REFRESH);
    assert.doesNotMatch(container.textContent, /No model list/, 'a stale list still offers its models');
});

test('with no registry the card says why once, naming each worker the slate uses, each slot\'s model menu points at the note, and a worker change updates the note', async (t) => {
    const reason = 'no model registry file at /Volumes/Projects/Praxis/data/model-registry.json (Praxis has not written one yet)';
    stubFetch(t, () => Response.json({ error: reason }, { status: 404 }));
    const container = await mount(t, createElement(ScheduleHitlCard, { request: dayRequest, resolving: false, onResolve: async () => {} }));

    let shown = notes(container);
    assert.deepEqual(shown.map((n) => [n.dataset.executor, n.dataset.modelCatalog]), [['antigravity claude-code', 'missing']], 'the same reason and step are said once');
    assert.equal(
        shown[0].textContent,
        `Antigravity and Claude Code model lists are missing: ${reason}. Praxis builds the model registry when it starts and at its daily Executor CLI and model check (5:15 AM ET); to build it now, run ${REFRESH} on the Mac running Praxis.`,
    );

    const pointers = [...container.querySelectorAll('option[value="__model-list-missing"]')];
    assert.equal(pointers.length, 3, 'every slot model menu says the list is missing');
    assert.ok(pointers.every((o) => o.textContent === 'No model list: see the note below' && o.disabled));

    // Slot 2 moves from Claude Code to Codex: the note follows the worker.
    const workerSelect = [...container.querySelectorAll('tbody tr')]
        .find((row) => row.textContent.includes('Task 2'))
        .querySelector('select');
    await act(async () => {
        workerSelect.value = 'codex';
        workerSelect.dispatchEvent(new window.Event('change', { bubbles: true }));
    });
    shown = notes(container);
    assert.deepEqual(shown.map((n) => n.dataset.executor), ['antigravity codex']);
    assert.match(shown[0].textContent, /^Antigravity and Codex model lists are missing: no model registry file at /);
});

test('different problems keep one note per worker the slate uses', async (t) => {
    const { 'claude-code': _claude, ...withoutClaude } = MODEL_REGISTRY.executors;
    const mixed = {
        ...MODEL_REGISTRY,
        executors: { ...withoutClaude, antigravity: { ...MODEL_REGISTRY.executors.antigravity, stale: '`agy models` failed: timed out', fetchedAt: '2026-12-08T10:15:00.000Z' } },
    };
    stubFetch(t, () => Response.json(mixed));
    const container = await mount(t, createElement(ScheduleHitlCard, { request: dayRequest, resolving: false, onResolve: async () => {} }));
    assert.deepEqual(notes(container).map((n) => [n.dataset.executor, n.dataset.modelCatalog]), [['antigravity', 'stale'], ['claude-code', 'missing']]);
    assert.match(notes(container)[1].textContent, /^Claude Code model list is missing: the model registry Praxis wrote has no Claude Code entry\. /);
});

test('the QA spot-audit names the author and reviewer CLIs, and says "not recorded" instead of "?" when Praxis has none', async (t) => {
    stubFetch(t, () => Response.json({ error: 'offline in this test' }, { status: 503 }));
    const request = {
        id: 'maint-2026-12-07',
        metadata: {
            kind: 'board-maintenance', date: '2026-12-07',
            qaSpotAudit: [
                { origTaskId: 'aaaaaaaa-1111', title: 'Known pair', author: 'antigravity', reviewer: 'codex', reviewedAt: '2026-12-05T15:00:00.000Z' },
                { origTaskId: 'bbbbbbbb-2222', title: 'Unknown pair', author: null, reviewer: null, reviewedAt: '2026-12-05T16:00:00.000Z' },
            ],
        },
    };
    const container = await mount(t, createElement(BoardMaintenanceHitlCard, { request, resolving: false, onResolve: async () => {} }));

    const line = (title) => [...container.querySelectorAll('li')].find((li) => li.textContent.includes(title)).textContent;
    assert.match(line('Known pair'), /aaaaaaaa · by Antigravity · reviewed by Codex · /);
    assert.match(line('Unknown pair'), /bbbbbbbb · author not recorded · reviewer not recorded · /);
    assert.doesNotMatch(container.textContent, /by \?|reviewed by \?/);
});
