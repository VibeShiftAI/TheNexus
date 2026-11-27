/**
 * Photo attachments on the inbox answer card (task 0df94949, 2026-10-24).
 *
 * The card mounts for real (jsdom); the upload API is a fetch stub. These
 * tests pin the flow Robert hit: pick a screenshot, see it, remove it, send
 * it with text; and the recoveries: a refused file, a failed upload and a
 * failed send keep the typed answer and the photo on the card.
 */
// The harness (esbuild TSX loader + jsdom) is imported here as well as by
// `npm test`'s --import, so `node --test <this file>` also runs from the repo
// root. Module caching makes the second import a no-op; the card is imported
// dynamically so the loader is registered before its .tsx source resolves.
import '../../../test/register.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
const { HitlRequestCard } = await import('../hitl-card.tsx');

const request = {
  id: 'ask-robert-photo-fixture', taskId: 'd88e7186', reason: 'explicit_request', requestedAt: '2026-10-24T15:49:05.223Z',
  question: '3. Gmail app, either message: one column, no sideways scrolling, full-width buttons? Attach a screenshot.',
  metadata: { kind: 'ask-robert', subject: 'Status report email: phone screenshots', taskTitle: 'Send status reports as phone-first HTML email', projectName: 'Praxis',
    questions: [{ id: 'q3', prompt: 'Gmail app: one column, full-width buttons? Attach a screenshot.', kind: 'text' }] },
};
const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
const png = (name = 'gmail-screenshot.png') => new File([PNG], name, { type: 'image/png' });
const reference = { fileId: '2a5d0f8e-4d2e-4b0a-9b8e-0c1d2e3f4a5b', url: '/api/chat/files/2a5d0f8e-4d2e-4b0a-9b8e-0c1d2e3f4a5b', mimeType: 'image/png', originalName: 'gmail-screenshot.png', size: PNG.length };
const textareaValue = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;

async function mount(onResolve) {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(React.createElement(HitlRequestCard, { request, resolving: false, onResolve })));
  const settle = () => new Promise((resolve) => setTimeout(resolve, 15));
  return {
    container,
    textarea: () => container.querySelector('textarea'),
    send: () => [...container.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Send Answer' || b.textContent.trim() === 'Uploading photo…'),
    chips: () => [...container.querySelectorAll('[data-hitl-attachment]')].map((li) => li.getAttribute('data-hitl-attachment')),
    notice: () => container.querySelector('[data-hitl-attach-error]')?.textContent ?? null,
    async pick(...files) {
      const input = container.querySelector('[data-hitl-attach-input]');
      Object.defineProperty(input, 'files', { value: files, configurable: true });
      await act(async () => { input.dispatchEvent(new window.Event('change', { bubbles: true })); });
    },
    async type(value) {
      await act(async () => { textareaValue.call(this.textarea(), value); this.textarea().dispatchEvent(new window.Event('input', { bubbles: true })); });
    },
    async click(button) { await act(async () => { button.click(); await settle(); }); },
    async close() { await act(async () => root.unmount()); container.remove(); },
  };
}

function stubUpload(handler) {
  const original = globalThis.fetch;
  const uploads = [];
  globalThis.fetch = async (url, init) => {
    assert.equal(url, '/api/chat/files/upload');
    const file = init.body.get('file');
    uploads.push(file.name);
    return handler(file, uploads.length);
  };
  return { uploads, restore: () => { globalThis.fetch = original; } };
}

