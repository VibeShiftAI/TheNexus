// Links in a reviewed HTML document's preview (task a2bbf765). The frame keeps its sandbox exactly as it was (no
// pop-ups, no same origin, no top navigation); a link the reader clicks reaches the viewer as a message from the
// server-added bridge, and the viewer alone decides whether it opens: only from its own preview frame, only with a live
// reader click, only http(s), never to Nexus or a loopback address, always with noopener and noreferrer (or through the
// Android shell's open-external message). The browser-level checks (sandbox enforcement, the opened tab's opener and
// Referer, real destinations) are in scripts/document-review-qa/preview-links-browser-check.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import { PrototypeViewer } from '../document-review/viewers/prototype-viewer.tsx';
import { PREVIEW_LINK_MESSAGE, decidePreviewLink, isLoopbackHost, previewFrameSrc } from '../../lib/preview-links.ts';

const SRC = '/api/documents/doc-1/assets/primary?revision=rev-1';

function mount(props = {}) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => root.render(createElement(PrototypeViewer, { src: SRC, assetKey: 'primary', title: 'Booking options', ...props })));
  return { host, frame: host.querySelector('iframe'), cleanup() { act(() => root.unmount()); host.remove(); } };
}

/** Stub window.open, the page's user activation and (optionally) the Android shell for one test. */
function surface({ active = true, shell = false } = {}) {
  const opened = [];
  const shellMessages = [];
  const originalOpen = window.open;
  const hadActivation = Object.getOwnPropertyDescriptor(window.navigator, 'userActivation');
  window.open = (...args) => { opened.push(args); return null; };
  const activation = { isActive: active, hasBeenActive: active };
  Object.defineProperty(window.navigator, 'userActivation', { value: activation, configurable: true });
  if (shell) {
    window.__NEXUS_MOBILE_SHELL__ = Object.freeze({ platform: 'android', appVersion: '0.6.2', origin: window.location.origin, capabilities: ['navigate', 'open-external'] });
    window.ReactNativeWebView = { postMessage: (data) => shellMessages.push(JSON.parse(data)) };
  }
  return {
    opened, shellMessages, activation,
    restore() {
      window.open = originalOpen;
      if (hadActivation) Object.defineProperty(window.navigator, 'userActivation', hadActivation);
      else delete window.navigator.userActivation;
      delete window.__NEXUS_MOBILE_SHELL__;
      delete window.ReactNativeWebView;
    },
  };
}

async function post(frame, data, { origin = 'null', source = frame.contentWindow } = {}) {
  await act(async () => {
    window.dispatchEvent(new window.MessageEvent('message', { data, origin, source }));
  });
}
const linkMessage = (href) => ({ type: PREVIEW_LINK_MESSAGE, href });
const note = (host) => host.querySelector('[data-prototype-link-note]')?.textContent ?? null;

test('the preview frame keeps its sandbox: scripts and forms only, no pop-ups, same origin or top navigation, no referrer', () => {
  const t = mount();
  try {
    const tokens = t.frame.getAttribute('sandbox').split(/\s+/).sort();
    assert.deepEqual(tokens, ['allow-forms', 'allow-scripts']);
    for (const loosening of ['allow-popups', 'allow-popups-to-escape-sandbox', 'allow-same-origin', 'allow-top-navigation', 'allow-top-navigation-by-user-activation', 'allow-top-navigation-to-custom-protocols', 'allow-modals', 'allow-downloads']) {
      assert.ok(!tokens.includes(loosening), `${loosening} must stay off`);
    }
    assert.equal(t.frame.getAttribute('referrerpolicy'), 'no-referrer');
    // The embedded copy asks for the bridge with its own address; Open full is the plain asset as before.
    const src = new URL(t.frame.getAttribute('src'), 'http://localhost');
    assert.equal(src.pathname, '/api/documents/doc-1/assets/primary');
    assert.equal(src.searchParams.get('revision'), 'rev-1');
    assert.equal(src.searchParams.get('view'), 'prototype');
    assert.match(src.searchParams.get('frame'), /^[0-9a-z-]{8,}$/i);
    assert.equal([...t.host.querySelectorAll('a')].find((a) => a.textContent.includes('Open full')).getAttribute('href'), SRC);
  } finally { t.cleanup(); }
  const again = mount();
  const first = new URL(again.frame.getAttribute('src'), 'http://localhost').searchParams.get('frame');
  again.cleanup();
  const other = mount();
  try {
    assert.notEqual(new URL(other.frame.getAttribute('src'), 'http://localhost').searchParams.get('frame'), first, 'each frame has its own address');
  } finally { other.cleanup(); }
  assert.equal(previewFrameSrc('/a', 't'), '/a?view=prototype&frame=t');
});

