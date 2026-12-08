# Document review deliverables: consumer contract v1

Owner: Nexus task 708c8a8a (Track required document reviews against the exact
delivered revision), 2026-10-02.
Consumers: the Praxis handoff task (e95e1af1), the Nexus UI task (75de5032)
and, for decisions only, the stakeholder sender (c9658570).

This contract extends the existing Markdown document registry
(`server/routes/documents.js`, store `db/document-reviews.js`). It adds four
things and nothing else:

1. a declared-deliverable registration that answers with a server-validated
   receipt for one immutable revision;
2. a derived review status per document;
3. explicit operator decisions (Approve document, Request changes) pinned to
   one revision;
4. filtered, paginated listing with truthful totals and per-status counts.

Non-goals, on purpose:

- Nothing in this API sends, publishes or implements anything. An approval is
  a recorded editorial decision on one revision. Whoever performs the
  intended action (a sender, a publisher, an implementer) verifies the
  decision first and keeps its own authority checks.
- Comments, Finish review and task QA never approve. Finish review still
  delivers feedback to Praxis exactly as before.
- No file crawler: only paths a producer declares are registered.
- No second review system: comments, review rounds and feedback delivery are
  the existing ones.

All paths below are relative to the Nexus API (`/api/...`) or the dashboard
(`/documents/...`). The dashboard proxies `/api/*` to the API, so a dashboard
consumer calls the same relative paths.

## 1. Registering a declared deliverable

`POST /api/documents` with a `deliverable` object. A body without
`deliverable` is the legacy registration and behaves exactly as before (its
response also carries `review_path` now).

```json
{
  "path": "/Volumes/Projects/<project>/docs/plans/example.md",
  "title": "Example plan",
  "project_id": "<project id>",
  "task_id": "<task id, required unless source.type is chat or report>",
  "kind": "plan",
  "metadata": { "subject_project_id": "<optional>" },
  "expected_content_hash": "<optional lowercase hex sha256 of the bytes you wrote>",
  "deliverable": {
    "key": "<optional stable identity, see section 2>",
    "purpose": "What this document is for, 1-500 characters",
    "requires_review": true,
    "intended_action": "none | implement | send | publish",
    "source": { "type": "task | chat | report", "conversation_id": "...", "message_id": "...", "execution_id": "..." }
  }
}
```

Field rules (strict: an unknown or misspelled field is refused, so a typo can
never silently register a reference document in place of a review request):

| Field | Rule |
|---|---|
| `deliverable` | object with only `key`, `purpose`, `requires_review`, `intended_action`, `source`, `blocking_task_ids` |
| `requires_review` | boolean, required. `false` means a reference document: discoverable, never awaiting a decision |
| `purpose` | optional descriptive text, up to 500 characters; omitted, null or blank values become `Purpose not provided.` and never block delivery |
| `intended_action` | required, one of `none`, `implement`, `send`, `publish`. Anything but `none` requires `requires_review: true` (approval comes before the action) |
| `key` | optional, 1-300 printable characters, must not start with `path:` (that prefix is reserved for derived keys) |
| `source` | optional object: `type` is `task`, `chat` or `report`; optional `conversation_id`, `message_id`, `execution_id` (1-200 printable characters each). A chat source needs `conversation_id`; a report source needs `execution_id` naming the report revision |
| `title` | required, 1-300 characters |
| `project_id` | required; the project must exist |
| `task_id` | required unless `source.type` is `chat` or `report`; when supplied, the task must exist and belong to `project_id` |
| `kind` | optional: `document`, `report`, `spec`, `plan`, `research`, `walkthrough`, `other` |
| `metadata` | optional small JSON object (at most 8000 characters serialized), merged into existing metadata |
| `expected_content_hash` | optional lowercase hex SHA-256 of the exact bytes on disk (BOM and line endings included); if given, the file must hold exactly those bytes |

The server then checks, in this order, and stops at the first failure. No
failure creates a registration or revision. Observing changed or missing
bytes may still revoke an existing outgoing send grant, as required by the
[exact outgoing contract](document-outgoing.md).

| Status | `code` | Meaning |
|---|---|---|
| 400 | `invalid_deliverable` | a field rule above failed |
| 404 | `project_not_found` | `project_id` does not exist |
| 404 | `task_not_found` | `task_id` does not exist |
| 422 | `association_mismatch` | the task belongs to a different project |
| 400 | `invalid_path` | path missing or not absolute |
| 415 | `not_markdown` | not `.md` / `.markdown` (also after resolving symlinks) |
| 403 | `forbidden_path` | inside `.git` or `node_modules` |
| 403 | `outside_roots` | outside every registered project root |
| 403 | `symlink_escape` | resolves outside every registered project root |
| 403 | `unresolvable` | the path could not be resolved |
| 404 | `not_found` | the file does not exist |
| 400 | `not_a_file` | not a regular file |
| 413 | `too_large` | over the registry's size limit |
| 500 | `unreadable` | the file exists but cannot be read |
| 422 | `invalid_encoding` | not valid UTF-8 |
| 409 | `content_mismatch` | the exact bytes differ from `expected_content_hash` (response carries the SHA-256 of the actual bytes as `content_hash`) |
| 409 | `identity_conflict` | the identity rules below would merge two different deliverables |
| 409 | `registration_conflict` | a concurrent registration claimed the same identity; retry |

"Allowed root" means any registered Nexus project root. The file does not
have to live under the declared project's root, because a producing task may
legitimately write a document about another project. Record such a subject in
`metadata` (for example `subject_project_id`); the declared `project_id` and
`task_id` are always the producer's, and they must agree with each other.

Success is `201` when a new document was created and `200` when an existing
one was reused:

```json
{
  "document": { "...": "the stored document row" },
  "revision": { "id": "...", "content_hash": "...", "byte_length": 0, "line_count": 0, "...": "..." },
  "review_url": "https://<dashboard>/documents/<id>",
  "review_path": "/documents/<id>",
  "created": true,
  "duplicate": false,
  "receipt": { "...": "see below" }
}
```

The receipt is the proof of what was registered. It is stored append-only and
is returned again, unchanged, for a byte-identical retry of the same
declaration (`duplicate: true`).

| Receipt field | Meaning |
|---|---|
| `id` | receipt id |
| `document_id`, `revision_id`, `content_hash` | the document and the exact immutable revision registered; `content_hash` is the SHA-256 of the exact file bytes |
| `byte_length`, `line_count` | exact byte length of that revision, and its line count |
| `deliverable_key` | the identity used (declared key or derived `path:<canonical path>`) |
| `path`, `root_project_id` | canonical file path and the registered root that contains it |
| `project_id`, `task_id` | the producer association as validated |
| `title`, `purpose`, `kind`, `requires_review`, `intended_action`, `source` | the declaration as accepted |
| `document_created`, `revision_created` | whether this call created the document / the revision |
| `registered_by`, `registered_at` | who and when |
| `review_status` | the document's status when the receipt is read (section 3) |
| `review_path` | relative dashboard route `/documents/<id>` |
| `review_url` | absolute dashboard URL (from `NEXUS_DASHBOARD_URL`) for messages that leave the app |
| `raw_path` | `/api/documents/<id>/raw?revision=<revision_id>`: exactly the registered bytes, which hash to `content_hash` |

## 2. Identity: one document per deliverable

A registration resolves its document in this order, inside one transaction:

1. the declared `key`, or when no key is declared the derived key
   `path:<canonical path>`;
2. a legacy row for the same canonical file and the same task;
3. when a task is declared, a chat-era row for the same file with no task.

So a retry, a re-run of the same task, and a chat-to-task or task-to-task
handoff all land on the same document, provided the producer carries the same
key (or registers the same file without a key).

A document keeps one consistent producer pair (`project_id`, `task_id`): the
task always belongs to the project. A document's `task_id` is adopted once,
from a chat-era `NULL`, and it takes the declaring project together with that
task. A later registration from another task, or from another project, leaves
the document's own pair unchanged and is linked through its receipt; the
`task_id` and `project_id` list filters both include documents linked that
way, so the handoff is discoverable under both producers.

Revisions are content-addressed per document and immutable (a database
trigger refuses updates). For a declared deliverable the address is the
SHA-256 of the exact file bytes: re-registering identical bytes reuses the
revision, and any byte change, including only adding or removing a BOM or
switching LF and CRLF line endings, creates a new revision and makes it
current. Legacy documents that were never declared keep the line-normalized
identity they always had, so their review behavior does not change. Earlier
revisions, receipts, review rounds, comments and decisions are kept and stay
readable in history.

The latest declaration wins for `title`, `purpose`, `requires_review` and
`intended_action`. Re-declaring `requires_review: false` never approves
anything: the document becomes a reference and any earlier approval stops
being in force (`reason: review_not_required`).

`identity_conflict` is returned when the file is already registered for that
task under a different declared key, or when moving a keyed deliverable to a
new path would collide with another document that already holds that file for
that task.

Recommended keys: choose the key when the deliverable is first declared and
carry it through every handoff, for example `praxis:<project slug>:<short
slug>`. Do not put a task id or attempt number in the key if the deliverable
is expected to move between tasks or chats.

## 3. Review status

Derived on read, never stored, one SQL expression shared by list, totals and
counts:

| `review_status` | When |
|---|---|
| `reference` | `requires_review` is false (every legacy document until it is declared) |
| `approved` | the latest decision is `approve` and it is on the current revision |
| `changes_requested` | the latest decision is `request_changes` and it is on the current revision |
| `needs_review` | review is required and no decision applies to the current revision |

New bytes (a BOM or line-ending change included) therefore move an approved
or changes-requested document back to `needs_review` automatically. An
approval never carries over to new bytes.

## 4. Listing and counting

`GET /api/documents?status=&task_id=&project_id=&kind=&q=&limit=&offset=`

- `status`: `all` (default), `needs_review`, `changes_requested`, `approved`,
  `reference`.
- `task_id`, `project_id`: documents whose own `task_id` / `project_id`
  matches, or that have a receipt for that task / project. `kind`: exact
  match.
- `q`: substring of title, purpose or path, case-insensitive for ASCII (at
  most 200 characters; `%` and `_` are literal).
- `limit`: 1-200, default 100 (the legacy page size). `offset`: 0 or more.
- Ordering: newest first (`created_at DESC, id DESC`), stable across pages.
- A repeated parameter or an out-of-range value is `400 invalid_query`.

Response: `{ documents, total, limit, offset, has_more, status }`. `total`
counts every document matching the filters and status, computed in the same
read transaction as the page. Each document row is the legacy list row plus
`review_status`, `review_path` and the caller's own `review_state`.

`GET /api/documents/counts?task_id=&project_id=&kind=&q=` answers
`{ counts: { needs_review, changes_requested, approved, reference, all },
filters }` for the same filters. `counts[s]` always equals `total` from the
list with `status=s`, and `all` is the sum of the four statuses.

Needs your review is split by review ground (`ground=in_force|none`, and
`grounds.needs_review` in the counts): see §15.4.

## 5. Reading one document

- `GET /api/documents/:id` adds `review_status`, `current_decision` (the
  latest decision plus `applies_to_current_revision`) and
  `links.review_path` to the legacy response.
- `GET /api/documents/:id/history` answers `{ document_id,
  current_revision_id, review_status, revisions, decisions, registrations,
  reviews }`: revision metadata, every decision, every receipt and every
  review round (with comment count and feedback delivery status), oldest
  history preserved.
- `GET /api/documents/:id/raw?revision=<revision_id>` serves the stored
  bytes of that revision with header `X-Document-Revision: <content_hash>`.
  For a declared deliverable these are exactly the registered file bytes
  (BOM and CR kept), so the body hashes to the header. Without `revision` it
  re-reads the file first.
- The `content` field of `GET /api/documents/:id` and of the revision route
  is the line-normalized text the reviewer renders and anchors comments to
  (no BOM, `\n` line endings). Use `raw_path`, not `content`, for exact
  bytes.

## 6. Decisions: Approve document and Request changes

`POST /api/documents/:id/decisions`

```json
{
  "decision": "approve | request_changes",
  "revision_id": "<the revision the operator read>",
  "content_hash": "<optional, must match that revision>",
  "note": "<optional, at most 20000 characters>",
  "client_decision_id": "<optional idempotency key, at most 120 characters>",
  "executor": {
    "id": "<executor identity, required when the block is present>",
    "task_id": "<optional Nexus task>", "execution_id": "<optional Praxis execution>",
    "source_submission_id": "<the review submission that carried Robert's instruction>",
    "source_review_id": "<or the review itself; one of the two is required>",
    "authorization_ref": "<optional standing authorization, for example the questionnaire id>"
  }
}
```