test('a screenshot can be picked, seen, removed, picked again and sent with the typed answer', async () => {
  const calls = [];
  const stub = stubUpload(() => Response.json(reference));
  const card = await mount(async (...args) => { calls.push(args); });
  try {
    assert.ok(card.container.querySelector('[data-hitl-attach-button]'), 'the card offers a photo button');
    assert.equal(card.send().disabled, true, 'nothing to send yet');
    await card.pick(png());
    assert.deepEqual(card.chips(), ['gmail-screenshot.png']);
    assert.ok(card.container.querySelector('[data-hitl-attachment] img')?.getAttribute('src'), 'a thumbnail preview is shown');
    assert.equal(card.send().disabled, false, 'a photo alone can be sent');
    await card.click(card.container.querySelector('button[aria-label="Remove gmail-screenshot.png"]'));
    assert.deepEqual(card.chips(), [], 'removed before sending');
    assert.equal(card.send().disabled, true);
    await card.pick(png());
    await card.type('Gmail looks good: one column, full-width buttons.');
    await card.click(card.send());
    assert.deepEqual(stub.uploads, ['gmail-screenshot.png']);
    assert.deepEqual(calls, [[request.id, { choice: undefined, freeText: 'Gmail looks good: one column, full-width buttons.', payload: { attachments: [reference] } }]]);
    assert.equal(card.textarea().value, '', 'the composer clears after a successful send');
    assert.deepEqual(card.chips(), []);
    assert.equal(card.notice(), null);
  } finally { await card.close(); stub.restore(); }
});

test('a failed upload keeps the answer and the photo and does not resolve the question', async () => {
  const calls = [];
  let failing = true;
  const stub = stubUpload(() => failing ? new Response(JSON.stringify({ error: 'disk full' }), { status: 500 }) : Response.json(reference));
  const card = await mount(async (...args) => { calls.push(args); });
  try {
    await card.pick(png());
    await card.type('See the screenshot.');
    await card.click(card.send());
    assert.equal(calls.length, 0, 'the question was not resolved');
    assert.match(card.notice(), /Upload of "gmail-screenshot\.png" failed \(500: disk full\)\. Your answer and photo are still here; try again\./);
    assert.equal(card.textarea().value, 'See the screenshot.');
    assert.deepEqual(card.chips(), ['gmail-screenshot.png']);
    failing = false;
    await card.click(card.send());
    assert.equal(calls.length, 1, 'the retry resolves with the same answer');
    assert.deepEqual(calls[0][1].payload.attachments, [reference]);
    assert.equal(card.notice(), null);
  } finally { await card.close(); stub.restore(); }
});

test('a failed send keeps everything on the card and the retry does not upload the photo twice', async () => {
  let attempt = 0;
  const stub = stubUpload(() => Response.json(reference));
  const card = await mount(async () => { attempt += 1; if (attempt === 1) throw new Error('Resolve failed with 502'); });
  try {
    await card.pick(png());
    await card.type('Attached.');
    await card.click(card.send());
    assert.match(card.notice(), /Your answer was not sent \(Resolve failed with 502\)\. It is still here; try again\./);
    assert.equal(card.textarea().value, 'Attached.');
    assert.deepEqual(card.chips(), ['gmail-screenshot.png']);
    assert.match(card.container.querySelector('[data-hitl-attachment]').textContent, /uploaded/);
    await card.click(card.send());
    assert.equal(attempt, 2);
    assert.deepEqual(stub.uploads, ['gmail-screenshot.png'], 'the already uploaded photo was reused');
    assert.equal(card.textarea().value, '');
  } finally { await card.close(); stub.restore(); }
});

test('an unsupported or oversized file is refused in words and discards nothing', async () => {
  const calls = [];
  const stub = stubUpload(() => { throw new Error('upload must not be attempted'); });
  const card = await mount(async (...args) => { calls.push(args); });
  try {
    await card.type('Typed before picking.');
    await card.pick(new File(['%PDF-1.4'], 'notes.pdf', { type: 'application/pdf' }));
    assert.match(card.notice(), /"notes\.pdf" is not a photo or screenshot/);
    assert.deepEqual(card.chips(), []);
    const huge = new File([PNG], 'huge.png', { type: 'image/png' });
    Object.defineProperty(huge, 'size', { value: 25 * 1024 * 1024 + 1 });
    await card.pick(huge);
    assert.match(card.notice(), /"huge\.png" is 25\.0 MB; photos up to 25\.0 MB can be attached/);
    assert.deepEqual(card.chips(), []);
    assert.equal(card.textarea().value, 'Typed before picking.');
    await card.pick(png('ok.png'));
    assert.deepEqual(card.chips(), ['ok.png']);
    assert.equal(card.notice(), null, 'a good pick clears the refusal');
    assert.equal(calls.length, 0);
  } finally { await card.close(); stub.restore(); }
});

