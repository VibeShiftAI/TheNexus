/**
 * Who may change a task's declared type (antigravity_payload.task_type), at
 * the one write boundary every task update passes: db.updateTask, inside its
 * transaction, so the task routes, the payload deltas and the praxis-mind
 * MCP's nexus_task_update (a PATCH of /api/tasks/:id) are all held to it.
 *
 * Robert's rule (type-declaration B, 2026-11-29; Praxis docs/task-types.md,
 * "Who may change a task's type"): the task's author sets the type when
 * writing the task; Robert may change it at any time; the author may change it
 * before dispatch; the executor working the task never changes its own task's
 * type (the work must not choose the rules that judge it).
 *
 * Nexus knows who is writing only as far as its origins prove it
 * (server/services/contract-change-authority.js classifyWrite):
 *
 *   - `operator` (Robert's verified session or his operator credential) may
 *     change the type at any phase;
 *   - `operator_relayed` (the Praxis runtime credential relaying a decision of
 *     his) may too, when the relayed decision declares payload.task_type among
 *     its fields: a relayed decision authorizes exactly the fields it names,
 *     as for the governed contract (contract_change_mixed otherwise);
 *   - every other origin (the runtime with no relayed decision, the
 *     praxis-mind MCP, executor curls and bridge credentials, the local
 *     dashboard's placeholder bearer) may change it only before dispatch: the
 *     task's status is idea, planning, todo or scheduled, the write does not
 *     move it out of those, and no dispatch of the task or of its QA run is
 *     running. An executor's own task has been dispatched, so the executor
 *     rule holds without Nexus having to know which task the executor runs.
 *
 * A refused write writes nothing, the status or note riding with it included.
 *
 * What counts as a change: only a change of the effective type, read the way
 * Praxis reads it (src/orchestrator/task-type.ts readDeclaredTaskType): one of
 * the seven values, anything else (absent, null, an older source tag such as
 * "maintenance", a typo) reads as general. So declaring the type a task already
 * reads as is not a change, and neither is replacing an older tag with general.
 * A payload replacement that leaves task_type out keeps the declared type: an
 * edit that never mentioned the type is not a decision to reset it to general.
 * Clearing the payload (null) removes a declared type, so it counts as a change
 * to general.
 *
 * The type is not part of the governed contract (work-admission.js contract):
 * it is refused or allowed here, never recorded and held, and adding it to the
 * contract hash would re-fingerprint every task that carries an older tag.
 */
const { normalizeTaskBoardStatus } = require('@praxis/contract');

/**
 * The seven declared types, in Praxis's order (src/orchestrator/task-type.ts
 * TASK_TYPES). The shared contract does not carry them yet; a change to the
 * list is made in both places (the test pins this copy).
 */
const TASK_TYPES = Object.freeze(['code-change', 'written-work', 'document-revision', 'visual', 'release-operations', 'review-only', 'general']);
const FALLBACK_TASK_TYPE = 'general';
const TASK_TYPE_KEY = 'task_type';
/** The field name a contract_change block declares to cover a type change. */
const TASK_TYPE_FIELD = 'payload.task_type';
/**
 * Statuses a task holds before it is dispatched: Praxis's PRE_DISPATCH_STATUSES
 * (src/orchestrator/task-type.ts). `backlog` is not a canonical board status
 * and normalizes to nothing; it is kept so the two lists read the same.
 */
const PRE_DISPATCH_STATUSES = new Set(['idea', 'planning', 'todo', 'scheduled', 'backlog']);
const AUTHORIZING_ORIGINS = new Set(['operator', 'operator_relayed']);

const refuse = (message, status, code, extra = {}) => Object.assign(new Error(message), { status, code, ...extra });

