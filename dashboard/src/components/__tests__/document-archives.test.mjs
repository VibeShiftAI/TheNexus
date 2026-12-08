import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import { DocumentReviewPage } from '../document-review/document-review.tsx';

// Archived document records on the review page (task 472b1785, contract §16): the archived record's page says it is
// archived and links the record that stands in its place, hides the actions it cannot take, and restores it; the
// record that stands lists what was archived in its favour. Every document and response here is synthetic.
const CONTENT = ['# Module design', '', 'The core, the modules and the configuration.'].join('\n');
const REVISION = { id: 'rev-dup', document_id: 'doc-dup', content_hash: 'b'.repeat(64), byte_length: CONTENT.length, line_count: 3, captured_at: '2026-12-08T03:47:50Z' };
const DOCUMENT = { id: 'doc-dup', title: 'Module design', path: '/private/tmp/synthetic/module-design.md', kind: 'design', task_id: 'task-fix', project_id: 'proj-1', root_project_id: 'proj-1', metadata: {}, current_revision_id: 'rev-dup', created_at: '2026-12-08T03:47:50Z', updated_at: '2026-12-08T04:09:15Z', requires_review: false, intended_action: 'none', blocking_task_ids: [], deliverable_key: 'path:/private/tmp/synthetic/module-design.md' };
const SOURCE = { task: { id: 'task-fix', title: 'Fix the bookkeeper sentence', status: 'completed', status_message: null, project_id: 'proj-1', updated_at: null }, project: { id: 'proj-1', name: 'Synthetic', path: '/private/tmp/synthetic' } };
const LINKS = { review_url: 'https://nexus.example.invalid/documents/doc-dup', raw_url: '/api/documents/doc-dup/raw' };
const STANDING = { document_id: 'doc-real', title: 'Module design (the real one)', exists: true, review_path: '/documents/doc-real', review_status: 'reference', deliverable_key: 'module-design', archived: false };
/** The archive in force as GET /api/documents/:id reports it (archiveView in server/routes/documents.js). */
const ARCHIVE = {
  id: 'arc-1', document_id: 'doc-dup', in_force: true, standing: STANDING,
  instruction: { message_ref: 'nexus://conversation/c-1/message/m-1', quote: 'yes archive and push please', answers: { message_ref: 'nexus://conversation/c-1/message/p-1', via: 'reply_note' } },
  reason: null, task_id: 'task-archive', archived_by: 'local_user', authority: 'runtime_credential', archived_at: '2026-12-08T13:30:00Z',
  restored_at: null, restored_by: null, message: 'This record is archived: “Module design (the real one)” stands in its place.',
};

const response = (data, status = 200) => ({ ok: status < 400, status, json: async () => data });
async function settle(ms = 0) { await act(async () => { await new Promise(resolve => setTimeout(resolve, ms)); }); }
if (!window.HTMLElement.prototype.scrollIntoView) window.HTMLElement.prototype.scrollIntoView = function () {};

function mountPage(read, { restoreStatus = 200 } = {}) {
  const calls = [];
  let current = read;
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(String(url), 'http://localhost');
    const method = init.method ?? 'GET';
    calls.push({ method, path: u.pathname, body: init.body ? JSON.parse(init.body) : null });
    if (method === 'GET' && u.pathname === '/api/documents/doc-dup') {
      return response({ document: DOCUMENT, revision: REVISION, content: CONTENT, file_error: null, source: SOURCE, review: null, review_status: 'reference', links: LINKS, ...current });
    }
    if (method === 'GET' && u.pathname === '/api/documents/review-task-options') return response({ tasks: [] });
    if (method === 'POST' && u.pathname === '/api/documents/doc-dup/restore') {
      if (restoreStatus !== 200) return response({ error: 'Restoring a record needs Robert’s verified operator session or operator credential', code: 'operator_required' }, restoreStatus);
      current = { file_state: 'ok', archive: null, archive_history: [{ ...ARCHIVE, in_force: false, restored_at: '2026-12-08T14:00:00Z' }], archived_records: [], reviewable: { ok: true, reason: null, replacement_id: null } };
      return response({ archive: { ...ARCHIVE, in_force: false }, restored_as_it_was: true, changed_since_archive: [], document: DOCUMENT, review_status: 'reference' });
    }
    return response({ error: `unexpected ${method} ${u.pathname}` }, 404);
  };
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => root.render(createElement(DocumentReviewPage, { documentId: 'doc-dup', timings: { pollMs: 20, summaryDebounceMs: 20 } })));
  return { container, calls, cleanup() { act(() => root.unmount()); container.remove(); globalThis.fetch = original; } };
}

