import test from 'node:test';
import assert from 'node:assert/strict';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { ChatComposer, ComposerRow } from '../src/components/chat/composer.tsx';

for (const isInline of [true, false]) test((isInline ? 'inline' : 'modal') + ' composer pins the interrupt target while ordinary Send queues', async t => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    t.after(() => { act(() => root.unmount()); host.remove(); });
    const submissions = [];
    const render = (interruptTurnId, loading = false) => act(() => root.render(createElement(ChatComposer, {
        isOpen: true, isInline, loading, attachedCount: 0, isRecording: false, hasAudio: false,
        interruptTurnId, onSend: (...args) => { submissions.push(args); return true; },
    })));
    const button = label => host.querySelector('button[aria-label="' + label + '"]');
    const input = () => host.querySelector('textarea');
    function type(text) {
        act(() => {
            Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set.call(input(), text);
            input().dispatchEvent(new window.Event('input', { bubbles: true }));
        });
    }
    render(null);
    assert.equal(button('Interrupt reply'), null);
    render('old-turn');
    type('Wait your turn');
    act(() => button('Send message').click());
    assert.deepEqual(submissions[0].filter(Boolean), ['Wait your turn']);
    assert.ok(button('Interrupt reply'));
    act(() => button('Interrupt reply').click());
    assert.equal(submissions.length, 1, 'arming does not stop a turn or send a blank message');
    render('newer-turn');
    render(null, true);
    assert.equal(input().disabled, false, 'an armed draft can still be sent after its target closes');
    type('Change direction');
    act(() => button('Send interrupt instructions').click());
    assert.deepEqual(submissions[1], ['Change direction', 'old-turn']);
    assert.equal(input().value, '');
});

test('a spoken correction keeps its clip on transcription failure and submits the transcript with the pinned turn on retry', async t => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const originalFetch = globalThis.fetch;
    t.after(() => { globalThis.fetch = originalFetch; act(() => root.unmount()); host.remove(); });
    const submissions = [];
    const audioBlob = new Blob(['a recorded correction'], { type: 'audio/webm' });
    let requests = 0;
    globalThis.fetch = async (url, init) => {
        assert.equal(url, '/api/praxis/transcribe');
        assert.equal(JSON.parse(init.body).audio, btoa('a recorded correction'));
        return ++requests === 1 ? new Response('', { status: 503 }) : Response.json({ text: 'Read the receipt.' });
    };
    act(() => root.render(createElement(ComposerRow, {
        isInline: true, isOpen: true, isRecording: false, interruptTurnId: 'speaking', audioBlob, audioPreviewUrl: 'blob:recorded',
        attachedFiles: [], attachedPreviews: [], recordingTime: 2, onSend: (...args) => { submissions.push(args); return true; },
    })));
    const click = label => host.querySelector('button[aria-label="' + label + '"]').click();
    act(() => click('Interrupt reply'));
    await act(async () => click('Send interrupt instructions'));
    assert.match(host.querySelector('[role=alert]').textContent, /recording is still here/);
    assert.ok(host.querySelector('audio'));
    assert.deepEqual(submissions, []);
    await act(async () => click('Send interrupt instructions'));
    assert.deepEqual(submissions, [['Read the receipt.', 'speaking']]);
});