function payloadObject(payload) {
    let value = payload;
    if (typeof value === 'string') {
        try { value = JSON.parse(value); } catch { return null; }
    }
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

/** The declared type, when the payload carries one of the seven. */
function declaredTaskType(payload) {
    const value = payloadObject(payload)?.[TASK_TYPE_KEY];
    return TASK_TYPES.includes(value) ? value : undefined;
}

/** The type every reader acts on: the declared one, else general. */
function effectiveTaskType(payload) {
    return declaredTaskType(payload) ?? FALLBACK_TASK_TYPE;
}

function beforeDispatch(status) {
    if (status === undefined || status === null || String(status).trim() === '') return true;
    return PRE_DISPATCH_STATUSES.has(normalizeTaskBoardStatus(status) ?? String(status).trim().toLowerCase());
}

/**
 * Plan the type side of one task update. Returns the updates to write: the
 * same object, or a copy whose replacement payload carries the declared type
 * it left out. Throws the refusal (status and code set) when the write changes
 * the effective type without the authority to.
 *
 * @param {object} task the stored row, payload parsed (deserRow)
 * @param {object} updates the columns this write sets
 * @param {{ origin?: object, openDispatches?: Array<object> }} context
 */
function guardTaskTypeUpdate(task, updates, { origin, openDispatches = [] } = {}) {
    if (!updates || !Object.prototype.hasOwnProperty.call(updates, 'antigravity_payload')) return updates;
    const stored = task.antigravity_payload;
    const declared = declaredTaskType(stored);
    let next = updates.antigravity_payload;
    let planned = updates;
    const replacement = payloadObject(next);
    if (replacement && declared && !Object.prototype.hasOwnProperty.call(replacement, TASK_TYPE_KEY)) {
        // A replacement written as a JSON string stays a string, with the type added.
        const kept = { ...replacement, [TASK_TYPE_KEY]: declared };
        next = typeof next === 'string' ? JSON.stringify(kept) : kept;
        planned = { ...updates, antigravity_payload: next };
    }
    const from = effectiveTaskType(stored);
    const to = next === null || next === undefined ? FALLBACK_TASK_TYPE : effectiveTaskType(next);
    if (from === to) return planned;

    const given = origin && typeof origin === 'object' ? origin : {};
    const kind = typeof given.kind === 'string' ? given.kind : 'unverified';
    // A verified origin is a credential the route checked, never a label.
    if (AUTHORIZING_ORIGINS.has(kind) && typeof given.authority === 'string' && given.authority) {
        const declaredFields = Array.isArray(given.fields) ? given.fields : Array.isArray(given.declared_fields) ? given.declared_fields : undefined;
        if (kind === 'operator_relayed' && !declaredFields) {
            throw refuse('A relayed operator decision must declare the fields it changes; it names none', 400, 'contract_change_invalid');
        }
        if (declaredFields && !declaredFields.includes(TASK_TYPE_FIELD)) {
            throw refuse(
                `This write changes the task's type (${from} to ${to}), which the ${kind === 'operator_relayed' ? 'relayed decision' : 'operator change'} ` +
                    `did not declare; add ${TASK_TYPE_FIELD} to contract_change.fields when Robert decided the type, or send the type change separately. Nothing was written.`,
                409, 'contract_change_mixed', { undeclared_fields: [TASK_TYPE_FIELD] });
        }
        return planned;
    }
    const running = Array.isArray(openDispatches) ? openDispatches : [];
    const nextStatus = updates.status;
    if (beforeDispatch(task.status) && (nextStatus === undefined || beforeDispatch(nextStatus)) && running.length === 0) return planned;
    const status = task.status ? normalizeTaskBoardStatus(task.status) ?? task.status : 'unknown';
    const why = running.length
        ? `a ${running.some(row => String(row.task_id || '').startsWith('qa--')) ? 'QA ' : ''}run is in flight (status ${status})`
        : nextStatus !== undefined && !beforeDispatch(nextStatus) && beforeDispatch(task.status)
            ? `this write moves it to ${nextStatus}`
            : `it has been dispatched (status ${status})`;
    throw refuse(
        `Task ${task.id}'s type cannot change from ${from} to ${to} here: ${why}, so only Robert may change it now. ` +
            `He can with his verified session or operator credential, or Praxis can relay his decision with ${TASK_TYPE_FIELD} in contract_change.fields ` +
            `(the nexus_tasks operator_decision path). The executor working a task never changes its type. Nothing was written.`,
        403, 'task_type_edit_refused', { task_type: { from, to }, origin: kind });
}

module.exports = {
    TASK_TYPES,
    FALLBACK_TASK_TYPE,
    TASK_TYPE_FIELD,
    PRE_DISPATCH_STATUSES,
    declaredTaskType,
    effectiveTaskType,
    guardTaskTypeUpdate,
};