test('a reader click on an https link opens it in a new tab with no opener and no referrer', async () => {
  const s = surface();
  const t = mount();
  try {
    await post(t.frame, linkMessage('https://rezdy.com/pricing/'));
    assert.deepEqual(s.opened, [['https://rezdy.com/pricing/', '_blank', 'noopener,noreferrer']]);
    assert.equal(note(t.host), 'Opened rezdy.com in a new tab.');
    await post(t.frame, linkMessage('http://example.com/a?b=1#c'));
    assert.deepEqual(s.opened[1], ['http://example.com/a?b=1#c', '_blank', 'noopener,noreferrer']);
  } finally { t.cleanup(); s.restore(); }
});

test('a document cannot open a tab without a reader click (script on load or on a timer)', async () => {
  const s = surface({ active: false });
  const t = mount();
  try {
    await post(t.frame, linkMessage('https://rezdy.com/pricing/'));
    await post(t.frame, linkMessage('https://stripe.com/pricing'));
    assert.deepEqual(s.opened, []);
    assert.equal(note(t.host), 'Did not open stripe.com: the document asked without a click.');
    // A browser that cannot report activation is treated as no click.
    delete window.navigator.userActivation;
    Object.defineProperty(window.navigator, 'userActivation', { value: undefined, configurable: true });
    await post(t.frame, linkMessage('https://rezdy.com/pricing/'));
    assert.deepEqual(s.opened, []);
  } finally { t.cleanup(); s.restore(); }
});

test('only http and https open: javascript, data, file, blob, mailto and app schemes are refused even on a click', async () => {
  const s = surface();
  const t = mount();
  try {
    const refused = [
      ['javascript:alert(document.cookie)', 'javascript'], ['JaVaScRiPt:alert(1)', 'javascript'], ['data:text/html,<script>alert(1)</script>', 'data'],
      ['file:///etc/passwd', 'file'], ['blob:http://localhost/0b6c7c1e-0000-4000-8000-000000000000', 'blob'], ['mailto:clay@example.com', 'mailto'],
      ['tel:+15555550100', 'tel'], ['vbscript:msgbox(1)', 'vbscript'], ['ftp://example.com/x', 'ftp'], ['ws://example.com/', 'ws'],
      ['zoommtg://zoom.us/join?confno=1', 'zoommtg'], ['vscode://file/etc/hosts', 'vscode'], ['x-apple.systempreferences:com.apple.preference', 'x-apple.systempreferences'],
      ['intent://scan/#Intent;scheme=zxing;end', 'intent'], ['nexus-shell://local-operator', 'nexus-shell'], ['about:blank', 'about'],
    ];
    for (const [href, scheme] of refused) {
      await post(t.frame, linkMessage(href));
      assert.equal(note(t.host), `Did not open this ${scheme}: link. Only http and https links open from a reviewed document.`, href);
    }
    for (const unreadable of ['/relative/path', '', 'https://', 42, null, { toString: () => 'https://example.com' }]) {
      await post(t.frame, linkMessage(unreadable));
      assert.equal(note(t.host), 'Did not open a link the preview could not read.', String(unreadable));
    }
    assert.deepEqual(s.opened, []);
  } finally { t.cleanup(); s.restore(); }
});

