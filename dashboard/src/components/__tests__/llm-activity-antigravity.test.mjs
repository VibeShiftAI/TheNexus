// LLM Activity: Antigravity calls and dispatches wear the Antigravity colour
// the ops canvas uses (#e879f9), not google's blue (the hosted Gemini API is a
// separate lane), and a call with no provider or model says "not recorded"
// instead of a dash.
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import LLMActivityPage from '../../app/llm-activity/page.tsx';

const ANTIGRAVITY = 'rgb(232, 121, 249)'; // #e879f9
const GOOGLE = 'rgb(59, 130, 246)'; // #3b82f6

const call = (extra) => ({
    ts: new Date().toISOString(), caller: 'mcp.claude', provider: 'anthropic', model: 'claude-opus-5-5', tier: null,
    prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, latency_ms: 1200, success: 1, error: null, ...extra,
});

test('Antigravity rows use the Antigravity colour, google rows keep blue, and a missing provider or model is named', async (t) => {
    const originalRO = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
    t.after(() => { globalThis.ResizeObserver = originalRO; });
    const recent = [
        call({ caller: 'dispatch.antigravity', provider: 'antigravity', model: 'Gemini 4 Neon (High)' }),
        call({ caller: 'mcp.antigravity', provider: 'google', model: 'gemini-4-pro' }),
        call({ caller: 'praxis.chat', provider: null, model: null }),
    ];
    t.mock.method(globalThis, 'fetch', async () => Response.json({
        recent,
        aggregates: { since_hours: 24, by_caller: [], by_provider: [], by_model: [], total_calls: recent.length },
    }));
    const node = document.createElement('div');
    document.body.append(node);
    const root = createRoot(node);
    t.after(async () => { await act(async () => root.unmount()); node.remove(); });
    await act(async () => root.render(React.createElement(LLMActivityPage)));
    for (let i = 0; i < 3; i++) await act(async () => { await new Promise((r) => setImmediate(r)); });

    const rows = [...node.querySelectorAll('tbody tr')];
    const cells = (i) => rows[i].querySelectorAll('td');
    const callerChip = (i) => cells(i)[1].querySelector('span');
    const providerSpan = (i) => cells(i)[2].querySelector('span');

    assert.equal(callerChip(0).textContent, 'dispatch.antigravity');
    assert.equal(callerChip(0).style.color, ANTIGRAVITY);
    assert.equal(providerSpan(0).textContent, 'antigravity');
    assert.equal(providerSpan(0).style.color, ANTIGRAVITY);
    assert.equal(cells(0)[2].textContent, 'antigravity / Gemini 4 Neon (High)');

    assert.equal(callerChip(1).style.color, ANTIGRAVITY, 'Antigravity MCP calls share the colour');
    assert.equal(providerSpan(1).style.color, GOOGLE, 'the hosted Gemini API keeps its own blue');

    assert.equal(cells(2)[2].textContent, 'provider not recorded / model not recorded');
    // 0x2014 is U+2014 EM DASH, the placeholder glyph this cell showed before.
    assert.ok(!cells(2)[2].textContent.includes(String.fromCharCode(0x2014)));
});
