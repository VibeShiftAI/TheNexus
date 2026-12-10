// Praxis's bench catalog holds exactly the seats it accepts, Antigravity's
// Gemini models included, and it refuses to save a bench naming any other
// (bench-config.ts). A saved seat that left the catalog, such as an
// Antigravity model agy stopped listing, is flagged on its chip and named in
// words with what to do, before a save is refused.
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { CouncilBenchControls } from '../council-bench-controls.tsx';

const seat = (id, label, kind = 'cli') => ({ id, kind, label, ...(kind === 'cli' ? { model: id.split('/')[1] } : {}) });
const NEON = seat('cli:antigravity/gemini-4-neon', 'Antigravity · Gemini 4 Neon');
const ASTRA = seat('cli:codex/gpt-6-astra', 'Codex · GPT-6 Astra');
const OPUS = seat('cli:claude-code/claude-opus-5-5', 'Claude Code · Claude Opus 5.5');
// agy no longer lists this one, so Praxis leaves it out of the catalog.
const RETIRED = seat('cli:antigravity/gemini-4-argon', 'Antigravity · gemini-4-argon');
const BEST_FREE = seat('openrouter:best-free', 'Best free model (today: Example)', 'openrouter');
const CATALOG = { cli: [ASTRA, OPUS, NEON], openrouter: [BEST_FREE] };

async function render(t, benches) {
    t.mock.method(globalThis, 'fetch', async () => Response.json({ benches, catalog: CATALOG, defaultPreset: benches[0].name }));
    const node = document.createElement('div');
    document.body.append(node);
    const root = createRoot(node);
    await act(async () => root.render(React.createElement(CouncilBenchControls)));
    return { node, async unmount() { await act(async () => root.unmount()); node.remove(); } };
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