const archivedRead = { file_state: 'archived', archive: ARCHIVE, archive_history: [ARCHIVE], archived_records: [], reviewable: { ok: false, reason: 'archived', replacement_id: null } };

test('an archived record\'s page says it is archived, links the record that stands, hides what it cannot take, and Restore brings it back', async () => {
  const t = mountPage(archivedRead);
  try {
    await settle();
    const banner = t.container.querySelector('[data-archive-banner]');
    assert.ok(banner, 'the archive banner is on the page');
    assert.match(banner.textContent, /This record is archived/);
    assert.match(banner.textContent, /Nothing was deleted/);
    assert.match(banner.querySelector('[data-archive-instruction]').textContent, /“yes archive and push please”/);
    const link = banner.querySelector('[data-archive-standing-link="doc-real"]');
    assert.ok(link, 'the record that stands is a link');
    assert.equal(link.getAttribute('href'), '/documents/doc-real');
    assert.equal(link.textContent, 'Module design (the real one)');
    // Not a missing file, no decision card or Move to review queue, and the review panel says why.
    assert.doesNotMatch(t.container.textContent, /The file on disk is currently unavailable/);
    assert.doesNotMatch(t.container.textContent, /Move to review queue/);
    assert.match(t.container.querySelector('[data-review-closed="archived"]').textContent, /This record is archived, so no review can start on it/);

    await act(async () => banner.querySelector('[data-archive-restore]').click());
    await settle();
    const restore = t.calls.find(call => call.method === 'POST' && call.path === '/api/documents/doc-dup/restore');
    assert.ok(restore, 'Restore posts to the restore route');
    assert.deepEqual(restore.body, {});
    assert.equal(t.container.querySelector('[data-archive-banner]'), null, 'the page reloads without the banner');
    assert.equal(t.container.querySelector('[data-review-closed="archived"]'), null);
  } finally { t.cleanup(); }
});

test('a refused restore says why and keeps the banner', async () => {
  const t = mountPage(archivedRead, { restoreStatus: 403 });
  try {
    await settle();
    await act(async () => t.container.querySelector('[data-archive-restore]').click());
    await settle();
    assert.match(t.container.querySelector('[data-archive-restore-error]').textContent, /operator session or operator credential/);
    assert.ok(t.container.querySelector('[data-archive-banner]'));
  } finally { t.cleanup(); }
});

test('the record that stands lists the records archived in its favour, each a link', async () => {
  const t = mountPage({
    file_state: 'ok', archive: null, archive_history: [], reviewable: { ok: true, reason: null, replacement_id: null },
    archived_records: [{ document_id: 'doc-old', title: 'Module design (duplicate)', exists: true, review_path: '/documents/doc-old', review_status: 'reference', deliverable_key: 'path:/x', archived: true, archive_id: 'arc-9', archived_at: '2026-12-08T13:30:00Z' }],
  });
  try {
    await settle();
    const notice = t.container.querySelector('[data-archived-records]');
    assert.ok(notice);
    assert.match(notice.textContent, /stands in the place of an archived record/);
    assert.equal(notice.querySelector('[data-archived-record-link="doc-old"]').getAttribute('href'), '/documents/doc-old');
    assert.equal(t.container.querySelector('[data-archive-banner]'), null);
  } finally { t.cleanup(); }
});