`executor` is optional and marks an executor-recorded approval (below); a
decision without it is a direct operator decision.

Authority (`server/services/document-decision-authority.js`). The
`local_user` stub every local request carries is not a credential, so a
decision needs one of the proofs Nexus trusts:

| `authority` recorded | Proof | Records |
|---|---|---|
| `access_user` | a verified Cloudflare Access login session for `NEXUS_OPERATOR_EMAIL` (tunnel browser, phone shell) | Robert's direct decisions, and the approval a Finish review with the approve-with-note checkbox records |
| `access_device` | the Windows travel shell's verified Access device session, pinned by `NEXUS_OPERATOR_DEVICE_IDS` | the same |
| `operator_credential` | `Authorization: Bearer <NEXUS_OPERATOR_APPROVAL_KEY>` from a trusted operator tool, or a short-lived local session signed by the server after a pinned Mac application passes OS peer verification | the same; local provisioning and revocation: `docs/contracts/local-operator-session.md`; this key is also Robert's stakeholder approval authority (`docs/contracts/stakeholder-policy.md`) and no executor holds it |
| `document_executor_credential` | `Authorization: Bearer <NEXUS_DOCUMENT_APPROVAL_KEY>` from `scripts/record-document-approval.js` | an executor-recorded approval only (below): it needs the `executor` block citing a review Robert finished with the old grant (only reviews finished before task 282c64fa carry one), it cannot decide directly or grant, and every stakeholder endpoint refuses it |

The session is checked first, whatever `Authorization` header the request
carries; a bearer is consulted only for a request with no verified session,
the operator key first and then the document key. Both fail closed: a key
shorter than 32 characters, or equal to another role's key, counts as
unconfigured for every role. The dashboard's shared fetch helper sends a
placeholder bearer with every call, and until 2026-10-04 the authority read
it as an operator-credential attempt before looking at the session, which
refused every browser decision (task a1cc8616). The document review client
now sends no `Authorization` header at all.

Refused: service users, `x-praxis-bridge-token`, `cf-access-client-id` /
`cf-access-client-secret` (service tokens), the stakeholder runtime key, a
wrong bearer, an unsigned local request, and any request with
`Sec-Fetch-Site: cross-site`. Dispatched executors and the QA reviewer reach
the API as `local_user` with no operator proof, so they cannot decide on
their own authority and cannot grant; an executor may record Robert's own
"approve with changes" instruction with the document executor credential only
for a review he finished with the old grant, before task 282c64fa (next
paragraphs). The
Mac app on `localhost:3000` has no Access session. It and the pinned local
Chrome browser establish their operator sessions automatically, without a
separate sign-in. The server verifies the actual TCP peer's running code,
console UID and application pins before issuing a signed HttpOnly cookie plus
a separate random proof stored only in the dashboard origin. Every local
decision requires both, active server state, loopback and the exact dashboard
Origin. A captured cookie alone cannot authorize another local process.
Local sessions require `NEXUS_LOCAL_OPERATOR_SESSIONS=1` plus configured
application pins, expire after one hour and renew before expiry. API restart
revokes all; disable the flag or remove/rotate the key or pins and restart to
prevent reissuance. The shared chat restart authenticator checks the same
proof. See `docs/contracts/local-operator-session.md` for provisioning,
revocation, supported clients and the bounded threat model.

### Approve with a note (2026-11-23, task 282c64fa)

Robert's instruction: "I checked that the document was approved with changes,
that should not trigger a revision of the document, but that note should stay
with it." `approve_after_changes: true` on
`POST /api/documents/reviews/:reviewId/finish`, which the dashboard offers as
the "Approve this version and keep my summary and comments with it as a note"
checkbox, now means:

- Robert approves the exact revision he reviewed, when he finishes. In the
  same transaction as the submission, the finish inserts one `approve`
  decision with `recorded_by: "operator"`, his own authority and the reviewed
  `revision_id` and `content_hash`. Its `note` is his summary and every comment
  (where it points, its words and its replies). Its `provenance.source`
  (`kind: "review_finish"`) names the review and submission and keeps the
  summary and comments. The review stores `approval_decision_id` and keeps
  `approval_delegated: false`.
- The requirements are the ones the grant had: his verified session or
  operator credential, and for a local session his answer to the native Mac
  dialog. Unsigned callers, the document executor credential, the runtime key,
  bridge or service-token headers and service users get `403 operator_required`,
  a cross-site request `403 cross_site`, a non-boolean flag `400 invalid_grant`.
- The finish also has to pass what a direct approval passes: a reference
  document is `409 review_not_required`, changed or unreadable bytes are
  `409 stale_revision` or `409 file_unavailable`, a version closed by open
  replacement work is refused, and a package with two or more directions
  needs a direction he already approved on this revision
  (`400 selection_required`). A refusal records nothing and keeps the draft.
- It is recorded once. The approval's `client_decision_id` is
  `review-finish:<review id>`, the unique index allows one row for it, a direct
  decision may not use that prefix (`400 invalid_decision`), and a replayed
  finish returns the first submission.
- It opens no revision. `POST /api/documents/:id/replacements` citing that
  submission is `409 source_not_change_request`, and an executor cannot cite
  it (`403 source_review_not_delegated`). A later `request_changes` decision
  still opens one replacement, citing that decision.
- The note stays with the document. The submission payload carries `approval`
  (`decision_id`, `decision`, `revision_id`, `content_hash`, `actor_id`,
  `authority`, `note`, `recorded_at`). The note is on `current_decision` in the
  document read, on the decision in `/history`, on the in-force check and in
  the package Praxis fetches.
- Praxis still receives the identifier-only notification, once per submission.
  Its receipt reads `approved_with_note`, or `approved` when the note is empty.
  A non-empty note also gives the standing chat one identifier-only notice, so
  it can read the note and file any follow-up it names as ordinary tracked work.
  That work is never a document revision and asks for no second review.

Reviews finished before this change keep `approval_delegated: true`, so their
replacement work and the executor-recorded approval below finish the way they
started, and stored executor-recorded approvals stay readable with their
provenance.

### Executor-recorded approvals (2026-10-04, task a2553798)

Since task 282c64fa this path serves only reviews finished before that change;
a finish no longer stores a grant.

Robert's ruling in questionnaire `ask-robert-81299292-0878-4db1-a108-a14cc332f5dc`:
his recurring "Approve with changes" review should not need a second click.
The flow has two halves, and each is bound to its own credential.