test('text-only and choice answers send exactly what they sent before', async () => {
  const calls = [];
  const stub = stubUpload(() => { throw new Error('upload must not be attempted'); });
  const choice = { ...request, options: ['approve', 'reject'] };
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(React.createElement(HitlRequestCard, { request: choice, resolving: false, onResolve: async (...args) => { calls.push(args); } })));
    const textarea = container.querySelector('textarea');
    await act(async () => { textareaValue.call(textarea, 'proceed with the gmail approval'); textarea.dispatchEvent(new window.Event('input', { bubbles: true })); });
    const send = [...container.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Send Answer');
    await act(async () => { send.click(); await new Promise((r) => setTimeout(r, 10)); });
    const approve = [...container.querySelectorAll('button')].find((b) => b.textContent.trim() === 'approve');
    await act(async () => { approve.click(); await new Promise((r) => setTimeout(r, 10)); });
    assert.deepEqual(calls, [
      [request.id, { choice: undefined, freeText: 'proceed with the gmail approval' }],
      [request.id, { choice: 'approve', freeText: undefined }],
    ]);
    assert.equal(stub.uploads.length, 0);
  } finally { await act(async () => root.unmount()); container.remove(); stub.restore(); }
});

/**
 * Choice-only cards (task 6b8ea560, 2026-11-27). Praxis accepts a yellow
 * alert only as hold or transfer and a quota capacity notice only as its
 * acknowledge choice; a typed answer with no choice was refused every time
 * and the card said "try again". These cards now carry the typed text as a
 * note on the chosen option and offer no choice-less send.
 */
const yellowAlert = {
  id: 'yellow-alert-ae1f278d-fixture', taskId: 'ae1f278d', reason: 'explicit_request', requestedAt: '2026-11-27T13:10:00.000Z', priority: 'high',
  question: 'claude-code hit its usage limit on this task. Hold for the original executor, or send it to a similar-tier executor?',
  options: ['Hold for original executor', 'Send to similar-tier executor'],
  metadata: { kind: 'yellow-alert', alertSeverity: 'yellow', executor: 'claude-code', taskTitle: 'Fixture task', projectName: 'Praxis' },
};
const quotaNotice = {
  id: 'quota-yellow-alert-fixture', reason: 'explicit_request', requestedAt: '2026-11-27T13:20:00.000Z',
  question: 'The Codex pool is near its weekly quota.',
  options: ['acknowledged'],
  metadata: { kind: 'quota-yellow-alert', alertSeverity: 'yellow', quotaPool: 'codex' },
};

async function mountRequest(req, onResolve) {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(React.createElement(HitlRequestCard, { request: req, resolving: false, onResolve })));
  const settle = () => new Promise((resolve) => setTimeout(resolve, 15));
  const buttons = () => [...container.querySelectorAll('button')];
  return {
    container,
    textarea: () => container.querySelector('textarea'),
    button: (label) => buttons().find((b) => b.textContent.trim() === label),
    notice: () => container.querySelector('[data-hitl-attach-error]')?.textContent ?? null,
    async type(value) {
      const textarea = container.querySelector('textarea');
      await act(async () => { textareaValue.call(textarea, value); textarea.dispatchEvent(new window.Event('input', { bubbles: true })); });
    },
    async cmdEnter() {
      const textarea = container.querySelector('textarea');
      await act(async () => { textarea.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true })); await settle(); });
    },
    async click(button) { await act(async () => { button.click(); await settle(); }); },
    async close() { await act(async () => root.unmount()); container.remove(); },
  };
}

test('a yellow alert offers no Send Answer and Cmd+Enter posts no choice-less resolution', async () => {
  const calls = [];
  const card = await mountRequest(yellowAlert, async (...args) => { calls.push(args); });
  try {
    await card.type('Hold it, the limit resets in an hour.');
    assert.equal(card.button('Send Answer'), undefined, 'no choice-less Send button on a yellow alert');
    assert.ok(card.container.querySelector('[data-hitl-choice-hint]'), 'the card says the options are the answer');
    assert.match(card.textarea().getAttribute('placeholder'), /Optional note, sent with the option you pick/);
    await card.cmdEnter();
    assert.equal(calls.length, 0, 'Cmd+Enter made no resolve call');
    assert.match(card.notice(), /pick “Hold for original executor” or “Send to similar-tier executor”/);
    assert.doesNotMatch(card.notice(), /try again/i);
    assert.equal(card.textarea().value, 'Hold it, the limit resets in an hour.', 'the typed note is kept');
  } finally { await card.close(); }
});

