// Praxis's bench catalog holds the seats it accepts, Antigravity's Gemini
// models included, and it refuses to save a bench naming any other
// (bench-config.ts); the best-free seat may be a reference but never the
// aggregator. A saved seat that left the catalog, such as an Antigravity model
// agy stopped listing, is flagged on its chip and named in words with what to
// do, before a save is refused, and so is a saved best-free aggregator. Praxis
// lists the CLI seats from the model registry, so a stale or missing CLI list
// is said on the card.
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { CouncilBenchControls } from '../council-bench-controls.tsx';
import { resetAvailableModels } from '../../hooks/use-available-models.ts';
import { MODEL_REGISTRY } from '../../../test/fixtures/model-registry.mjs';

const seat = (id, label, kind = 'cli') => ({ id, kind, label, ...(kind === 'cli' ? { model: id.split('/')[1] } : {}) });
const NEON = seat('cli:antigravity/gemini-4-neon', 'Antigravity · Gemini 4 Neon');
const ASTRA = seat('cli:codex/gpt-6-astra', 'Codex · GPT-6 Astra');
const OPUS = seat('cli:claude-code/claude-opus-5-5', 'Claude Code · Claude Opus 5.5');
// agy no longer lists this one, so Praxis leaves it out of the catalog.
const RETIRED = seat('cli:antigravity/gemini-4-argon', 'Antigravity · gemini-4-argon');
const BEST_FREE = seat('openrouter:best-free', 'Best free model (today: Example)', 'openrouter');
const CATALOG = { cli: [ASTRA, OPUS, NEON], openrouter: [BEST_FREE] };

// `registry` is what /api/model-control/available-models returns (the card's list notes read it).
async function render(t, benches, { registry = MODEL_REGISTRY } = {}) {
    resetAvailableModels();
    t.mock.method(globalThis, 'fetch', async (url) => String(url) === '/api/model-control/available-models'
        ? Response.json(registry)
        : Response.json({ benches, catalog: CATALOG, defaultPreset: benches[0].name }));
    const node = document.createElement('div');
    document.body.append(node);
    const root = createRoot(node);
    await act(async () => root.render(React.createElement(CouncilBenchControls)));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    return { node, async unmount() { await act(async () => root.unmount()); node.remove(); resetAvailableModels(); } };
}

test('an Antigravity seat agy no longer lists is flagged and named, with the save refusal and the fix', async (t) => {
    const view = await render(t, [{ name: 'council-default', isDefault: true, references: [NEON, RETIRED, ASTRA], aggregator: OPUS }]);
    try {
        const flagged = [...view.node.querySelectorAll('[data-unavailable]')];
        assert.deepEqual(flagged.map((chip) => chip.querySelector('.font-semibold').textContent), ['Antigravity · gemini-4-argon']);
        assert.equal(flagged[0].getAttribute('title'), 'cli:antigravity/gemini-4-argon: not on the council seat list Praxis offers now');
        const warning = view.node.querySelector('[data-unavailable-seats]').textContent;
        assert.match(warning, /^Antigravity · gemini-4-argon is not on the council seat list Praxis offers now/);
        assert.match(warning, /its CLI no longer lists the model, or it is not a council model/);
        assert.match(warning, /Praxis refuses to save this bench until you remove or replace it\./);
        // A listed Antigravity seat is an ordinary subscription chip.
        const neon = [...view.node.querySelectorAll('span[title]')].find((s) => s.getAttribute('title') === NEON.id);
        assert.ok(neon && !neon.hasAttribute('data-unavailable'));
    } finally {
        await view.unmount();
    }
});

test('removing the unlisted seat clears the warning', async (t) => {
    const view = await render(t, [{ name: 'council-default', isDefault: true, references: [NEON, RETIRED], aggregator: OPUS }]);
    try {
        const remove = view.node.querySelector('button[aria-label="Remove Antigravity · gemini-4-argon"]');
        await act(async () => remove.click());
        assert.equal(view.node.querySelector('[data-unavailable-seats]'), null);
        assert.equal(view.node.querySelector('[data-unavailable]'), null);
        assert.match(view.node.textContent, /unsaved changes/);
    } finally {
        await view.unmount();
    }
});