Robert's half was the grant. He reviewed a revision and finished the review
with his instruction (for example "just make this one change and then mark
this document approved") and `approve_after_changes: true` on
`POST /api/documents/reviews/:reviewId/finish`, which the dashboard then
offered as the "Approve once this change is made" checkbox on the same Finish
review click. A granting review stored
`approval_delegated: true` and `submitted_authority` (`access_user`,
`access_device` or `operator_credential`); its submission payload carries
both and its chat message says "Approval delegated". A finish without the
flag is feedback exactly as before: `approval_delegated: false`, no proof
recorded, and it never authorizes an approval, whoever finished it.

The executor's half is the record. The executor of the follow-up task applies
the change, registers the resulting revision (section 1) and records the
approval of that exact revision with the document executor credential and an
`executor` block citing the submission. The supported way to do that is
`scripts/record-document-approval.js` (operations:
`docs/reviews/2026-10-04-executor-recorded-document-approvals.md`), which reads
`NEXUS_DOCUMENT_APPROVAL_KEY` from the fleet env file inside its own process
(it never reads the operator key), re-reads the current revision, fetches its
exact bytes from the raw route, checks their SHA-256 against the revision, the
file on disk and the hash the executor expects, posts the decision with a
deterministic `client_decision_id`, and prints the receipt, the consumer check
and the history. No credential is printed, logged or placed in a prompt.

The server binds an executor-recorded approval to Robert's grant
(`server/services/document-decision-provenance.js`):

- the `executor` block is accepted only with the document executor
  credential, and only for `approve`: on a session or operator-credential
  decision it is `invalid_provenance` (executor and bridge headers are refused
  before the block is read). The document executor credential without the
  block is refused too (`executor_provenance_required`), so on its own it
  records nothing, approves nothing and cannot request changes;
- the cited review must be a submitted review of an earlier revision of the
  same document that Robert finished with the approve-after-changes grant
  from his session or operator credential; anything else, including an
  unsigned review and a review of his finished without the flag, is
  `source_review_not_delegated`. Approving the reviewed revision itself is
  refused (nothing changed, so the reviewer decides directly), as is a
  revision older than it;
- nothing may have been decided or reviewed since the instruction: a later
  decision or a newer submitted review supersedes it, and an approval Robert
  already recorded on the resulting revision is answered `already_decided`
  with that decision;
- a review authorizes exactly one executor-recorded approval;
- the usual freshness rules apply unchanged: the revision must be the current
  one and `content_hash` must match it;
- the review's summary (the instruction), its comments and the grant
  (`delegation`: `approval_delegated`, the granting `authority`, `granted_at`)
  are snapshotted into the decision's `provenance`, with the executor's
  identity and run.

Direct operator decisions are unchanged: an operator-credential request
without an `executor` block, and every Access-session decision, records
`recorded_by: "operator"` with `provenance: null`. The server log lines name
the recorder (`recorded_by=executor <id>, source_review=<review id>`) and an
approval at finish (`finished with approval of revision <id> recorded
(authority=<authority>, submission=<id>)`), never a credential. The document executor credential is editorial only: the
stakeholder decision and receipt endpoints ask for the operator or runtime
role and answer it `403`, so it cannot widen a document approval into a
product-scope approval.

The server re-reads the file before recording. It records only when the
requested revision is still the current one, then stores an append-only row
(a database trigger refuses updates):

```json
{
  "id": "...", "document_id": "...", "revision_id": "...", "content_hash": "...",
  "decision": "approve", "actor_id": "...", "authority": "access_user",
  "note": "", "client_decision_id": "...", "intended_action": "send",
  "created_at": "...",
  "recorded_by": "operator | executor",
  "provenance": null
}
```

For an executor-recorded approval `authority` is
`document_executor_credential`, `recorded_by` is `executor` and `provenance`
is:

```json
{
  "executor": { "id": "...", "task_id": "...", "execution_id": "..." },
  "source": {
    "review_id": "...", "submission_id": "...", "revision_id": "<the revision Robert reviewed>",
    "revision_hash": "...", "reviewer_id": "...", "submitted_at": "...",
    "instruction": "<the review summary, verbatim>",
    "comments": [{ "id": "...", "kind": "passage | document", "start_line": 3, "end_line": 6, "quote": "...", "body": "..." }],
    "delegation": { "approval_delegated": true, "authority": "access_user | access_device | operator_credential", "granted_at": "<the review's submitted_at>" }
  },
  "authorization_ref": "ask-robert-81299292-0878-4db1-a108-a14cc332f5dc"
}
```

`intended_action` is snapshotted from the document at decision time. Success
is `201 { decision, review_status, document }`.

| Status | `code` | Meaning |
|---|---|---|
| 404 | (none) | document not found |
| 403 | `cross_site` | cross-site browser request |
| 401 | `authentication_required` | no authenticated user |
| 403 | `operator_required` | not a trusted proof: no session and a bearer that is neither the operator key nor the document executor key (`reason` names what the session check found, for example `assertion-missing`) |
| 503 | `operator_credential_unconfigured` | no verified session, and the bearer that was sent cannot be checked because the operator key is not configured (`reason` as above) |
| 503 | `operator_check_unavailable` | the Access verifier could not run |
| 400 | `invalid_decision` | bad `decision`, missing `revision_id`, bad hash, note or key |
| 200 | (`duplicate: true`) | identical replay of a `client_decision_id`: the original decision |
| 409 | `idempotency_key_reused` | the key was used for a different decision (the original is returned) |
| 409 | `review_not_required` | a reference document takes no decisions |
| 404 | `revision_not_found` | the revision does not belong to this document |
| 409 | `content_mismatch` | `content_hash` does not match that revision |
| 409 | `file_unavailable` | the file cannot be confirmed now (`file_state` says why) |
| 409 | `stale_revision` | the document changed; `current_revision` is returned. Reopen and decide again |
| 403 | `executor_provenance_required` | the document executor credential without an `executor` block: it records only executor-recorded approvals, never a direct decision |
| 400 | `invalid_provenance` | malformed `executor` block, an unknown field, no source, or an `executor` block on a session or operator-credential decision |
| 400 | `executor_decision_not_allowed` | an `executor` block with `request_changes` |
| 404 | `source_review_not_found` | the cited review or submission is not on this document |
| 409 | `source_review_not_submitted` | the cited review is still a draft |
| 403 | `source_review_not_delegated` | the cited review was not finished with the approve-after-changes grant from Robert's session or operator credential (`approval_delegated` and `submitted_authority` are returned); it is feedback, not an authorization |
| 409 | `source_review_revision` | the revision to approve is the reviewed revision itself, or older (`source_revision_id` is returned) |
| 409 | `source_review_consumed` | an executor already recorded an approval on this review (`decision` is returned) |
| 409 | `already_decided` | the revision is already approved, for example by Robert himself (`decision` is returned; read it back) |
| 409 | `source_review_superseded` | a decision or a newer submitted review came after the cited review (`decision` or `review` is returned) |

Idempotent replays are answered after authorization and before freshness
checks, so a lost response on a good decision never turns into a conflict. A
replay compares the recorder too: the same `client_decision_id` sent with a
different executor identity or source, or without the `executor` block, is
`idempotency_key_reused`. The source checks run before the file is re-read
and again inside the insert transaction, so a decision or review landing in
between wins.

## 7. Sending a reviewed document (c9658570)

Approve document remains an editorial decision, including when its intended
action is `send`. It is never a send grant. Comments, Finish review, delegated
executor approvals, and task QA cannot authorize sending either.

The stakeholder sender uses the separate [exact outgoing document grant
contract](document-outgoing.md): runtime preparation of the complete envelope,
a direct operator `approve_send` pinned to its revision and opaque version,
an atomic one-shot claim, then a durable sent/uncertain receipt. The sender
must use the exact reviewed envelope and preserve its recipient/copy policy.
Nexus records authority and state; Praxis owns the delivery operation.

## 8. Handoff notes for Praxis (e95e1af1)

- Register after the file is written, with `expected_content_hash` set to the
  SHA-256 of the exact bytes written (hash the buffer you wrote, not a
  normalized string), so a later overwrite cannot be registered under your
  declaration.
- A key carried into a task of another project keeps the document's original
  producer pair; the new task and project are recorded on the receipt and the
  document is listed under both.
- Use a stable `key` across retries and handoffs (section 2). For chat
  output, use `source: { type: "chat", conversation_id }` and omit
  `task_id`; the task that later picks the deliverable up registers the same
  key with its `task_id` and the document is reused.
- Show the operator `receipt.review_path` in-app and `receipt.review_url` in
  messages that leave the app. Treat `receipt.review_status` as the state at
  registration only.
- To learn the outcome, read `GET /api/documents/:id` (`review_status`,
  `current_decision`) or list with `task_id=<task>&status=...`. Feedback
  from Finish review still arrives as the existing chat turn.
- The Praxis runtime never records decisions; it has no operator proof and is
  refused, and `src/config.ts` strips `NEXUS_OPERATOR_APPROVAL_KEY` and
  `NEXUS_DOCUMENT_APPROVAL_KEY` from the environment it hands executors (like
  `PRAXIS_OPERATOR_KEY`). A dispatched executor records only Robert's own
  "approve with changes" instruction, and only for a review he finished with
  the old approve-after-changes grant, before task 282c64fa (the submission
  payload says `approval_delegated: true` and the chat message "Approval
  delegated"), on the revision that resulted from it, through
  `scripts/record-document-approval.js` (section 6) with the document-scoped
  executor credential; it never approves on its own judgement, a review
  without the grant is feedback to act on and report, and `request_changes`
  stays with the reviewer. The executor credential approves nothing else:
  stakeholder proposals still need Robert's operator credential.
- `intended_action` describes what happens after approval; the action itself
  stays with its owner (for `send`, the stakeholder sender, section 7).

## 9. Handoff notes for the Nexus UI (75de5032)

- Status tabs Needs review, Changes requested, Approved, Reference and All map
  to `status=needs_review|changes_requested|approved|reference|all`. Badge
  numbers come from `/api/documents/counts` with the same filters. Page with
  `limit` and `offset` and stop at `has_more: false`; more than 100 documents
  are reachable this way.
- Link with `review_path` (`/documents/<id>`) so the app stays in-session; use
  `review_url` only for content that leaves the app.
- `/documents/<id>` always opens on the current revision, also when the
  reader's latest review (`review.revision_id`) is of an earlier one. That
  reviewed revision (`review.pinned_content`) is shown only on an explicit
  switch, read-only for decisions; its comments keep their original lines and
  quotes, and a passage found elsewhere in the current revision is only
  labelled ("now at line N"), never re-anchored.
- Approve document and Request changes send the `revision_id` (and
  `content_hash`) of the revision on screen, plus a fresh
  `client_decision_id` per click. On `409 stale_revision`, reload and show the
  new revision; on `409 file_unavailable`, show the file problem; on
  `403 operator_required`, explain that the local automatic session could
  not be verified; reopening the pinned Mac app or restarting updated Chrome
  renews it. The tunnel, phone and travel sessions remain available. Automatic
  session establishment never retries a failed decision.
- Send no `Authorization` header with document requests from a browser
  session: the session is the proof, and a bearer turns a refusal into a
  credential problem (`operator_credential_unconfigured`).
- Keep an unrecorded decision note on the device as it is typed, with the
  document id, the revision it was written for and its `client_decision_id`;
  bring it back after a reload or sign-in round trip, say which revision it
  was written for whenever that is not the revision on screen, reuse the
  attempt id only for the same decision on the same revision, and clear it
  once a decision is recorded. A refusal message that recommends a reload
  must not cost the note.
- Keep Finish review and the decision buttons separate calls. A plain finish
  records no decision. The "Approve this version and keep my summary and
  comments with it as a note" checkbox on Finish review sends
  `approve_after_changes: true` with the same finish call and records one
  approval of the reviewed revision, with the summary and comments as its note
  (section 6). It needs the session, so on `403 operator_required` explain
  that the approval, like a decision, needs the tunnel, phone or travel
  session, and keep the draft. Where the server could only refuse it (a
  reference document, a changed version, a package with no chosen direction),
  say why instead of offering the checkbox. Show `approval_decision_id` on the
  finished review and the note beside the approval; a round with
  `approval_delegated` was finished under the old rule and its card promises
  nothing about an executor.
- Show history from `/api/documents/:id/history`: revisions, decisions
  (with `authority`, `recorded_by` and, for an executor-recorded approval,
  `provenance` with the instruction and the grant it acted on), receipts and
  review rounds.

## 10. Legacy documents, migration and activation

- Migration is additive: four columns on `review_documents`
  (`deliverable_key`, `purpose`, `requires_review` default 0,
  `intended_action` default `none`) and three new append-only tables
  (`review_document_decisions`, `review_document_registrations`, and
  `review_document_revision_exact`, which keeps a declared revision's exact
  text when it has a BOM or CR line endings). Existing documents, revisions,
  review rounds, comments and feedback submissions are not rewritten, and
  queued feedback still delivers.
- Every legacy document is a `reference` until it is declared. A `metadata`
  value such as `requires_review: true` on a legacy row is not trusted as a
  declaration. Promoting existing documents into review is a bounded backfill
  that belongs to the activation task (11a60e5c), which declares each one
  through section 1 (the legacy row is adopted by path and task).
- The running API serves the code it booted with. These routes become live
  when the API restarts, which belongs to the activation task, not to this
  one.
- `NEXUS_OPERATOR_APPROVAL_KEY` was not provisioned by the contract task;
  until 2026-10-04 the bearer path answered 503 and Access sessions were the
  only decision path. Task a2553798 provisioned it in the fleet env file
  `/Volumes/Projects/.fleet-env` (outside every repo, mode 600; template entry
  in `.fleet-env.example`), loaded by `server/utils/fleet-env.js` at boot, and
  in its QA repair round the same day provisioned the separate
  `NEXUS_DOCUMENT_APPROVAL_KEY` there too. A wrong bearer now answers
  `403 operator_required` instead of 503.
- Executor-recorded approvals (2026-10-04) add two columns to
  `review_document_decisions`: `recorded_by` (default `operator`) and
  `provenance` (JSON, null unless executor-recorded). Rows written before the
  columns existed read as direct operator decisions; the append-only trigger
  covers the new columns. The repair round adds two columns to
  `document_reviews`: `approval_delegated` (default 0) and
  `submitted_authority` (null). Reviews finished before the columns existed
  read as feedback and never authorize an executor-recorded approval
  (`source_review_not_delegated`); Robert decides on them directly.
- Approve with a note (2026-11-23, task 282c64fa) adds `approval_decision_id`
  (null) to `document_reviews`. Existing rows read as not approved at finish;
  a stored `approval_delegated: true` keeps its original lifecycle.

## 11. Verification

- `npx jest server/__tests__/document-deliverables.test.js
  server/__tests__/document-reviews-migration.test.js` covers the refusal
  matrix, receipts, identity and handoffs, the decision authority matrix,
  stale and replayed decisions, the consumer check, the no-approval rule for
  comments, Finish review and QA, the 130-document status and pagination
  consistency check, exact-byte receipts, revisions and decisions for CRLF
  and BOM files (with legacy documents keeping normalized identity), the
  cross-project producer rule, and migration of a frozen pre-change schema
  (including the 2026-10-02 decisions table gaining `recorded_by` and
  `provenance`).
- `npx jest server/__tests__/document-approve-with-note.test.js` covers the
  approval at finish: the note on every read path, one approval per review
  under replay and races, the refusals (proof, stale or missing bytes, closed
  versions, reference documents, unchosen directions), no replacement from
  such a submission, and the old rule's in-flight lifecycle.
- `npx jest server/__tests__/document-executor-approvals.test.js` covers
  executor-recorded approvals on reviews finished under the old rule (the
  suite puts the stored grant on a plain finish): the delegated approval with
  its provenance and grant snapshot, the sources (an unsigned review and a
  signed review without the flag are refused; an unsigned caller, the document
  executor credential, the runtime key, bridge, service-token, service-user
  and cross-site requests are refused at finish and the draft survives; a
  grant stored from the session, the device session or the operator credential
  is accepted), the refusal matrix
  (no, wrong and unconfigured credential, the operator credential or a session
  carrying the block, the document credential without a block, bridge and
  service-token headers, malformed blocks, unknown and unfinished reviews,
  equal keys), the document-scoped credential (stakeholder decisions and
  receipts refuse it while the operator credential still approves a
  `scope_change`; it cannot decide directly or grant), lineage and drift
  (reviewed revision, content mismatch, stale revision, new bytes after
  approval), supersession by Robert's later decision or newer review and
  `already_decided`, unchanged direct operator and session decisions, and
  `scripts/record-document-approval.js` end to end (records with the document
  key, replays, refuses without it, refuses the operator key handed to it,
  stops on drift, never prints a credential). In Praxis,
  `npm test -- executor_forbidden_env` proves both keys are scrubbed from the
  environment executors inherit. In the dashboard,
  `document-review.test.mjs` covers the approve-with-note checkbox: the finish
  body carries `approve_after_changes: true` only when it is ticked, the
  finished round says it is approved and the note shows beside the approval.
- The existing document suites (`documents-route`, `document-registry`,
  `document-review-format`, `document-review-delivery`,
  `document-review-receiver` under `server/__tests__/`) still pass unchanged.

## 9. Review priorities and waiting tasks (2026-10-06)

`deliverable.blocking_task_ids` is an optional array of up to 100 task IDs whose
work requires this document's editorial approval. IDs must exist; duplicates
are normalized. Nonempty IDs require `requires_review: true`. These are explicit
consumer relationships, separate from the producing `task_id`. Omission retains
existing links on a reviewable document; `[]` clears them. Re-declaring a reference
clears the links. Receipts carry the effective IDs accepted for that declaration.

List rows expose `blocking_task_count` and `blocking_tasks` (id, title, status,
project_id). Document detail exposes `blocking_tasks`. Only an unresolved review
(`needs_review` or `changes_requested`) counts. Completed, cancelled, rejected,
deleted and archived tasks are excluded, including a task with `archived_at` set.
Explicitly linked idea-stage tasks are included. A current-revision approval clears
the count; capturing a later revision restores it. This projection does not change
task state or scheduling, and approval is not a promise that no other blockers exist.

Ordering is blocking-task count descending, then creation time and ID descending,
**before** pagination. Counts, task filters and project filters include consumer
relationships, so a cross-project waiting task's Deliverables link remains usable.
Lists reflect the latest captured revision, as with existing review status; opening
or re-registering a document captures newly changed bytes.

`GET /api/documents/review-task-options` returns `{tasks:[...]}` with active task
IDs, titles, status, project_id and project_name for the reader's searchable picker.

`POST /api/documents/:id/request-review` accepts `{blocking_task_ids:[...]}` (or
`{}` to retain existing links). It requires the same authenticated registration
access as declaring a deliverable and refuses browser cross-site requests. The
file must be readable. It captures current bytes, sets `requires_review: true`,
updates only the explicit waiting-task IDs, and returns document, review_status,
and blocking_tasks. It preserves identity, producer, feedback and decision history;
it never records an approval, dispatches, sends, publishes, or changes intended_action.
Existing valid approval remains valid when editing links on an approved document.

The reader exposes **Move to review queue** for reference documents and
**Edit waiting tasks** for reviewable documents. Saving no selected tasks still
requests review. An explicit requirement is not inferred from a shared project,
a producer task's status, or an ordinary task dependency.

## 12. Versions, the current revision and replacement work (2026-10-23, task 6b46dcc8)

Why: on 2026-10-23 Robert edited a delivered report in Nexus and requested
changes after its source task had completed. Nothing linked that request to
work, the old delivery receipt still presented the stale bytes as current, and
a draft round could stay open against a version that was about to be
replaced. This section adds a version lifecycle to the existing document,
revision, review and decision tables (no parallel registry) and a durable,
idempotent contract through which Praxis links one change request to exactly
one piece of replacement work and reports how that work goes. Decisions
authorize work; document content and chat replies never do.

### 12.1 Identity and versions

- A document keeps one stable identity (`id`, `deliverable_key`); every
  capture is an immutable revision. A revision's **version** is its 1-based
  position in the document's capture order. Revision metadata everywhere
  (`revision`, `current_revision`, `pinned_revision`, `base_revision`,
  `result_revision`, history rows) carries `version`.
- `GET /api/documents/:id` adds `version: { current_revision_id,
  current_version, revision_count }`. `GET /api/documents/:id/history` adds
  `current_version`, `reviewable` (boolean) and `replacements`; each revision
  row carries `version` and `is_current`; each review row carries `closed_at`,
  `closed_reason`, `replacement_id` and `is_current_revision`.
- Three things are distinct and reported separately: the latest materialized
  bytes (`revision`, captured on every read or registration as before), the
  **current reviewable revision** (the current revision when `reviewable.ok`
  is true), and **replacement in progress** (`replacement.open`). Content on
  disk is never promoted to "ready" by being read; only a registration under
  the replacement's task names a result, and only a verified report or a
  reconciled task completion makes it ready (12.4).
- `review_status` stays four-valued (`needs_review`, `changes_requested`,
  `approved`, `reference`): Praxis's receipt validator depends on it. Lists
  and counts gain a fifth **bucket**, `in_progress` (12.6).

### 12.2 Replacement work and its states

Table `review_document_replacements`, created additively at startup
(`migrateReplacementLifecycle` in `db/document-reviews.js`): `id`,
`document_id`, `base_revision_id` (the version being replaced),
`client_request_id`, `source_submission_id`, `source_review_id`,
`source_decision_id`, `source_authority`, `task_id`, `execution_id`, `state`,
`detail`, `qa_state` (`pending` | `passed` | `failed` | null),
`result_revision_id`, `attempt`, `recovers_replacement_id`, `accepted_by`,
`superseded_review_ids`, `created_at`, `updated_at`, `completed_at`.

| State | Meaning | Open? |
| --- | --- | --- |
| `accepted` | Praxis accepted the change request as work; no dispatch yet | yes |
| `queued` | work item created and waiting for dispatch | yes |
| `held` | dispatch held (a hold, a gate, a question for Robert) | yes |
| `running` | an executor is working on the new version | yes |
| `implemented` | a revision was registered under the work's task; not yet verified | yes |
| `qa_passed` | QA passed on that result; readiness not yet confirmed | yes |
| `ready` | the result is the current revision, servable and ready; the new version takes review | no (terminal) |
| `failed` | the attempt ended without a ready current result | no (terminal) |
| `cancelled` | the attempt was withdrawn, or its task was cancelled, deleted or archived | no (terminal) |

Invariants, enforced by the store's unique indexes and re-checked inside the
accepting transaction: at most **one open** replacement per document; one
replacement per `(document_id, client_request_id)`; one live (not failed or
cancelled) replacement per source submission and per source decision. A
failed or cancelled attempt stays on record with its `attempt` number; a
retry is a new row that names it (12.5).

### 12.3 Accepting a change request as work

`POST /api/documents/:id/replacements` (authenticated registration access;
browser cross-site requests are refused with 403 `cross_site`).

Body: `client_request_id` (required, 1 to 120 characters, the idempotency key
for this document); `source` (required object) with at least one of
`submission_id`, `review_id`, `decision_id`; optional `task_id` (must exist),
`execution_id`, `state` (default `accepted`; `accepted`, `queued`, `held` or
`running`), `detail` (a string of any length, stored whole: it carries
Robert's hold words and whole QA reasons, so it is never cut or refused for
its size; only the request body limit bounds it) and `recovers_replacement_id`
(12.5). Unknown fields are refused with 400 `invalid_replacement`.

Authority: the source must be current, change-requesting authority on the
document's current revision.

- A `submission_id` or `review_id` names a **finished** round (`submitted`,
  with `submitted_at`) whose revision is the current revision. A still-open
  draft is refused (409 `source_review_not_submitted`). A review and a
  submission that name different rounds are refused (400).
- A `decision_id` names a `request_changes` decision on the current revision
  that is still the document's latest decision. An approval is refused (409
  `source_not_change_request`); a decision Robert has since overridden is
  refused (409 `source_superseded`, the later decision is returned).
- A source on an older revision is refused (409 `source_not_current`, with
  `current_revision`). Nothing is recorded on any refusal.

Effects, in one transaction: every open draft round on the document is
closed (`status = 'superseded'`, `closed_at`, `closed_reason = 'superseded'`,
`replacement_id`), its comments kept; the replacement row is inserted with
`base_revision_id` = the current revision; the version is closed to review
actions (12.4). Finished rounds and decisions are untouched: they are history.

Response: 201 `{ replacement, duplicate: false, superseded_reviews: [...],
document, review_status, reviewable: false }`. A replay with the same
`client_request_id` and the same source returns 200 with `duplicate: true`
and the original row; the same key with a different source is 409
`idempotency_key_reused`. Concurrent acceptances for one document yield
exactly one 201; the losers get 409 `replacement_in_progress` (another open
item), 409 `replacement_exists` (this source already has live work), 409
`stale_revision` (the revision moved under them) or the authority refusal
their source now earns.

`replacement` (the view every endpoint returns): `id`, `document_id`,
`state`, `open`, `terminal`, `detail`, `qa_state`, `base_revision_id`,
`result_revision_id`, `task_id`, `execution_id`, `attempt`,
`recovers_replacement_id`, `client_request_id`, `source { submission_id,
review_id, decision_id, authority, submission_delivery_status }`,
`superseded_review_ids`, `accepted_by`, `created_at`, `updated_at`,
`completed_at`, `links { task_path, review_path, result_raw_path, self_path }`.

### 12.4 What a closed version refuses, and how work becomes ready

While a replacement is open the current revision takes no review actions. The
server refuses, recording nothing: `POST /api/documents/:id/reviews` and
`POST /api/documents/:id/decisions` with 409 `replacement_in_progress` (the
body carries `replacement`); `PUT /api/documents/:id/content` likewise; and
every write to a superseded round (`PATCH /api/documents/reviews/:id`,
comment create, edit and delete, `finish`) with 409 `review_superseded`. A
finish that raced the acceptance and lost gets `review_superseded` too; a
finish that won is a normal submission and the acceptance that follows cites
it. The check is server-side, so a stale tab cannot act on an outdated
version. The same three endpoints (`reviews`, `decisions`, `content`) are
refused with 409 `replacement_failed` while the current revision is the
unaccepted result of a failed or cancelled attempt (12.5); the body carries
`replacement`.

`POST /api/documents/:id/reviews` now accepts an optional `revision_id`; a
round asked for a revision that is no longer current is refused with 409
`stale_revision` (with `current_revision`) instead of being opened on bytes
the reader has not seen. Currency is checked twice: once on entry and again
inside the insert transaction, after the request has awaited the task board.
A request that was current on entry but was overtaken meanwhile (another
request registered and promoted a new revision) is refused with 409
`stale_revision`, `revision_id` and `current_revision`, and no draft row is
written; the reviewability gate is re-read in the same transaction. Decisions
re-read the gate inside their own transaction as well, so a decision cannot
land on a version that closed while it was being validated.

The gate applies whether or not the caller already has an open draft (task
9f4477b5): while the version is closed, `POST .../reviews` answers 409
`replacement_in_progress`, `replacement_failed` or `revision_not_ready` and
never hands back a draft. Acceptance supersedes every open draft on the
document, whatever revision it is pinned to, so none survives into open or
failed work through the API. Outside replacement work a plain capture or edit
can move the document past a draft; that draft stays the caller's round and
is returned with `created: false`, pinned to its own revision
(`revision_id`, `pinned_revision`), `is_current_revision: false` and
`document_changed: true`. Finishing it is feedback on that version: as a
replacement source it is refused with `source_not_current`.

Reporting: `PATCH /api/documents/:id/replacements/:replacementId` with any of
`state` (any state in 12.2), `detail` (any length, as at acceptance; a
non-string is 400 `invalid_replacement`), `task_id` (set once; a different task
is 409 `task_already_linked`), `execution_id`, `qa_state`, `revision_id` (the
result; must be this document's revision, 404 `revision_not_found`, and not
the base, 409 `result_is_base`). An empty or identical patch is 200
`duplicate: true`. A terminal item refuses changes with 409
`replacement_closed`. Reporting `ready` is verified, never trusted: it needs
a result (`result_not_ready`, reason `no_result`), a readable file (reason
`file_unavailable`), the result as the current revision (reason
`result_not_current`) and its visual readiness (reason `result_not_ready`).

The task link and the `ready` verification are decided inside the update
transaction, not from the row read on entry. Two simultaneous reports that
assign different tasks yield exactly one 200; the other is 409
`task_already_linked` with the linked item in `replacement`, and the stored
`task_id` is the winner's. The same task reported again is 200 `duplicate:
true`. A `ready` report re-verifies currency and readiness of the result in
that transaction, so a registration that promotes a newer revision meanwhile
turns the report into `result_not_ready` (`result_not_current`) instead of
`ready` on bytes that are no longer current.

Result linkage: a registration (`POST /api/documents`, section 1) of new
bytes under the open replacement's `task_id` names its result
(`result_revision_id`) and moves `accepted`/`queued`/`held`/`running` to
`implemented`. The receipt carries `replacement { id, state, task_id,
attempt }`. Bytes captured by a plain read are never a result, and a result
that stops being current cannot be reported ready.

Reconcile on read: every read of the document reconciles the open item with
the task board, and the list and count reads (12.6) reconcile every open item
across documents before they query, so a queue and the detail it links to
agree on what the task board says (only a detail read captures changed bytes
on disk, as before). A completed task with a current, ready result makes the item
`ready`; a completed task without one makes it `failed` (the document is
still at the old version, explicitly); a cancelled, deleted or archived task
makes it `cancelled`; a failed task makes it `failed`; `qa_passed` with a
current ready result makes it `ready`. On `ready` the document's
`reviewable.ok` is true again and the new version takes reviews and decisions
exactly as any current revision does (sections 5 and 6), including, for a
review finished under the old rule, the executor-recorded approval of its
grant, which is refused with `replacement_in_progress` until then.

Reads: `GET /api/documents/:id/replacements` returns `{ document_id,
current_revision_id, open, reviewable, replacements }` (newest first). `GET
/api/documents/:id/replacements/:replacementId` returns `{ replacement,
is_latest, result_is_current, result_is_ready, result_revision,
base_revision, current_revision, file_state, review_status, reviewable }`.
`GET /api/documents/:id` adds `replacement` (the open item, else the latest)
and `reviewable { ok, reason, replacement_id }` with reasons
`replacement_in_progress`, `replacement_failed`, `no_revision` or
`revision_not_ready`.

### 12.5 Failure, cancellation and recovery

A failed or cancelled attempt stays represented (its row, its `attempt`, its
result if any). What the document reopens at depends on whether the attempt
registered bytes:

- **No result registered** (the usual failure): the document stays at the
  version the attempt was meant to replace. When no failed result governs
  that version, `reviewable.ok` is true and the reader says so ("this version
  stays current and reviewable"). When it is itself the unaccepted result of
  an earlier failed or cancelled attempt (a recovery that ended before
  registering anything), that earlier attempt still governs it: the version
  stays closed with `replacement_failed`, as in the next case, until a later
  recovery delivers. While work is open, every explanation of when the
  version reopens says so ("reopens only when no failed result governs the
  current version"; task 9f4477b5).
- **A result registered, then the attempt failed or was cancelled**: those
  bytes are the current revision, but they were never declared ready, so the
  version is closed. `reviewable` is `{ ok: false, reason:
  'replacement_failed', replacement_id }`; `POST .../reviews`, `POST
  .../decisions` and `PUT .../content` are refused with 409
  `replacement_failed`; the document lists under `in_progress` with
  `replacement.open = false` (12.6). Nothing reopens those bytes: review
  resumes only on a new version that an explicit recovery delivers.

Nothing is revived silently: the superseded rounds stay superseded, and a new
acceptance for the same source must name the attempt it recovers
(`recovers_replacement_id` = the latest attempt for that source) and becomes
`attempt + 1`. An acceptance that omits it is refused with 409
`recovery_required`; one that names the wrong row is 409 `invalid_recovery`.
Explicit reports of `failed` or `cancelled` (with `detail`) are accepted at
any open state.

The authority a recovery cites is the last reviewable version, not the failed
bytes: walking back from the current revision through every revision produced
by a failed or cancelled attempt to its base, the first revision not produced
by such an attempt is the authority revision. The review or decision named by
the recovering acceptance must belong to it (for a failed v2 on top of a
reviewed v1, that is the v1 decision); `source_not_current` carries
`authority_revision_id` next to `source_revision_id` and `current_revision`.
The recovery is an ordinary attempt otherwise: its `base_revision_id` is the
current revision (the failed bytes stay in History as a numbered version),
its registration, QA pass and `ready` follow 12.4, and once it is ready the
new version takes review while the earlier decisions stay on record. A later
acceptance that still cites the old decision is refused: the authority is now
the ready version.

### 12.6 Lists, counts and the UI

- `GET /api/documents?status=` accepts `in_progress` as a fifth bucket; a
  document with an open replacement lists there and nowhere else, and so does
  a document whose current revision is the unaccepted result of a failed or
  cancelled attempt (12.5), with `replacement.open = false`. `GET
  /api/documents/counts` returns `needs_review`, `changes_requested`,
  `approved`, `reference`, `in_progress` and `all` (the sum of the five).
  List rows carry `replacement { id, state, task_id, attempt, open }` (or
  null), `reviewable`, `review_state.closed_reason` and
  `current_revision.version`.
- Both reads reconcile every open replacement with the task board before they
  query (12.4), so a task that completed with a registered result moves its
  document to `needs_review` in the queue and the counts without anyone
  opening the document, and a detail read changes no count on the task
  board's account (it still captures changed bytes on disk, which lists never
  do). The detail's `replacement` is the same item the list row names: open
  work, else the attempt whose unaccepted bytes are current, else the latest.
- Dashboard: the Reviews queue and project Deliverables have a **Being
  revised** tab; rows show a replacement badge (state and attempt) and `v<n>`
  before the revision hash. The reader shows a replacement banner (open:
  state, task link, "you are reading the current version (v<n>)"; failed or
  cancelled on the current base: what happened, "this version stays current
  and reviewable"; failed or cancelled with its result as the current
  revision: what happened, "you are reading the bytes that attempt registered
  (v<n>); they were never declared ready, so this version takes no review,
  decision or edit", review reopens only on the version an explicit recovery
  delivers), a version in the header chip, a disabled decision with the
  reason (`replacement_in_progress` or `replacement_failed`), a superseded
  round as read-only with its comments and a note that nothing was sent, no
  "Start a new review" while closed, and refusals for stale tabs that reload
  into the current version without recording anything.
  A replacement `detail` longer than one short line (the banner, the rail
  note and History alike) shows its opening and a "show all N characters"
  toggle that reveals the whole text; the stored detail is never cut.
  Unsaved text is kept on screen and recovered after a reload, never dropped.
  History numbers versions, labels superseded rounds and lists every attempt
  with its task.
- Submission payloads carry `replacements_path`; the chat message tells the
  consumer where to link work and that linking closes the version while a
  reply does not.

### 12.7 Consumer guidance for Praxis (task 920e3759)

The states a Praxis report may claim, and the only evidence for each:

| Claim | Evidence (nothing else counts) |
| --- | --- |
| feedback saved | the submission exists (`GET /api/documents/reviews/:id/submission`, section 7); a chat reply is transport, not acceptance |
| work accepted / task created | 201 (or 200 `duplicate: true`) from `POST .../replacements` with `task_id` set, or a later `PATCH` that set it |
| dispatch queued / held / running | `replacement.state` after your own `PATCH` (`queued`, `held`, `running`) |
| implementation finished | `state = implemented` with `result_revision_id` (your registration under the work's task) |
| QA passed | your `PATCH { state: 'qa_passed', qa_state: 'passed' }` accepted |
| ready for editorial review | `state = ready` (verified by Nexus) and `reviewable.ok = true` on `GET /api/documents/:id` |
| version superseded | a review row with `closed_reason = 'superseded'`, or `superseded_review_ids` on the replacement |
| attempt failed / cancelled | `state = failed` or `cancelled`, with `detail` |
| failed attempt left unreviewable bytes current | `state = failed` or `cancelled` with `result_revision_id = current_revision_id`, and `reviewable.reason = replacement_failed` on `GET /api/documents/:id`; only a recovery reopens review |

Rules: use one `client_request_id` per change request (for example the
submission or decision id) and replay freely; treat 200 `duplicate: true`
as success; never cite a replacement for a version you did not read as
current (`source_not_current` means re-read the document first, and its
`authority_revision_id` names the version whose review or decision a recovery
must cite); when a report returns `replacement_closed`, read the item back
rather than retrying the transition; when a `task_id` report returns
`task_already_linked`, the work belongs to the task in `replacement`, do not
report under another; a failed attempt is retried only with
`recovers_replacement_id`. Old receipt URLs stay valid as history
(`result_raw_path`, `raw_path?revision=`); say "historical" when you cite
them. The current version may be unreviewable while the replacement is open;
say so instead of asking Robert to review.

### 12.8 Verification and activation

`server/__tests__/document-replacements.test.js` covers the incident shape,
concurrency and replays, the refusal matrix, result linkage and readiness,
partial bytes, task reconciliation and recovery, the executor approval of the
exact new revision and five-bucket agreement, and (QA repair round,
2026-10-23) a review racing a result promotion, a failed attempt whose
registered bytes are current (closure, recovery citing the last reviewable
version, authority moving to the ready version), simultaneous task links and
lists and counts that reconcile before any detail read; `dashboard` suite
`document-replacements.test.mjs` covers the desktop reader, the phone drawer,
stale tabs, a round superseded mid-session (text kept across a reload), a
failed attempt with and without registered bytes (the former closed on
desktop and in the drawer) and the Being revised views, including a row
closed by a failed attempt. `dashboard/scripts/replacement-browser-check.mjs`
walks the lifecycle in a real browser against an isolated stack: a review of
v1, work that delivers v2, a review of v2, a second work item that registers
v3 and fails (closed banner on desktop and phone, queue row, refusals),
`recovery_required`, a recovery that delivers v4, and a stale cite refused
with `authority_revision_id`. Nothing in any of them sends or approves
anything real.

Activation: the schema change is additive and runs at API startup; the live
:4000 serves this contract only after the Nexus API restarts on the new code.
The dashboard coerces a missing `in_progress` count to 0 and treats a missing
`reviewable` as reviewable, so a newer dashboard against an older API degrades
to the previous behaviour.

## 13. Retiring a document its replacement names (2026-11-19, task d9f46e2f)

Why: on 2026-11-18 and 2026-11-19, 113 documents that later deliverables had
replaced were closed by hand (`metadata.review_closed`) so Needs your review
showed only live work. This section makes that automatic and recorded: a
registration names the waiting documents it replaces, and the Nexus moves them
to Reference itself, with no decision and a way back.

### 13.1 Naming what a registration replaces

- Both registration forms (plain, and declared with `deliverable`) accept an
  optional top-level `replaces`: an array of names, each an object with
  exactly one of `{ "document_id": "…" }`, `{ "deliverable_key": "…" }` or
  `{ "path": "/absolute/path" }` (a path is normalized and also matched in
  its resolved form). Duplicates are dropped; an empty or absent list names
  nothing. The list has no count or length limit of its own: the request
  body limit the API already applies (`express.json({ limit: '50mb' })` in
  `server/server.js`) bounds it, and a name too long to match any registered
  document is reported `not_found` like any other name that matches nothing.
- A malformed list (not an array, an entry with no field or two fields, an
  unknown field such as `title`, an empty value, a relative path) is refused
  with 400 `invalid_replaces` and nothing is registered.
- Names are exact identities only. **Nothing is ever retired on title,
  project or age similarity**: a document that looks like a successor in
  every human sense retires nothing unless it names what it replaces. A name
  may point into another project (the modular template replaced documents in
  two projects).

### 13.2 When a name applies (Robert's ruling, option A)

A replacing document retires what it names only once it is itself **waiting
for Robert's review** and **ready to view**. Waiting means actually in his
queue: its review is requested (`requires_review` true) **and** its list
bucket is Needs your review or Changes requested. `requires_review` alone is
not enough, because approval leaves it true: an approved document is out of
the queue, so its names stay `pending` (reason `replacement_not_in_queue`
with `bucket: "approved"`) until a new version registered for review brings
it back. Ready to view means its current revision is reviewable: no open
replacement work, not the bytes of a failed attempt, and for visual media
every required asset servable. Until both hold, each name is `pending`, with
the reason (`replacement_not_in_queue` or `replacement_not_ready`), and it is
applied the moment the document enters the queue ready: at its next
registration, at request-review on it, or at the next read of it, its
readiness, a document list or the counts. Every one of those checks the
queue the same way, so neither a registration nor a list read lets an
approved document retire anything. A reference-only registration
(`requires_review: false`) therefore never retires anything, and a plain
registration (which never requests review) retires only after review of it is
requested.

Each name is resolved first, so a name that matches nothing (`not_found`),
matches several other documents (`ambiguous`: a path registered under several
tasks; name one by id or key), names only the document itself (`self`) or
names a document already out of the queue (`not_waiting`: its review was never
requested, it is approved, or it is already retired) is reported at once,
ready or not. The replacing document never counts as a match for its own path
name, so a new version registered at the same path under a new task retires
the old one.

### 13.3 What retiring does, and what it never does

Retiring clears `requires_review` on the named document, so it moves from
Needs your review or Changes requested into Reference (an In progress
document always has open work, which keeps it, 13.4) and the counts follow, in the same transaction as the registration or request that
made it due. It records **no decision** (no approval, no change request,
nothing else), so no consumer can act on its intended action, and the
decisions route refuses it as a reference document. Its waiting-task list,
decisions, drafts, comments and declaration are left exactly as they were.

The record (`review_document_retirements`) keeps what replaced it
(`replaced_by_document_id`, `replaced_by_revision_id`), when (`retired_at`),
which registration and task (`registration_id`, null for a plain
registration; `task_id`), the name used, the trigger (`registration`,
`review_requested`, `ready`) and the previous state (`requires_review`,
`review_status`, `list_bucket`, `blocking_task_ids`, `intended_action`,
`current_revision_id`). It is immutable apart from its reopening, which is
written once; a document has at most one retirement in force.

### 13.4 Guards and outcomes

A named document stays waiting (`left_waiting`) when any of these hold, and
every one that holds is listed as a reason `{ code, message, …facts }`:

| Code | Holds when |
|---|---|
| `replacement_in_progress` | it has open replacement work (§12) |
| `replacement_failed` | its current version came from a failed or cancelled attempt, which keeps it In progress until a recovery delivers (§12.5) |
| `outgoing_unsent` | its outgoing message is `draft`, `approved`, `delivering` or `uncertain` |
| `draft_comments` | a draft review round holds comments, decision answers or a summary not yet submitted (an empty draft does not hold it) |
| `waiting_tasks` | active tasks wait on it (completed or archived ones do not) |
| `agent_review_waiting` | an agent's review of its current revision waits for Robert's choices (that keeps it in Needs your review whatever `requires_review` says) |

Outcomes per name: `pending`, `retired`, `left_waiting`, `not_found`,
`not_waiting` (reasons `reference`, `approved` or `already_retired`), `self`,
`ambiguous` (with `candidates`). A pending name is re-checked at every trigger
in 13.2; a `left_waiting` name is re-checked when a registration names it
again; `retired` is final for that name, so a later registration naming it
again never retires it a second time after Robert has put it back.

### 13.5 Reopening

The existing `POST /api/documents/:id/request-review` puts a retired document
back: `requires_review` true, its waiting tasks back unless new ones are given,
and its review status derived again from its decisions (a change request is a
change request again). The retirement is recorded as reopened
(`reopened_at`, `reopened_by`, `reopened_via: request_review`) and stays in
the document's history. The response adds `retirement` (the reopened record
with `action: "reopened"`, or null) and `replaces` (this document's own names,
applied now if it is ready).

A declared re-registration of a retired document that carries the bytes it
had when it was retired (a retry or replay) keeps it in Reference and answers
`retirement.action: "kept"`; its receipt keeps the declaration as sent
(`requires_review: true`) beside `review_status: "reference"`. Any other bytes
declared for review (including bytes a read captured after the retirement)
bring it back and record the retirement as reopened with
`reopened_via: registration` (`retirement.action: "reopened_by_registration"`).

### 13.6 Responses, the review page and the manual closes

- Registration responses add top-level `replaces` (every name this document's
  registrations declared, with `named_as`, `outcome`, `reasons`, `target`
  `{ document_id, title, exists, review_path, review_status }`, `candidates`,
  `registration_id`, `task_id` and its `retirement` summary). The declared
  form also adds `retirement` when it found the document itself retired.
  The receipt is unchanged. Registration and request-review responses also
  carry `replaces_error` (null normally): a fault while recording or applying
  names never fails the registration or request; the names roll back and
  `replaces_error: { code: "replaces_failed", message }` says so, and sending
  it again retries them.
- `GET /api/documents/:id` adds `retirement` (the one in force, or null),
  `retirement_history` (newest first, reopened ones included), `replaces` (as
  above, plus manual closes that named this document) and
  `named_as_replaced` (other documents whose names to this one are pending or
  left it waiting, each with `replacing`).
- The manual closes of 2026-11-18/19 are read, never rewritten: a
  `metadata.review_closed` stamp `{ at, by, reason, previous, superseded_by? }`
  is shown as a retirement with `source: "manual"` in the same shape while the
  document is out of the queue, and as reopened once review is requested
  again.
- The review page opens a retired document with what replaced it (a link),
  when, the reason, the task and registration, that no decision was recorded,
  and that Move to review queue puts it back; a manual close renders in the
  same form. The replacing document lists every name with its outcome and
  reasons, all of them; a document named but left waiting says who named it
  and why it stays.

### 13.7 Consumer guidance for Praxis

Name what a deliverable replaces only when the producer knows it, by
`deliverable_key` when the old document had one, else by `document_id`; avoid
paths that several tasks registered. Read the outcome from the response's
top-level `replaces`, not from the receipt. A `left_waiting` or `pending`
outcome is not an error: the registration succeeded, and Robert sees the
reasons on both pages.

### 13.8 Verification and activation

`server/__tests__/document-retirements.test.js` covers the rule at the route
(retirement in the same operation with counts and lists, the record and the
absence of any decision or delivery, both pages' views, a cross-project name,
each guard and their combination, re-naming after a guard clears, reopening
and the final retired name, replay versus new bytes, every reported outcome,
malformed lists, a list longer than any fixed cap with over-long names (all
accepted and reported), the manual-close shape, no similarity matching, the
reference-only, plain, not-ready-visual and approved-replacement pending cases
(an approved replacement keeps its names pending through registration, lists,
counts and both pages, and applies them when a new version waits for review)
and application on a later count), at the store (the check, the record,
immutability, a single reopening, re-declaration and exact paths), and the
code-review repairs (new
bytes captured by a read after a retirement, a new version at the same path
under a new task, a reference document with replacement work, a failed
attempt's wording, a summary-only draft). The `dashboard` suite
`document-retirements.test.mjs` covers the banner (registration and manual in
the same form), the way back through request-review, the replaces panel (with
how a reopened name came back) and the named-but-waiting notice.

Activation: the two tables are created additively at API startup; the live
:4000 serves this section only after the Nexus API restarts on the new code.
The existing manual closes are read as they are.

### 13.9 A review settled in chat or withdrawn from its record

The same retirement rule accepts three additional grounds. Each changes the
review requirement in the transaction that stores the immutable ground and
one informational `document_retired` Activity event. The read response
exposes `retirement.ground`, its `source` type, and the previous review state.
These grounds have no replacing document.

- For `chat_ruling`, the Praxis runtime posts `{revision_id, content_hash,
  ground: {type, message_ref, answers}}` to the advertised
  `POST /api/documents/:id/retire` using its runtime credential. It attests
  that the answers came from verified operator turns. Nexus reads the actual
  messages, checks the revision and the whole question set, and retains the
  citations. For a prose proposal, an empty answer list asks Nexus to verify
  a whole-scope reply against the preceding proposal and the revision's
  recommendations. Insufficient evidence leaves the document waiting.
- For `purpose_changed`, registration must change the purpose of a waiting
  review to explicitly withdraw its request. Nexus checks the questions and
  guards before clearing the queue entry. The ground cites the registration
  and both purpose strings.
- For `revision_task_cancelled`, an actual task cancellation must close its
  linked replacement without producing the next version. The current revision,
  other review work and intended action must leave nothing else pending. The
  ground cites both the task and the replacement.

The guards in §13 apply to every ground. The activity entry is informational.
No decision, execution, chat announcement or inbox card follows from retirement.
An explicit reopening survives replay of the same evidence.

### 13.10 Robert's instruction (2026-12-08, task fadcf940)

A fourth ground, `operator_instruction`: Robert tells Praxis, in his own chat
turn, to move a waiting document to Reference. The ground is his instruction
and nothing else: never a title, an age, a project, a similarity score or a
model's guess that a document is moot. Retiring is not approving.

- Praxis relays it with its runtime credential to the same
  `POST /api/documents/:id/retire`:
  `{revision_id, content_hash, ground: {type: "operator_instruction", message_ref, reason}}`.
  Praxis's `document_retire` tool (`src/tools/document-retire-tools.ts`)
  sends it only inside a signed operator turn (origin `operator`, a verified
  operator message and its saved message reference) and cites that turn's
  message; an email turn, a system turn and any other call are refused before
  Nexus is asked. `reason` is why the document is retired, as he said it or as
  the relaying agent states his instruction (at most `LIMITS.purpose`, 500
  characters), and is recorded as given.
- Nexus reads the cited message itself. It must be a saved message of role
  `user` in the conversation the reference names (409
  `unverified_instruction`), and it must name the document by an exact
  identity: its review link (`/documents/<id>`), its whole id, the start of its
  id (from its first group on) that no other document's id starts with, or its
  registered path (409 `instruction_does_not_name_document`). A title is never
  matched. Whether his words ask for retirement is the relaying agent's
  reading; the reason it gives is what the record keeps.
- The cited revision must be current with that content hash (409
  `stale_revision`) and its file available (409 `file_unavailable`). His
  message must have been sent after that version was captured, after his
  latest decision on the document and after he last put it back in his queue
  (409 `stale_instruction`). The document must be waiting for his review (409
  `review_not_waiting`).
- Anything still attached is listed instead of retired over: 409
  `retirement_attached` with `attached`, each item `{ code, message, after,
  confirmable }`, where `after` says what retiring would leave of it. He can
  confirm an intended action of send, publish or implement (`pending_action`:
  retiring records no approval, so it is not carried out), an unsent outgoing
  message (`outgoing_unsent`: nothing is cancelled), unsubmitted draft review
  work (`draft_comments`: the draft stays) and active tasks waiting on it
  (`waiting_tasks`: they keep waiting). Open or failed replacement work
  (`replacement_in_progress`, `replacement_failed`) and an agent review waiting
  for his choices (`agent_review_waiting`) keep the document out of Reference
  whatever retiring does, so they are settled first. When every item is
  confirmable, Nexus records that he is being asked (an informational
  `document_retirement_asked` activity entry with the codes) and answers
  `asked: { message_ref, revision_id, codes, asked_at }`.
- A later message of his in the same conversation, saved after that question,
  confirms it: Praxis sends the same request with
  `ground.confirm: { message_ref, codes }` (the codes he confirmed; 409
  `unverified_confirmation` for a message that is not his in that
  conversation). Nexus retires only when the question was asked for this
  revision and the confirmation covers every item still attached; otherwise it
  lists them and asks again.
- Retiring records the ground (`message_ref`, `reason`, `named_by`,
  `revision_id`, and `confirmed` with his confirming message, the codes and
  when he was asked), clears the review requirement and records one
  informational `document_retired` activity entry, as §13.3 and §13.9 do. It
  records no approval, decision or answer; unanswered decision items stay
  unanswered, and nothing is sent or cancelled. The same request again answers
  with the retirement it made. His request-review (§13.5) puts the document
  back; that instruction never retires it again (409
  `instruction_already_applied`) and an older message cannot
  (`stale_instruction`): only a new instruction of his does.

`server/__tests__/document-operator-instruction-store.test.js` covers the
naming rule, the attachments and what retiring leaves of each, the recorded
question, the ground's shape, the store's re-checks under the write lock and the
rebuild of a retirement table from before this ground;
`server/__tests__/document-operator-instruction-retirement.test.js` covers the
route over HTTP (his message read by Nexus, each refusal with its code, the
question and a confirming reply, the retirement record with no decision or
answer, request-review putting it back and the same instruction refused after
that). Praxis's `tests/document_retire_tool.test.ts` covers the tool's
refusals outside a signed operator turn and what it relays. Activation: at API
startup a retirement table from before this ground is rebuilt to accept it, its
rows kept, so the live :4000 accepts the ground only after the Nexus API
restarts on this code; until then it answers 400 `invalid_retirement_ground`,
which the tool relays as a refusal.

## 14. Moving a registration when the run that wrote it lands (2026-11-24, task ec3e1d0c)

A Praxis run writes in its own Git worktree
(`/Volumes/Projects/.praxis-worktrees/<task>/<repository>`) and registers its
documents there. When QA passes, the run's commits land in the checkout of the
target branch and the worktree is removed. A registration that still names the
worktree path then points at a file that is gone: the document reads from its
captured revision, but decisions, Finish review and request-review answer 409
`file_unavailable` (`outside_roots`). Before this section, 41 documents had
been stranded that way, 14 of them waiting for Robert's review.

### 14.1 The operation

`POST /api/documents/relocations` with
`{ from_root, to_root, source?, task_id?, reason? }`:

- `from_root`: the run worktree, an absolute normalized path (no trailing
  separator, not `/`). It need not exist any more.
- `to_root`: the checkout the run landed in (an existing directory), or `null`
  when no checkout has the target branch checked out. The two may not overlap.
- `source`: `landing` (default; Praxis, when a run lands) or `repair` (the
  one-time repair of documents stranded before landings moved them).
- `task_id`, `reason`: recorded with each move (the reason at most 500
  characters, the purpose bound of a declaration).

A request that is refused moves nothing:

- `400 unsupported_relocation`: the body is in a shape this TheNexus does not
  read: a field or a `source` it does not know, or `from_root` or `to_root`
  left out. That is a client of another version; an update of either side
  clears it, so a client may ask again.
- `400 invalid_relocation`: a value it refuses: a body that is not a JSON
  object, a root that is not an absolute normalized path, overlapping roots,
  an empty `task_id`, a `reason` over 500 characters. The same request is
  refused again.
- `409 to_root_missing`: `to_root` is not an existing directory when it looks.
- `403 cross_site`: a cross-site request.

For every document registered at a path inside `from_root`, the landed copy is
the file at the same relative path under `to_root`. The registration moves only
when that file:

1. resolves inside the registered project roots (the boundary every
   registration passes) and sits at exactly that path, not behind a link; and
2. holds exactly the bytes of the document's current revision: the bytes
   `GET /api/documents/:id/raw?revision=` serves for it (section 5). That is
   the revision's exact text when its capture kept one
   (`review_document_revision_exact`, written whenever the file's exact text
   differs from its normalized text), otherwise its text; a binary revision
   and a design package (its package hash) are already filed under the hash of
   their exact bytes.

The same transaction records the landed path for each matching revision
asset, including each design member resolved by its manifest key. A path
is bound to the immutable asset row only when the landed bytes have the
asset's recorded SHA-256. The asset route and readiness check can then use
that path when the blob is absent, including for videos above the blob limit.
The registered asset path remains available as capture provenance.

The rule is the same for every document, declared or not. A legacy
registration files its revisions under the hash of its line-normalized text
(section 1), which a landed file with other line endings or without the byte
order mark also has; such a file is left, because a move carries every
decision and comment on to bytes nobody reviewed. A legacy revision captured
before its exact text was kept holds only its normalized text, so only a
landed file of exactly that text matches it; a landed copy with CR line
endings or a byte order mark is left and named. Revision capture itself is
unchanged: a moved legacy registration's next capture files the same bytes
under the same normalized hash and finds the same revision.

A move changes the document's `path`, its `root_project_id` and, for a `path:`
key (which is the registration's path), its `deliverable_key`
(`path:<old>` becomes `path:<new>`, so a later registration of the landed file
without a key finds the same document). A producer's own key never changes.
Nothing else changes: the id, revisions, decisions, reviews and comments,
drafts, replacements, retirements, the review requirement and waiting tasks
stay as they are; no revision, decision, notice or delivery is recorded, and an
outgoing grant (bound to the revision and its exact bytes, never the path)
stays in force. Each move is recorded once in the append-only
`review_document_relocations` table.

### 14.2 The answer

`200 { from_root, to_root, applied, relocated, already_relocated, left }`.
Every entry names the document (`document_id`, `title`, `requires_review`,
`task_id`), `from_path`, `to_path`, `revision_id`, `registered_hash` (the
SHA-256 of the bytes the current revision holds, as in 14.1; for a legacy
revision with CR line endings or a byte order mark this differs from its
`content_hash`) and `landed_hash` (the SHA-256 of the landed file's bytes):

- `relocated`: moved by this call, with `from_deliverable_key`,
  `to_deliverable_key` and `relocation_id`. The record of the move keeps the
  hash of the bytes that moved.
- `already_relocated`: moved out of this `from_root` by an earlier call and
  still at the path it was moved to (`relocated_at`).
- `left`: not moved, with `reason`:
  `hash_mismatch` (both hashes given; `detail` is
  `only the line endings or byte order mark differ` when the landed file has
  the revision's normalized text, otherwise null), `landed_file_missing`,
  `landed_file_refused` / `landed_file_unreadable` (`detail` is the registry
  code), `landed_path_is_a_link` (`detail` is where it resolves),
  `no_landed_checkout`, `no_revision`, or a refusal of the compare-and-set:
  `path_changed`, `revision_changed`, `path_occupied` / `key_occupied`
  (`detail` names the document holding it).

A document that is left stays registered where it was and stays readable from
its captured revision.

### 14.3 Exactly once

Each move is one compare-and-set in one immediate SQLite transaction: the
document must still be at the path, and on the revision, the caller hashed. A
repeated call (a retried landing, a restart between the merge and the worktree
removal) finds the document no longer inside `from_root` and answers it from
the record of the earlier move; a concurrent call that loses the race answers
it the same way. Nothing is moved twice and no document or revision is created.

### 14.4 Consumer guidance for Praxis

Praxis calls this from the one merge path (`src/orchestrator/run-merge.ts`)
after the work has landed and before the worktree is retired, for each
repository the run landed in, with `to_root` the checkout the target branch is
checked out in. The landing result names what moved and what was left (with
both hashes). TheNexus unreachable or failing (a 5xx) makes the landing wait
and retry with the worktree still in place, so its documents stay decidable; a
404 (a Nexus API not yet restarted on this code) is reported and does not hold
the landing. For a worktree kept for its documents, Praxis asks again at later
landings after a 404 or a `400 unsupported_relocation` (either side updating
clears them), and hands the worktree to a person after a
`400 invalid_relocation` (the same request would be refused again).

Since task fadcf940 (2026-12-08) Praxis also carries into the landed checkout
the file of each document left as `landed_file_missing` whose path no commit
holds (a file the repository ignores, which git deletes with the worktree
without a word), when that file holds the revision's exact bytes, and asks
again, so this route moves it by the same rule. A worktree that any
registration still points into is not removed: it stays marked for a later
landing to settle while one could still carry and move the document, and
otherwise stays for a person with each document and its reason. Before closing
a worktree its task left unused, Praxis asks with `to_root: null` and keeps the
worktree when anything is registered inside it or the route cannot answer. A
one-time `repair` run that day restored the files of documents registered in
worktrees already removed, from their stored revisions, and moved each by this
route (Praxis `scripts/restore-vanished-run-documents.mts`).

### 14.5 Verification and activation

`server/__tests__/document-relocations.test.js` covers a landed document
staying decidable with the same id, revision, review and comments after the
worktree is removed (and the same landing without the move answering 409
`file_unavailable`), a mismatched and a missing landed file named with both
hashes and no revision recorded, registrations without a declaration moving
only to landed files with their exact bytes (LF and CRLF) while a landed copy
with other line endings or without the byte order mark is left with both byte
hashes, the same path, revision and revision count and no record of a move, a
repeated and a raced move moving once, a
`path:` key moving with the path so later registrations from the main checkout
(same and other task, same and new bytes) land on the same document, the
store's refusals, request validation (each refusal with its code,
`unsupported_relocation` told apart from `invalid_relocation`) and
`to_root: null`.

Activation: the table is created additively at API startup; the live :4000
serves the route only after the Nexus API restarts on the new code.

## 15. Review grounds: only what holds something up (2026-11-25, task dcc2a7be)

Why: on 2026-11-25 Robert wrote that the system "generates a LOT of
documents that are tagged for my review, many of them unnecessarily" and
asked to reduce Needs your review "to only documents that are holding up next
steps" (`nexus://conversation/a821fe1e-4d76-4a3f-82e1-8872be4ac289/message/24cc8155-1d4a-44f3-a7b6-a42093976536`).
Offered a filter only (A), a rule at the source only (B) or both plus a
one-time re-sort of the documents then waiting (C), he chose "go with C"
(`nexus://conversation/a821fe1e-4d76-4a3f-82e1-8872be4ac289/message/8f6068f1-bbe7-4200-b59c-9d9bebf27469`).
A finished report with no decision in it no longer reaches Reviews: it is
registered as reference, and he still gets its chat link. Approvals stay his
alone; nothing in this section records a decision.

### 15.1 The four grounds

A document is in Needs your review only while something is waiting on it:

| Ground (`type`) | Holds when |
|---|---|
| `task` | an active task (not completed or archived) is on its waiting-task list (`blocking_task_ids`, §9) |
| `decision` | decision items bound to its current version, at least one without an answer Robert has sent; an agent's suggested edits to its current version waiting for his choices; or a decision recorded by the re-sort (15.6) for its current version, until he records a decision after it |
| `gated_action` | its `intended_action` is `send`, `publish` or `implement`, so his approval is what allows it |
| `operator_request` | Robert asked to see it: a message of his cited by its saved reference, his own Move to review queue (request-review), or changes he requested on an earlier version; each counts until he records a decision after it. A Move to review queue on a retired document also counts through the retirement it reopened (`reopened_via: "request_review"`), since the API from before this section recorded that put-back only there |

"Approve this as ready" on a finished report, a walkthrough, an evidence file
or a sign-off on something already merged or live is not a ground. Whether a
ground is in force is computed in SQL from the document's state (one
expression shared by the list filter, the counts and every read), so a ground
holds whether or not a caller named it: declared open decision items, an
active waiting task or a gated intended action keep a document waiting on
their own. Robert's chat request is the one ground a caller has to name,
because only the caller knows it.