test('links to Nexus itself, to this page\'s host or to a loopback address never open, nor do disguised hosts', async () => {
  const s = surface();
  const t = mount();
  try {
    const hosts = [
      ['https://nexus.vibeshiftai.com/api/tasks', 'nexus.vibeshiftai.com'], ['https://NEXUS.vibeshiftai.com./documents/x', 'nexus.vibeshiftai.com'],
      [`${window.location.origin}/api/documents`, window.location.hostname], ['http://localhost:4000/api/tasks', 'localhost'],
      ['http://127.0.0.1:54322/agent-tools', '127.0.0.1'], ['http://0x7f.1:4000/api/tasks', '127.0.0.1'], ['http://2130706433/', '127.0.0.1'],
      ['http://[::1]:4000/', '::1'], ['http://[::ffff:127.0.0.1]:4000/', '::ffff:7f00:1'], ['http://0.0.0.0:4000/', '0.0.0.0'], ['http://praxis.localhost/', 'praxis.localhost'],
    ];
    for (const [href, host] of hosts) {
      await post(t.frame, linkMessage(href));
      assert.equal(note(t.host), `Did not open a link to ${host}. A reviewed document cannot open Nexus or a local address.`, href);
    }
    await post(t.frame, linkMessage('https://nexus.vibeshiftai.com@evil.example/'));
    assert.equal(note(t.host), 'Did not open a link to evil.example that carries a user name or password.');
    await post(t.frame, linkMessage('https://user:pass@example.com/'));
    assert.deepEqual(s.opened, []);
    // Look-alikes of loopback and Nexus are ordinary sites.
    for (const ordinary of ['https://localhost.example.com/', 'https://127.0.0.1.example.com/', 'https://nexus.vibeshiftai.com.example.net/', 'https://vibeshiftai.com/']) {
      assert.equal(decidePreviewLink(ordinary, { pageHostname: 'localhost', activated: true }).open, true, ordinary);
    }
    assert.equal(isLoopbackHost('127.255.0.9'), true);
    assert.equal(isLoopbackHost('128.0.0.1'), false);
  } finally { t.cleanup(); s.restore(); }
});

test('only messages from this preview frame with the sandbox\'s opaque origin are heard', async () => {
  const s = surface();
  const t = mount();
  const stranger = document.createElement('iframe');
  document.body.appendChild(stranger);
  try {
    await post(t.frame, linkMessage('https://example.com/'), { source: stranger.contentWindow });
    await post(t.frame, linkMessage('https://example.com/'), { source: window });
    await post(t.frame, linkMessage('https://example.com/'), { source: null });
    // A frame that somehow had the dashboard's own origin (or any real origin) is not the sandboxed preview.
    await post(t.frame, linkMessage('https://example.com/'), { origin: window.location.origin });
    await post(t.frame, linkMessage('https://example.com/'), { origin: 'https://example.com' });
    await post(t.frame, { type: 'open-external', url: 'https://example.com/' });
    await post(t.frame, 'https://example.com/');
    assert.deepEqual(s.opened, []);
    assert.equal(note(t.host), null);
  } finally { stranger.remove(); t.cleanup(); s.restore(); }
});

test('inside the Android app the link goes to the system browser through the shell, never into the app window', async () => {
  const s = surface({ shell: true });
  const t = mount();
  try {
    await post(t.frame, linkMessage('https://fareharbor.com/sell/payments/'));
    assert.deepEqual(s.shellMessages, [{ type: 'open-external', url: 'https://fareharbor.com/sell/payments/' }]);
    assert.deepEqual(s.opened, []);
    assert.equal(note(t.host), 'Opened fareharbor.com in your browser.');
    s.activation.isActive = false;
    await post(t.frame, linkMessage('https://rezdy.com/pricing/'));
    await post(t.frame, linkMessage('javascript:alert(1)'));
    s.activation.isActive = true;
    await post(t.frame, linkMessage('http://localhost:4000/api/tasks'));
    assert.equal(s.shellMessages.length, 1, 'the same rules hold in the app');
  } finally { t.cleanup(); s.restore(); }
});

test('the viewer stops listening when it unmounts', async () => {
  const s = surface();
  const t = mount();
  const frame = t.frame;
  const contentWindow = frame.contentWindow;
  t.cleanup();
  try {
    await act(async () => { window.dispatchEvent(new window.MessageEvent('message', { data: linkMessage('https://example.com/'), origin: 'null', source: contentWindow })); });
    assert.deepEqual(s.opened, []);
  } finally { s.restore(); }
});