test('an aggregator off the seat list is named too; a bench of listed seats shows no warning', async (t) => {
    const view = await render(t, [
        { name: 'council-default', isDefault: true, references: [NEON, ASTRA], aggregator: RETIRED },
        { name: 'council-problem', isDefault: false, references: [OPUS, BEST_FREE], aggregator: NEON },
    ]);
    try {
        const warnings = [...view.node.querySelectorAll('[data-unavailable-seats]')];
        assert.equal(warnings.length, 1, 'only the bench with an unlisted seat warns');
        assert.match(warnings[0].textContent, /^Antigravity · gemini-4-argon is not on the council seat list/);
    } finally {
        await view.unmount();
    }
});

test('the aggregator menu offers subscription CLI seats only, and a saved best-free aggregator is named with the save refusal', async (t) => {
    const view = await render(t, [{ name: 'council-default', isDefault: true, references: [NEON, ASTRA], aggregator: BEST_FREE }]);
    try {
        const aggregator = () => [...view.node.querySelectorAll('select')].find((s) => s.closest('div').textContent.includes('Aggregator'));
        assert.deepEqual([...aggregator().querySelectorAll('option')].map((o) => [o.value, o.textContent]), [
            [ASTRA.id, 'Codex · GPT-6 Astra (subscription)'],
            [OPUS.id, 'Claude Code · Claude Opus 5.5 (subscription)'],
            [NEON.id, 'Antigravity · Gemini 4 Neon (subscription)'],
            [BEST_FREE.id, 'Best free model (today: Example)'],
        ], 'the saved best-free aggregator stays visible after the CLI seats, so a save does not drop it unseen');
        assert.equal(aggregator().value, BEST_FREE.id);
        assert.equal(
            view.node.querySelector('[data-free-aggregator]').textContent,
            'Best free model (today: Example) cannot write the verdict: Praxis takes only a subscription CLI seat as the aggregator, and refuses to save this bench until you pick one above.',
        );
        assert.equal(view.node.querySelector('[data-unavailable-seats]'), null, 'it is on the seat list, as a reference');

        // Picking a CLI seat clears the warning, and best-free is no longer offered there.
        await act(async () => {
            const select = aggregator();
            Object.getOwnPropertyDescriptor(Object.getPrototypeOf(select), 'value').set.call(select, OPUS.id);
            select.dispatchEvent(new window.Event('change', { bubbles: true }));
        });
        assert.equal(view.node.querySelector('[data-free-aggregator]'), null);
        assert.ok(![...aggregator().querySelectorAll('option')].some((o) => o.value === BEST_FREE.id));
        // The best-free seat is still offered as a reference.
        assert.ok([...view.node.querySelectorAll('optgroup[label="OpenRouter (free)"] option')].some((o) => o.value === BEST_FREE.id));
    } finally {
        await view.unmount();
    }
});

test('a stale Antigravity list is named on the council card with its next step; fresh lists add nothing', async (t) => {
    const benches = [{ name: 'council-default', isDefault: true, references: [NEON, ASTRA], aggregator: OPUS }];
    const fresh = await render(t, benches);
    try {
        assert.equal(fresh.node.querySelectorAll('[data-model-catalog]').length, 0);
    } finally {
        await fresh.unmount();
    }

    const agy = { ...MODEL_REGISTRY.executors.antigravity, stale: '`agy models` failed: timed out', fetchedAt: '2026-12-08T10:15:00.000Z' };
    const view = await render(t, benches, { registry: { ...MODEL_REGISTRY, executors: { ...MODEL_REGISTRY.executors, antigravity: agy } } });
    try {
        const notes = [...view.node.querySelectorAll('[data-model-catalog]')];
        assert.deepEqual(notes.map((n) => [n.getAttribute('data-model-catalog'), n.getAttribute('data-executor')]), [['stale', 'antigravity']]);
        assert.ok(notes[0].textContent.startsWith('Antigravity model list is stale: `agy models` failed: timed out; last read '));
        assert.ok(notes[0].textContent.endsWith('to read it now, run curl -X POST http://127.0.0.1:54322/api/models/available/refresh on the Mac running Praxis.'));
        // The seats stay as saved beside the note.
        assert.ok([...view.node.querySelectorAll('span[title]')].some((s) => s.getAttribute('title') === NEON.id));
    } finally {
        await view.unmount();
    }
});