### 15.2 Naming a ground at registration

The declared form (§1) accepts `deliverable.review_ground`: one object or a
list of them, only with `requires_review: true` (otherwise 400
`invalid_deliverable`).

| Entry | Holds when |
|---|---|
| `{ "type": "task", "task_ids"?: [...] }` | an active task on the waiting-task list as declared (`deliverable.blocking_task_ids`); with `task_ids`, one of those |
| `{ "type": "decision", "decision_ids"?: [...] }` | a decision item declared on this version is unanswered; named ids must be declared on it |
| `{ "type": "gated_action", "intended_action"?: "send" \| "publish" \| "implement" }` | the document's intended action is one of those (and the named one) |
| `{ "type": "operator_request", "message_ref": "nexus://conversation/<id>/message/<id>" }` | Nexus reads the saved message: it is in that conversation, its role is `user` (Robert's own) and it was sent after the latest decision on the document |

Content is never refused: an entry with an unknown type or field, a malformed
reference or a ground that does not hold is reported in `rejected` with its
reason, and the registration goes on to the outcome below. Each named ground
that holds is recorded with the registration
(`review_documents.review_ground`: `{ grounds, rejected, registration_id,
revision_id, recorded_at, recorded_by }`); a caller that names nothing leaves
the record as it was. The receipt carries `review_ground: { named, rejected }`
only when one was named, so receipts and duplicate detection for callers that
name nothing are unchanged, and a byte-identical retry returns its first
receipt.

### 15.3 Outcomes

The registration response adds top-level `review_ground` (null when the
registration did not ask for review): `{ outcome, message, in_force, named,
held, rejected, reasons? }`, where `in_force` lists each ground in force in
words (15.4).

| `outcome` | When |
|---|---|
| `waiting` | a ground is in force: it is in Needs your review |
| `kept_waiting` | none is in force now, but the document was already waiting under a ground in force or one recorded since it last left the queue: this revision keeps it there (the existing behaviour for revisions), listed under Tagged, nothing waiting |
| `reference` | not waiting: registered as reference through the retirement record (ground `no_review_ground`, 15.5), or `requires_review` was already false |
| `approved` | this version is already approved |
| `left_waiting` | nothing is waiting, but a §13.4 guard keeps it waiting (`reasons` lists each), or this registration already moved it to Reference once and Robert put it back since (`already_recorded`) |

A registration that asks for review without a ground in force is never
refused and never silently accepted: it is registered as reference, the
response carries the retirement (`retirement.action: "retired"`) and
`message` says why and what to name. A later registration of the same bytes
under which a ground holds puts it back (`retirement.action:
"reopened_by_ground"`): a ground it names (unless it is the registration that
moved it), or one that holds without being named, such as the send it now
declares, an active task added to its waiting-task list or decision items it
declares. A retry that changes nothing returns its first receipt and leaves
the document in Reference (§13: a replay never undoes a retirement), even when
a read has captured newer bytes since. Decision items are metadata, outside the
fingerprint that makes a registration a retry, so a retry that declares them
on these bytes for the first time puts it back. Request-review puts it back
too (§13.5).

### 15.4 Lists, counts and reads

- `GET /api/documents?status=needs_review&ground=in_force|none` splits the
  bucket; `ground` with any other status, or another value, is
  `400 invalid_query`. The response echoes `ground` (null when not given).
- Every row adds `review_grounds` (each ground in force, with the facts behind
  it and a plain `summary`, such as `Task “Ship the launch” is waiting on your
  review.` or `A decision is waiting for your answer: …`) and
  `ground_in_force`. Only rows waiting for review (§13.2's queue rule) have
  grounds in force.
- `GET /api/documents/counts` adds `grounds: { needs_review: { in_force, none } }`
  for the same filters; the two add up to `counts.needs_review`.
- `GET /api/documents/:id` adds the same two fields; `document.review_ground`
  is the stored record.
- A ground lapses with its facts (the task completes, the decisions are
  answered, Robert decides). The document keeps its status and is listed under
  Tagged, nothing waiting until something waits on it again; nothing moves it
  to Reference by itself.

### 15.5 Retirement grounds

Two grounds join §13.9. Both record no decision, keep the waiting-task list,
drafts, comments and declaration, and are put back by request-review:

- `no_review_ground`: `{ type, registration_id, revision_id, task_id, code,
  rejected }`, `code` `no_review_ground` (nothing named, `rejected` empty) or
  `invalid_review_ground` (each named ground that did not hold, with its
  reason). Reason: "Registered as reference: registration … asked for your
  review without naming anything waiting on it …".
- `review_resort`: `{ type, message_ref, task_id, finding }`, citing Robert's
  ruling, the task that carried out the re-sort and what reading the document
  found. Reason: "Re-sorted to Reference under your ruling (…): nothing was
  waiting on it. <finding>".

The §13.4 guards apply to both, checked in the same immediate transaction as
the move. A table created before these types existed is rebuilt at startup
with its rows, indexes and triggers.

### 15.6 The one-time re-sort

The documents waiting when the task ran were each read and sorted once under
the same rule (`scripts/reviews-resort.js`, report
`docs/reports/2026-11-25-reviews-resort.md`):

- A ground applies: it is recorded. Where the document's own brief poses a
  decision, it is recorded on the current version in the ground record as
  `{ type: "decision", source: "review_resort", id, question, recommendation,
  options | action, revision_id, ruling, task_id, recorded_at }` (checked with
  the registration rules for decision items first); it holds on that version
  until any later decision on the document (Approve document, or Request
  changes with his answer in the comment). It is deliberately not declared as
  `metadata.decision_items`: Praxis carries out decision answers only for items
  it declared itself, so answers to items the re-sort declared would never be
  acted on.
- None applies: the document moves to Reference with the `review_resort`
  retirement ground and no decision row.
- A guard holds (unsent mail, draft comments, waiting tasks, open replacement
  work, a waiting agent review): it stays, and the report says why.

The script takes the outcomes from a plan
(`scripts/reviews-resort-2026-11-25.json`: the ruling, the snapshot time and,
per document, the version read, the outcome and what the reading found). It
first runs the additive migrations of 15.5, then applies each document in its
own immediate transaction after re-checking it there: a document that is no
longer waiting, is on another version than the one read, or was decided by
Robert after the snapshot is skipped; a move also needs no ground in force at
that moment and every §13.4 guard clear. A second run reports what the first
did and writes nothing. Without `--execute` it is a read-only preview.

One exception is named per document in the plan
(`declared_decisions_answered`): decision items Robert answered in the free
text of a review, which Nexus holds no structured answer for, so 15.1 alone
reads them as open. Such a document moves only when that is its sole ground in
force and the Praxis decision record the plan names, read at run time, is for
that document and its current version and holds an answer to every declared
item. The Nexus still reads those items as open, so a new registration of
such a document's bytes asking for review brings it back (15.3); a retry of
its earlier registration does not.

The run on 2026-11-25 (live at 16:56:51Z, after a backup at
`/Volumes/Projects/TheNexus/backups/nexus-2026-11-25-before-reviews-resort.db`)
covered the 28 documents waiting at the snapshot (15:05:11Z): 18 moved to
Reference (one, the open-task audit, under the exception), decisions were
recorded on 7, and 3 stayed. Two of those have a ground in force. The third,
a verification walkthrough for merged work (9b88f69f), had been left waiting
because the reading was not sure; QA review asked for a firm call, and a
second run the same day (live at 18:10:42Z, after a backup at
`/Volumes/Projects/TheNexus/backups/nexus-2026-11-25-before-reviews-resort-repair.db`)
moved it after a fuller reading found nothing waiting on it. In all, 19
moved, 7 were recorded and 2 stayed. The decision rows were 31 before and
after each run.

### 15.7 Consumer guidance for Praxis

Name `deliverable.review_ground` on every declaration that asks for review:
the waiting task (with `blocking_task_ids`), the decision items, the gated
action, or Robert's chat message by its saved reference. Read the outcome from
the response's `review_ground`, not the receipt. Until Praxis names grounds,
its registrations keep working: one with nothing in force is registered as
reference, and its receipt (`review_status: "reference"` with the retirement
in force, previous state waiting on this revision) is accepted by Praxis's
receipt check. Announcing reference-only documents in chat is Praxis's side.

### 15.8 Verification and activation

`server/__tests__/document-review-grounds.test.js` covers each of the four
grounds stored and returned by the read, a registration with no ground field
and each kind of invalid ground (registered as reference with the reason, no
decision row), a revision kept waiting, a same-bytes reopening by a ground,
named or not (a send declared, an active task added to the waiting-task list,
decision items declared), a retry and a caller naming nothing, a retry of a
moved document's earlier registration that leaves it in Reference (also after
a read captured newer bytes) while a new declaration brings it back, the
cutoff of grounds recorded before the
document last left the queue, the guards, the list split and counts (with the
400s), the `review_resort` move and its way back through request-review (also
as the earlier API made it, recorded only on the reopened retirement), a
re-sort decision (in force on its version; a new version naming nothing kept
waiting under the separate filter; lapsing after a decision), the migration
of a previous-release retirement table, and the re-sort script itself (plan
checks, preview, a move applied once with no decision row and put back, the
re-checks that keep a document waiting, a recorded decision, and the
declared-decisions exception against a Praxis decision record). The dashboard suites
`documents-index.test.mjs` and `ready-for-review.test.mjs` cover the default
view, the grounds in each row, the Tagged, nothing waiting view and its
address, the empty-state link between them, the bridge count and an API that
predates grounds.

Activation: the `review_ground` column and the wider retirement table are
created additively at API startup; the re-sort created them on the live
database on 2026-11-25. The live :4000 serves the split, the outcomes and the
new reasons only after the Nexus API restarts on the new code; until then it
ignores `ground` (the page says so) and shows a moved document's retirement
without its reason. A document the re-sort moved to Reference is out of the
queue at once, on any code, and one Robert puts back before the restart is
in the default view after it, as his own request.

## 16. Archiving a document record (2026-12-08, task 472b1785)

A registration that should have reused an existing record can leave a second
record for the same file (the Bowery Princes module design, 2026-12-08: the
fix task registered the file without its `module-design` key and got
`a9135272`, beside the real record `5966f3d9`). Archiving takes such a record
out of sight without losing anything, and only on Robert's word.

### 16.1 What an archive is

An archive is a row in `review_document_archives` (`db/document-archives.js`)
kept beside the document, never a change to it. The document row, its
revisions, reviews, comments, decisions, registrations and history stay
exactly as they were, and nothing is deleted. While an archive is in force:

- the record is left out of every document list, total and count, the task
  and project filters, search and the Mail lists (`documentQuery` in
  `db/document-reviews.js`, `listMailDrafts` in `db/document-outgoing.js`), so
  it is gone from Reviews;
- `GET /api/documents/:id` still opens it, with `archive` (the record that
  stands in its place, when, on whose instruction) and the page says so with
  a link to that record and a Restore button;
- it is frozen: a read serves the stored revision without reading the file
  (`file_state: "archived"`), records no new revision, touches no outgoing
  message and settles nothing on or around it (its page, readiness and
  replacement reads reconcile no replacement work and apply no pending
  names); a landing relocation leaves it with reason `archived`;
- it is out of the queue for §13 names: a path name never counts it, so it
  never makes a path ambiguous, and a name that reaches it by id or key
  reports `not_waiting` with reason `archived` and retires nothing;
- every write to it answers `409 document_archived` naming the record that
  stands and its deliverable key: registrations (plain, and declared ones that
  resolve to it by key or path), reviews, comments, decisions, edits,
  replacement work, outgoing messages and agent reviews. A decision consumer
  check reads `reason: "archived"`.

The record that stands lists the records archived in its favour
(`archived_records`).

### 16.2 When archiving is refused

`POST /:id/archive` answers `409 archive_refused` with every reason
(`reasons: [{ code, message, ... }]`) while anything is still going on with
the record:

| code | what holds it |
| --- | --- |
| `review_waiting` | it is waiting for Robert's review (Needs your review or Changes requested) |
| `review_draft` | a review round on it is open (with the comment count) |
| `review_undelivered` | a finished review of it has not reached Praxis |
| `decision_pending` | an unanswered decision on its current version, or an agent review waiting for his choices |
| `action_pending` | its intended action is send, publish or implement |
| `tasks_waiting` | an active task is on its waiting-task list |
| `outgoing_message` | an outgoing message not sent (draft, approved, delivering, uncertain) |
| `replacement_work` | replacement work open or governing its current version, names of what it replaces still pending, or another document's name for it still pending (with `replacing_document_ids`) |
| `stands_for_archived` | an archived record names it as the record that stands |

The record named to stand must exist, differ from the record and not be
archived itself (`404 standing_not_found`, `400 standing_is_self`,
`409 standing_archived`).

### 16.3 The Praxis tool route and Robert's instruction

```
POST /api/documents/:id/archive
Authorization: Bearer <NEXUS_STAKEHOLDER_RUNTIME_KEY>
{ "standing_document_id": "<id>", "instruction": { "message_ref": "nexus://conversation/<id>/message/<id>", "quote": "<his words>" },
  "reason": "<optional>", "task_id": "<optional>" }
```

Only the runtime credential (no credential, the operator credential or a
bridge token: 403; an unconfigured key: 503). Nexus reads the cited message
itself and holds the instruction only when
(`server/services/document-archive-instruction.js`):

1. the message exists in the cited conversation and is Robert's own (role user);
2. the quote is in his own words, never only in the `> opening` line or
   reference a reply-notes bundle copies from the Praxis message;
3. the quote says archive, not negated earlier in its sentence, and is not a
   question unless it is a request ("can you archive it?");
4. Nexus can tell which Praxis message it answers from the saved text: the
   reference above his note in a bundle, or else the conversational message
   just before his;
5. the record is named by its full id in a sentence of his note or of that
   Praxis message about archiving or a duplicate, without the record that
   stands in the same sentence (a sentence naming both does not say which to
   archive: `names_both_records`), and the record that stands is named in one
   of the two.

Refusals are 403 with the failed check as the code (`message_not_found`,
`message_other_conversation`, `not_robert`, `quote_not_found`,
`quote_not_an_instruction`, `answered_message_not_found`, `record_not_named`,
`names_both_records`, `standing_not_named`). The archive keeps the verified
evidence (`instruction`: his message, the quote, the Praxis message answered
and where each record was named). A success is `201`; the same request again
while it is archived is `200` with `duplicate: true`; another instruction
while it is archived is `409 already_archived`; an instruction that archived
it once never archives it again after a restore (`409 instruction_used`).

### 16.4 Restore

`POST /api/documents/:id/restore` with no body takes Robert's own proof: his
verified Access session, his local operator session or his operator
credential. The local session needs no macOS confirmation dialog here
(operator-confirmation.js asks for sends and decisions): a restore records
nothing a consumer acts on and only puts the record back where it was. The
runtime may restore with `{ instruction }` citing a message of his, newer than
the archive, that says restore (or unarchive, bring back, put back) and names
the record. That message must be strictly later than the archive: chat
messages are stored to the second, so one sent in the same second is refused
(`instruction_before_archive`) and he can send it again. If the record is
restored and archived again while a restore request is being checked, the
request restores nothing (`409 archive_changed`, with the archive now in
force). The archive is marked restored, once (a trigger keeps the rest of
the row immutable); the response says `restored_as_it_was` and lists any
difference from the state the archive recorded (`changed_since_archive`).
From then on the record is an ordinary record again: its next read captures
the file as it is.

Each archive and restore writes an Activity event (`document_archived`,
`document_restored`).

### 16.5 The archive of a9135272

`scripts/archive-document.js` runs the same verification and guards straight
against a database file (preview read-only by default, `--execute` to write;
authority `nexus_script`), for a record that must be archived before the API
is live. It archived `a9135272-c9ed-406f-a748-2908a3708b89` in favour of
`5966f3d9-b4a1-49cf-b76d-7c060884ae98` on Robert's
`nexus://conversation/13040ee4-c94c-45d6-a842-86c97003087a/message/b073a7c6-0e88-4030-b040-477c97be8322`
("yes archive and push please", his note under the Praxis report that named
both records). It ran on the live `nexus.db` at 2026-12-08T14:00:09.734Z
(archive `131bedd2-14ef-4c6e-bc19-e58340c640af`, authority `nexus_script`),
after a `.backup` to
`TheNexus/backups/nexus-2026-12-08-before-archive-a9135272-472b1785.db` and a
dry run on a copy. It is the only archive row; the record's document,
revision and registration rows were the same before and after.

### 16.6 Verification and activation

`server/__tests__/document-archives.test.js` covers the archive (lists,
counts, filters, Mail; the page, the stored revision and history; the frozen
record, its reads that settle nothing, the §13 names that skip it, and every
refused write), the restore (as it was, by Robert and by a later instruction;
a restore that loses a race to a new archive; the replay and reuse rules; the
immutable row), each
refusal reason, every instruction check including a swap of the two records,
and the script. `dashboard/src/components/__tests__/document-archives.test.mjs`
covers the banner, Restore and the standing record's notice.
`dashboard/scripts/archive-browser-check.mjs` (with `archive-check-api.cjs`)
drives the built dashboard against a `.backup` copy of the live database:
the archived record's page on desktop and phone, the record that stands,
Reviews before and after Restore, and the instruction's scope; its stills
and report are in `docs/reviews/2026-12-08-archive-duplicate-record-evidence/`.

Activation: the archive table is created additively at API startup (and by
the script). The live :4000 hides an archived record, freezes it and serves
the archive route only after the Nexus API restarts on the new code; until
then the archive row is recorded but the old code ignores it.
