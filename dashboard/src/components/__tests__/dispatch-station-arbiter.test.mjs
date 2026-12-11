// Clicking the pinned arbiter seat releases it to "auto". "auto" alternates
// Claude Code and Codex only (Praxis since 2026-12-10), so releasing a pinned
// Antigravity seat must not show Antigravity as the next writer while Praxis
// answers; a seat inside the rotation still switches to auto at once.
import test from 'node:test';
import assert from 'node:assert/strict';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { LiveBoardStateContext } from '../live-board-state.tsx';
import { EMPTY_FRAME_STATE } from '../live-board-state-logic.ts';
import { BridgeActivityProvider } from '../bridge/activity-provider.tsx';
import { DispatchStation } from '../bridge/dispatch-station.tsx';

const SEATS = { seats: ['cli:claude-code', 'cli:codex', 'cli:antigravity'], autoSeats: ['cli:claude-code', 'cli:codex'] };

async function mountStation(t, arbiter, answer) {
    const posted = [];
    let answerPost;
    t.mock.method(globalThis, 'fetch', async (url, init) => {
        const { pathname } = new URL(url, window.location.origin);
        if (pathname === '/api/praxis/council/arbiter') {
            if (init?.method === 'POST') {
                posted.push(JSON.parse(init.body));
                await new Promise((resolve) => { answerPost = resolve; });
                return Response.json(answer);
            }
            return Response.json(arbiter);
        }
        if (pathname === '/api/praxis/council/sessions') return Response.json({ sessions: [] });
        if (pathname.includes('board')) return Response.json([]);
        return Response.json({ benches: [] });
    });
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const live = { ...EMPTY_FRAME_STATE, connected: true, presence: { activity: 'idle' } };
    await act(async () => root.render(
        createElement(LiveBoardStateContext.Provider, { value: live },
            createElement(BridgeActivityProvider, null, createElement(DispatchStation))),
    ));
    const pin = (provider) => host.querySelector(`[data-provider="${provider}"] .dispatch-arbiter`);
    return {
        pin,
        posted,
        answer: () => act(async () => answerPost()),
        async unmount() { await act(async () => root.unmount()); host.remove(); },
    };
}

test('releasing a pinned Antigravity arbiter waits for Praxis to name the next writer instead of showing Antigravity as next', async (t) => {
    const station = await mountStation(t,
        { preference: 'cli:antigravity', next: 'cli:antigravity', ...SEATS },
        { preference: 'auto', next: 'cli:codex', ...SEATS });
    try {
        assert.equal(station.pin('antigravity').getAttribute('aria-pressed'), 'true');
        await act(async () => station.pin('antigravity').click());
        assert.deepEqual(station.posted, [{ preference: 'auto' }]);
        // Praxis has not answered: the pin still reads as pinned, never as auto's next writer.
        assert.equal(station.pin('antigravity').getAttribute('aria-pressed'), 'true');
        assert.equal(station.pin('codex').dataset.selected, 'false');
        await station.answer();
        assert.equal(station.pin('antigravity').getAttribute('aria-pressed'), 'false');
        assert.equal(station.pin('antigravity').dataset.selected, 'false');
        assert.equal(station.pin('codex').dataset.selected, 'true');
        assert.equal(station.pin('codex').getAttribute('title'), 'Next verdict writer · click to pin');
    } finally {
        await station.unmount();
    }
});

test('releasing a pinned Codex arbiter switches to auto at once, Codex still next, as before', async (t) => {
    const station = await mountStation(t,
        { preference: 'cli:codex', next: 'cli:codex', ...SEATS },
        { preference: 'auto', next: 'cli:codex', ...SEATS });
    try {
        await act(async () => station.pin('codex').click());
        assert.deepEqual(station.posted, [{ preference: 'auto' }]);
        assert.equal(station.pin('codex').getAttribute('aria-pressed'), 'false');
        assert.equal(station.pin('codex').dataset.selected, 'true');
        await station.answer();
        assert.equal(station.pin('codex').getAttribute('aria-pressed'), 'false');
    } finally {
        await station.unmount();
    }
});

test('pinning Antigravity shows it pinned at once and posts its seat', async (t) => {
    const station = await mountStation(t,
        { preference: 'auto', next: 'cli:claude-code', ...SEATS },
        { preference: 'cli:antigravity', next: 'cli:antigravity', ...SEATS });
    try {
        await act(async () => station.pin('antigravity').click());
        assert.deepEqual(station.posted, [{ preference: 'cli:antigravity' }]);
        assert.equal(station.pin('antigravity').getAttribute('aria-pressed'), 'true');
        assert.equal(station.pin('claude-code').dataset.selected, 'false');
        await station.answer();
        assert.equal(station.pin('antigravity').getAttribute('aria-pressed'), 'true');
    } finally {
        await station.unmount();
    }
});