test('an option chip on a yellow alert sends the choice together with the typed note', async () => {
  const calls = [];
  const card = await mountRequest(yellowAlert, async (...args) => { calls.push(args); });
  try {
    await card.type('Prefer a Codex executor at high effort.');
    await card.click(card.button('Send to similar-tier executor'));
    assert.deepEqual(calls, [[yellowAlert.id, { choice: 'Send to similar-tier executor', freeText: 'Prefer a Codex executor at high effort.' }]]);
    assert.equal(card.textarea().value, '', 'the note clears once sent');
    assert.equal(card.notice(), null);
  } finally { await card.close(); }
});

test('a choice-required refusal names the options and does not say try again', async () => {
  const calls = [];
  const card = await mountRequest(yellowAlert, async (...args) => { calls.push(args); throw new Error('Choose hold or transfer.'); });
  try {
    await card.type('Hold please.');
    await card.click(card.button('Hold for original executor'));
    assert.equal(calls.length, 1);
    assert.equal(
      card.notice(),
      'Your answer was not sent (Choose hold or transfer.). This card only accepts one of its options: pick “Hold for original executor” or “Send to similar-tier executor”. Anything you typed is sent with the option you pick.',
    );
    assert.doesNotMatch(card.notice(), /try again/i);
    assert.equal(card.textarea().value, 'Hold please.', 'the note stays for the next pick');
  } finally { await card.close(); }
});

test('the quota capacity notice follows the same rule: acknowledge is the only answer', async () => {
  const calls = [];
  let refuse = true;
  const card = await mountRequest(quotaNotice, async (...args) => {
    calls.push(args);
    if (refuse) throw new Error('Acknowledge the capacity notice; no task will be dispatched.');
  });
  try {
    await card.type('Seen, thanks.');
    assert.equal(card.button('Send Answer'), undefined, 'no choice-less Send button on a quota notice');
    await card.cmdEnter();
    assert.equal(calls.length, 0, 'Cmd+Enter made no resolve call');
    assert.match(card.notice(), /pick “acknowledged”\./);
    await card.click(card.button('acknowledged'));
    assert.match(card.notice(), /^Your answer was not sent \(Acknowledge the capacity notice; no task will be dispatched\.\)\. This card only accepts one of its options: pick “acknowledged”\./);
    assert.doesNotMatch(card.notice(), /try again/i);
    refuse = false;
    await card.click(card.button('acknowledged'));
    assert.deepEqual(calls, [
      [quotaNotice.id, { choice: 'acknowledged', freeText: 'Seen, thanks.' }],
      [quotaNotice.id, { choice: 'acknowledged', freeText: 'Seen, thanks.' }],
    ]);
  } finally { await card.close(); }
});

test('a plain needs-input question still sends a typed answer with Send Answer and Cmd+Enter', async () => {
  const calls = [];
  const question = {
    id: 'task-question-6b8ea560-fixture', taskId: '6b8ea560', reason: 'explicit_request', requestedAt: '2026-11-27T13:30:00.000Z',
    question: 'Which port should the verify server use?', metadata: { kind: 'task-question', executor: 'claude-code' },
  };
  const card = await mountRequest(question, async (...args) => { calls.push(args); });
  try {
    assert.equal(card.container.querySelector('[data-hitl-choice-hint]'), null, 'no choice-only hint on a free-text card');
    await card.type('Use 4299.');
    await card.click(card.button('Send Answer'));
    await card.type('Or 4300 if taken.');
    await card.cmdEnter();
    assert.deepEqual(calls, [
      [question.id, { choice: undefined, freeText: 'Use 4299.' }],
      [question.id, { choice: undefined, freeText: 'Or 4300 if taken.' }],
    ]);
  } finally { await card.close(); }
});
