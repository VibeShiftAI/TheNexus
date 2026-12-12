/**
 * Tasks Routes
 * Handles task CRUD, batch creation, reorder, research feedback,
 * approve/reject research/plan, and local task lifecycle updates.
 */
const express = require('express');
const { boardRequestLease, sendLeaseError } = require('../lib/write-leases');
const crypto = require('crypto');
const { resolveModelAssignment, recordModelExecutionSnapshot } = require('../services/model-control');
const { hasRealActivity } = require('../lib/task-activity');
const { requireValidKnowledgeMetadata } = require('../lib/task-knowledge');
const { requireValidReportAudience, requireValidReportSummary, reportAudienceError, stampReportAudience } = require('../lib/report-audience');
const { TaskBoardStatusSchema, normalizeTaskBoardStatus, AntigravityPayloadSchema } = require('@praxis/contract');
const { checkPredecessorGate, triggerSuccessors } = require('../lib/task-sequence');
const { praxisFetch } = require('../services/praxis-client');
const { requireStakeholderAuthority } = require('../services/stakeholder-authority');
const { createContractChangeAuthority } = require('../services/contract-change-authority');
const {
    normalizeSourceClaim, guardSourceUpdate, guardPayloadUpdate, guardDispatchPayload,
    tierOf, UNVERIFIED_OPERATOR_SOURCE, OPERATOR_ORIGIN_SOURCES,
} = require('../lib/provenance');
const { OPERATOR_TASK_HEADER, createOperatorTaskOrigin } = require('../services/operator-task-origin');

/**
 * Canonical-status gate (2026-07-05 unification). Legacy synonyms
 * (complete/done/ready/in-progress/…) normalize silently; anything unknown is
 * a 400 so status drift can never re-enter the board through the API.
 * Returns the canonical value, or null after sending the 400 response.
 */
function requireValidStatus(res, rawStatus) {
    const canonical = normalizeTaskBoardStatus(rawStatus);
    if (canonical === null) {
        res.status(400).json({
            error: `Invalid task status "${rawStatus}". Valid: ${TaskBoardStatusSchema.options.join(', ')}`,
        });
        return null;
    }
    return canonical;
}

function createTasksRouter({ db, PROJECT_ROOT, getProjectById, getAllProjects, callAI, validateInitiativeRequest, pushService, operatorTaskOrigin }) {
    const router = express.Router();
    router.use(boardRequestLease(db));
    // Verified "Robert filed this" labels (server/services/operator-task-origin.js).
    // One instance per router: the attestation verifier's nonce memory lives here.
    const operatorOrigin = operatorTaskOrigin || createOperatorTaskOrigin();

    function repeatOptions(req, body = req.body) {
        if (body.work_repeat === undefined) return undefined;
        const authority = requireStakeholderAuthority(req, 'operator');
        return { authority, repeat: body.work_repeat };
    }
    function admissionError(res, error) {
        if (sendLeaseError(res, error)) return;
        // Refusals carry their detail (reason, undeclared_fields, change_ids) so a client can act on them.
        const { message, status, code, stack, name, ...detail } = error;
        res.status(status || 500).json({ error: message, code: code || 'work_admission_unavailable', ...detail });
    }
    const admissionResponse = task => ({ ...task, title: task.name, createdAt: task.created_at, updatedAt: task.updated_at,
        implementationPlan: task.plan_output, researchReport: task.research_output,
        ...(task.antigravity_payload ? { antigravity_payload: guardDispatchPayload(task) } : {}) });
    router.get('/:taskId/work-admission', async (req, res) => {
        try {
            const token = req.get('x-nexus-board-lease');
            const read = () => db.getWorkAdmission(req.params.taskId);
            const task = token && db.writeLeases ? await db.writeLeases.run({scope:'board'}, read, {token}) : await read();
            res.json(admissionResponse(task));
        }
        catch (error) { admissionError(res, error); }
    });
    router.post('/:taskId/work-admission/concerns', async (req, res) => {
        try {
            const authority = requireStakeholderAuthority(req, 'runtime');
            res.json(admissionResponse(await db.recordWorkAdmissionConcerns(req.params.taskId, req.body, authority)));
        } catch (error) { admissionError(res, error); }
    });
    router.post('/:taskId/work-admission/resolve', async (req, res) => {
        try {
            const authority = requireStakeholderAuthority(req, 'runtime');
            res.json(admissionResponse(await db.resolveWorkAdmission(req.params.taskId, req.body, authority)));
        } catch (error) { admissionError(res, error); }
    });
    // Robert's decision on a genuine executor/QA contract drift hold:
    // approve the drifted contract, or return the task to the authorized one.
    // His own contract edits never reach this endpoint; the PATCH guard
    // records them as authorized (server/services/contract-change-authority.js).
    const contractAuthority = createContractChangeAuthority();
    // Server-owned deltas merge raw canonical storage; GET remains an executor projection.
    for (const [suffix, operation] of [['operator-rulings', 'appendRuling'], ['workspace-delta', 'workspaceDelta']]) {
        router.post(`/:taskId/${suffix}`, async (req, res) => {
            try {
                // Only the workspace-delta planner may carry a sanctioned addition (task a47a00bf).
                const origin = await contractAuthority.classifyWrite(req, req.body, { sanctionable: operation === 'workspaceDelta' });
                const task = await db.applyTaskDelta(req.params.taskId, operation, req.body, { origin });
                if (!task) return res.status(500).json({ error: 'Database error' });
                res.json({ success: true, task: admissionResponse(task) });
            } catch (error) { admissionError(res, error); }
        });
    }

    router.post('/:taskId/work-admission/contract', async (req, res) => {
        try {
            const origin = await contractAuthority.classifyDecision(req);
            const { expected_task_version, decision, change_ids } = req.body || {};
            res.json(admissionResponse(await db.resolveWorkAdmissionContract(req.params.taskId, { expected_task_version, decision, change_ids }, origin)));
        } catch (error) { admissionError(res, error); }
    });

    // Successor auto-start (task sequencing): the completed transition here
    // is the single choke point every completion path goes through — UI,
    // MCP, and the Praxis QA loop all PATCH the task API. Fire-and-forget:
    // a successor dispatch failure must never fail the completing PATCH.
    function maybeTriggerSuccessors(existing, updated) {
        if (!updated) return;
        const before = normalizeTaskBoardStatus(existing.status);
        const after = normalizeTaskBoardStatus(updated.status);
        if (after === 'completed' && before !== 'completed') {
            setImmediate(() => {
                triggerSuccessors(db, updated).catch(err =>
                    console.error('[TaskSequence] Successor trigger crashed:', err.message));
            });
        }
    }

    async function resolveTaskModel(task, projectId, extraLinks = {}) {
        const resolved = await resolveModelAssignment(db, {
            model_assignment: task.model_assignment,
            task,
            projectId,
            project_id: projectId,
            role: 'task'
        });
        await recordModelExecutionSnapshot(db, resolved, {
            project_id: projectId || task.project_id || null,
            task_id: task.id || null,
            ...extraLinks
        });
        return {
            resolvedModel: resolved,
            modelOverride: {
                provider: resolved.provider,
                apiModelId: resolved.apiModelId,
                parameters: resolved.parameters || {}
            }
        };
    }

    // ─── List tasks by project_id (Praxis compatibility) ────────────────
    // Praxis calls GET /api/tasks?project_id=xxx — this was project-scoped
    // (GET /api/projects/:id/tasks) after the refactor but Praxis still
    // expects the flat endpoint.
    //
    // This is the SECOND read path that emits antigravity_payload, so it gets
    // the same dispatch gate as GET /:taskId — the boundary has to hold on
    // every seam a payload can leave through, not just the one the executor
    // fetches today (server/lib/provenance.js guardDispatchPayload).
    router.get('/', async (req, res) => {
        const { project_id } = req.query;
        if (!project_id) return res.status(400).json({ error: 'project_id query parameter is required' });
        try {
            const tasks = await db.getTasks(project_id);
            res.json({ tasks: tasks.map(t => ({
                ...t, title: t.name, createdAt: t.created_at, updatedAt: t.updated_at,
                ...(t.antigravity_payload ? { antigravity_payload: guardDispatchPayload(t) } : {}),
            })) });
        } catch (err) {
            res.status(500).json({ error: 'Database error' });
        }
    });

    // ─── Get single task by ID (Praxis compatibility) ───────────────────
    // This is the exact seam Praxis's executor fetches before dispatch
    // (backends.nexusTaskById → GET /api/tasks/:taskId), so it is the
    // consumption point that has to deny privileged tools to untrusted
    // derived content — see server/lib/provenance.js guardDispatchPayload.
    router.get('/:taskId', async (req, res) => {
        try {
            const task = await db.getTask(req.params.taskId);
            if (!task) return res.status(404).json({ error: 'Task not found' });
            res.json({
                ...task,
                title: task.name,
                createdAt: task.created_at,
                updatedAt: task.updated_at,
                ...(task.antigravity_payload ? { antigravity_payload: guardDispatchPayload(task) } : {}),
            });
        } catch (err) {
            res.status(500).json({ error: 'Database error' });
        }
    });

    // ─── Create Task (top-level) ─────────────────────────────────────────
    // Accepts the full dual-layer shape (@praxis/contract TaskCreateInput):
    // human layer (title/description), machine layer (antigravity_payload),
    // and sequencing (dependencies = predecessors, successor_id).
    router.post('/', async (req, res) => {
        const { project_id, title, name, status, priority, description, model_assignment, antigravity_payload, dependencies, successor_id, source, metadata } = req.body;
        const taskName = title || name;
        if (!project_id || !taskName) return res.status(400).json({ error: 'project_id and title are required' });
        if (!requireValidKnowledgeMetadata(res, metadata)) return;
        if (!requireValidReportAudience(res, metadata)) return;
        const skillRevision = metadata?.skillRevision;
        const qaImprovement = metadata?.qaImprovement;
        if (skillRevision !== undefined && (typeof skillRevision !== 'string' ||
            !/^[a-f0-9]{64}$/.test(skillRevision) || qaImprovement !== undefined)) {
            return res.status(400).json({ error: 'Invalid skill release identity' });
        }
        if (qaImprovement !== undefined && (!qaImprovement || typeof qaImprovement !== 'object' || Array.isArray(qaImprovement)
            || Object.keys(qaImprovement).some(key => !['parentTaskId', 'finalizationId'].includes(key))
            || typeof qaImprovement.parentTaskId !== 'string' || !qaImprovement.parentTaskId.trim()
            || typeof qaImprovement.finalizationId !== 'string' || !/^[a-f0-9]{64}$/i.test(qaImprovement.finalizationId))) {
            return res.status(400).json({ error: 'Invalid metadata.qaImprovement: expected parentTaskId and a 64-hex finalizationId', code: 'invalid_qa_improvement' });
        }
        let canonicalStatus = 'planning';
        if (status !== undefined && status !== null) {
            canonicalStatus = requireValidStatus(res, status);
            if (canonicalStatus === null) return;
        }
        let payload;
        if (antigravity_payload !== undefined && antigravity_payload !== null) {
            const parsed = AntigravityPayloadSchema.safeParse(antigravity_payload);
            if (!parsed.success) {
                return res.status(400).json({ error: 'Invalid antigravity_payload: ' + parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ') });
            }
            payload = parsed.data;
        }
        try {
            const admissionOptions = repeatOptions(req);
            let linkedTaskId;
            // Same board lease and RFC 4122 name-derived UUID convention as
            // linked QA work. This is an idempotency key, never approval.
            const matchesRelease = task => task.id === linkedTaskId && task.project_id === project_id
                && task.metadata?.skillRevision === skillRevision && task.name === taskName
                && task.description === description && task.antigravity_payload?.prompt === payload?.prompt
                && task.antigravity_payload?.workspace === payload?.workspace
                && JSON.stringify(task.antigravity_payload?.target_files) === JSON.stringify(payload?.target_files);
            if (skillRevision) {
                const hash = crypto.createHash('sha256').update('nexus:skill-release:' + skillRevision).digest();
                hash[6] = (hash[6] & 0x0f) | 0x50;
                hash[8] = (hash[8] & 0x3f) | 0x80;
                const hex = hash.subarray(0, 16).toString('hex');
                linkedTaskId = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
                const existing = await db.getTask(linkedTaskId);
                if (existing) {
                    if (!matchesRelease(existing)) return res.status(409).json({ error: 'Skill release scope conflict' });
                    return res.status(200).json(existing);
                }
            }
            const matchesLink = task => task.id === linkedTaskId && task.project_id === project_id
                && task.metadata?.qaImprovement?.parentTaskId === qaImprovement.parentTaskId
                && typeof task.metadata?.qaImprovement?.finalizationId === 'string'
                && task.metadata.qaImprovement.finalizationId.toLowerCase() === qaImprovement.finalizationId.toLowerCase();
            if (qaImprovement) {
                const parent = await db.getTask(qaImprovement.parentTaskId);
                if (!parent) return res.status(404).json({ error: 'QA improvement parent task not found', code: 'qa_improvement_parent_not_found' });
                if (parent.project_id !== project_id || normalizeTaskBoardStatus(parent.status) !== 'completed') {
                    return res.status(409).json({ error: 'QA improvement parent must be completed and in the same project', code: 'qa_improvement_parent_conflict' });
                }
                // The request board lease covers this lookup and normal admitted creation.
                // A retry observes the durable child even if the original response was lost.
                const hash = crypto.createHash('sha256').update(JSON.stringify(['nexus:qa-improvement:v1',
                    qaImprovement.parentTaskId, qaImprovement.finalizationId.toLowerCase()])).digest();
                hash[6] = (hash[6] & 0x0f) | 0x50;
                hash[8] = (hash[8] & 0x3f) | 0x80;
                const hex = hash.subarray(0, 16).toString('hex');
                linkedTaskId = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
                const existing = await db.getTask(linkedTaskId);
                if (existing) {
                    if (!matchesLink(existing)) return res.status(409).json({ error: 'QA improvement task identity has a different immutable link', code: 'qa_improvement_link_conflict' });
                    return res.status(200).json(existing);
                }
            }
            const deps = Array.isArray(dependencies)
                ? [...new Set(dependencies.filter(d => typeof d === 'string' && d))]
                : [];
            for (const depId of deps) {
                if (!(await db.getTask(depId))) {
                    return res.status(400).json({ error: `Predecessor task not found: ${depId}` });
                }
            }
            if (successor_id && !(await db.getTask(successor_id))) {
                return res.status(400).json({ error: `Successor task not found: ${successor_id}` });
            }
            // Provenance boundary: a body-supplied `source` is a claim from a
            // remote writer, capped at agent tier unless the request presents
            // the operator marker. Prevents an agent-authored antigravity
            // payload from entering the board as operator-authored work.
            const claim = normalizeSourceClaim(source);
            if (claim.downgradedFrom) {
                console.warn(`[Provenance] Refused operator-authorship claim "${claim.downgradedFrom}" on task create; recorded as "${claim.source}"`);
            }
            const result = await db.createTask({
                ...(linkedTaskId ? { id: linkedTaskId } : {}),
                project_id, name: taskName, status: canonicalStatus,
                priority: priority === 'high' ? 2 : (typeof priority === 'number' ? priority : 1),
                description: description || '',
                model_assignment: model_assignment || null,
                ...(payload ? { antigravity_payload: payload } : {}),
                ...(deps.length > 0 ? { dependencies: deps } : {}),
                ...(successor_id ? { successor_id } : {}),
                ...(claim.source ? { source: claim.source } : {}),
                ...(metadata !== undefined ? { metadata } : {}),
                last_activity_at: new Date().toISOString()
            }, ...(admissionOptions ? [admissionOptions] : []));
            if (!result) throw new Error('Database did not create task');
            // Admission may reuse a contract already owned by another task. Never
            // relabel that task or bypass its admission identity to force a child.
            if (skillRevision && !matchesRelease(result)) return res.status(409).json({ error: 'Work admission returned a different skill release' });
            if (qaImprovement && !matchesLink(result)) return res.status(409).json({ error: 'Existing work admission owns a different QA improvement link', code: 'qa_improvement_link_conflict' });
            res.status(201).json(result);
        } catch (error) {
            if (sendLeaseError(res, error)) return;
            if (error.status) return admissionError(res, error);
            res.status(500).json({ error: 'Failed to create task: ' + error.message });
        }
    });

    // ─── PATCH update task by ID ─────────────────────────────────────────
    /**
     * Compute the next metadata.suspension block for a PATCH.
     * Returns undefined (leave as-is), null (explicitly cleared), or the
     * merged block. Any of the four suspended_* fields, or a transition INTO
     * "suspended", produces a block; leaving "suspended" keeps history.
     */
    function buildSuspensionPatch(existing, { suspended_at, suspended_reason, suspended_context, resume_action, status }) {
        const fields = { suspended_at, suspended_reason, suspended_context, resume_action };
        const provided = Object.keys(fields).filter(k => fields[k] !== undefined);
        const enteringSuspended = status === 'suspended' && existing.status !== 'suspended';
        if (provided.length === 0 && !enteringSuspended) return undefined;
        if (provided.length > 0 && provided.every(k => fields[k] === null)) return null;
        const prior = (existing.metadata && existing.metadata.suspension) || {};
        // A fresh suspension (entering the status) starts a new block rather
        // than inheriting a stale resumed_at/cancelled_at from the last one.
        const base = enteringSuspended ? {} : { ...prior };
        const next = { ...base };
        if (suspended_at !== undefined) next.suspended_at = suspended_at;
        else if (enteringSuspended) next.suspended_at = new Date().toISOString();
        if (suspended_reason !== undefined) next.reason = suspended_reason;
        if (suspended_context !== undefined) next.context = suspended_context;
        if (resume_action !== undefined) next.resume_action = resume_action;
        return next;
    }

    // ─── Reorder tasks ───────────────────────────────────────────────────
    router.patch('/reorder', async (req, res) => {
        const { ordering } = req.body;
        if (!ordering || !Array.isArray(ordering)) return res.status(400).json({ error: 'ordering array is required' });
        try {
            const success = await db.reorderTasks(ordering);
            if (!success) return res.status(500).json({ error: 'Failed to reorder tasks.' });
            res.json({ success: true, reordered_count: ordering.length });
        } catch (error) {
            if (sendLeaseError(res, error)) return;
            res.status(500).json({ error: 'Failed to reorder tasks: ' + error.message });
        }
    });

    router.patch('/:taskId', async (req, res) => {
        const { taskId } = req.params;
        const { status, research_output, plan_output, walkthrough, status_message, priority, dependencies, successor_id, description, model_assignment, antigravity_payload, name, title, default_executor, default_model, dispatch_instructions, source, suspended_at, suspended_reason, suspended_context, resume_action, knowledge_context, knowledge_need_ids, knowledge_unresolved_need_ids, internal_only, report_audience } = req.body;
        const { report_summary } = req.body;
        if (!requireValidReportSummary(res, report_summary)) return;
        const expectedVersion = req.body.expected_version;
        if (expectedVersion !== undefined && (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0)) {
            return res.status(400).json({ error: 'expected_version must be a non-negative safe integer' });
        }
        if (internal_only !== undefined && typeof internal_only !== 'boolean') {
            return res.status(400).json({ error: 'internal_only must be true or false' });
        }
        if (!requireValidKnowledgeMetadata(res, { knowledge_context, knowledge_need_ids, knowledge_unresolved_need_ids })) return;
        try {
            const existing = await db.getTask(taskId);
            if (!existing) return res.status(404).json({ error: 'Task not found' });
            // The recorded status-report audience (null clears it). Checked against the stored
            // marker: an inherited starting value can be kept as it is, never written anew.
            if (report_audience !== undefined && report_audience !== null) {
                const audienceError = reportAudienceError(report_audience, existing.metadata?.report_audience);
                if (audienceError) return res.status(400).json({ error: audienceError, code: 'invalid_report_audience' });
            }
            const updates = { updated_at: new Date().toISOString() };
            // Accept either `name` (db column) or `title` (UI/MCP term) to fix a task's title.
            if (name !== undefined) updates.name = name;
            else if (title !== undefined) updates.name = title;
            if (status !== undefined) {
                const canonicalStatus = requireValidStatus(res, status);
                if (canonicalStatus === null) return;
                // Predecessor gate — a task may not move into a started
                // status while predecessors are incomplete. `force` is the
                // same escape hatch Praxis's forced dispatches use.
                const gateError = await checkPredecessorGate(db, existing, canonicalStatus, { force: req.body.force === true });
                if (gateError) {
                    return res.status(400).json({ error: gateError, code: 'predecessors_incomplete' });
                }
                updates.status = canonicalStatus;
            }
            if (research_output !== undefined) updates.research_output = research_output;
            if (plan_output !== undefined) updates.plan_output = plan_output;
            if (walkthrough !== undefined) updates.walkthrough = walkthrough;
            if (priority !== undefined) updates.priority = priority;
            if (description !== undefined) updates.description = description;
            if (model_assignment !== undefined) updates.model_assignment = model_assignment || null;
            // Saved dispatch-console defaults (Worker/Model/instructions) — the
            // task screen auto-saves these as the operator edits them.
            if (default_executor !== undefined) updates.default_executor = default_executor || null;
            if (default_model !== undefined) updates.default_model = default_model || null;
            if (dispatch_instructions !== undefined) updates.dispatch_instructions = dispatch_instructions || null;
            // Machine-layer payload (JSON column; ser() encodes, deserRow parses back).
            if (antigravity_payload !== undefined) updates.antigravity_payload = antigravity_payload;
            const { payload_delta, acceptance_criteria_append, payload_ledger } = req.body;
            const deltas = require('../../db/task-deltas');
            if (payload_delta !== undefined || acceptance_criteria_append !== undefined || payload_ledger !== undefined) {
                if (antigravity_payload !== undefined || (payload_delta !== undefined && acceptance_criteria_append !== undefined) || expectedVersion === undefined) {
                    return res.status(400).json({ error: 'Payload deltas require expected_version and cannot accompany a replacement or a conflicting delta', code: 'task_delta_invalid' });
                }
                let current = existing;
                if (payload_delta !== undefined) current = { ...current, antigravity_payload: deltas.payloadDelta(current, payload_delta) };
                if (acceptance_criteria_append !== undefined) current = { ...current, antigravity_payload: deltas.appendCriteria(current, acceptance_criteria_append) };
                if (payload_ledger !== undefined) current = { ...current, antigravity_payload: deltas.ledgerPayload(current, payload_ledger) };
                updates.antigravity_payload = current.antigravity_payload;
            }
            // Predecessors — every listed task must complete before this one
            // starts. ser() in the db layer JSON-encodes arrays; deserRow
            // parses it back.
            if (dependencies !== undefined) {
                const deps = Array.isArray(dependencies)
                    ? [...new Set(dependencies.filter(d => typeof d === 'string' && d && d !== taskId))]
                    : [];
                for (const depId of deps) {
                    if (!(await db.getTask(depId))) {
                        return res.status(400).json({ error: `Predecessor task not found: ${depId}` });
                    }
                }
                updates.dependencies = deps;
            }
            // Successor — the single task to start immediately after this one
            // completes. null/'' clears it.
            if (successor_id !== undefined) {
                if (!successor_id) {
                    updates.successor_id = null;
                } else {
                    if (successor_id === taskId) {
                        return res.status(400).json({ error: 'A task cannot be its own successor' });
                    }
                    if (!(await db.getTask(successor_id))) {
                        return res.status(400).json({ error: `Successor task not found: ${successor_id}` });
                    }
                    updates.successor_id = successor_id;
                }
            }
            // Suspension state lives under metadata.suspension (the tasks
            // table has no suspended_* columns — see P0-11). Praxis PATCHes
            // {status:"suspended", suspended_at, suspended_reason,
            // suspended_context, resume_action}; the resume route and the
            // dashboard read it back from metadata.suspension. Leaving
            // "suspended" via PATCH keeps the block as history unless the
            // caller explicitly nulls the fields.
            const suspensionPatch = buildSuspensionPatch(existing, { suspended_at, suspended_reason, suspended_context, resume_action, status: updates.status });
            if (status_message !== undefined || suspensionPatch !== undefined || knowledge_context !== undefined || knowledge_need_ids !== undefined || knowledge_unresolved_need_ids !== undefined || internal_only !== undefined || report_audience !== undefined || report_summary !== undefined) {
                updates.metadata = { ...(existing.metadata || {}) };
                // A narrow PATCH surface prevents knowledge backfills from
                // replacing unrelated metadata or writing verification state.
                if (knowledge_context !== undefined) updates.metadata.knowledge_context = knowledge_context;
                // Internal-only work never appears in a client status report
                // (Praxis src/stakeholders/report-model.ts). false clears the flag.
                if (internal_only === true) updates.metadata.internal_only = true;
                else if (internal_only === false) delete updates.metadata.internal_only;
                // Who sees this task in a client status report, as recorded by whoever sets it.
                if (report_audience === null) delete updates.metadata.report_audience;
                else if (report_audience !== undefined) updates.metadata.report_audience = stampReportAudience(report_audience, existing.metadata?.report_audience);
                if (report_summary === null) delete updates.metadata.report_summary;
                else if (report_summary !== undefined) updates.metadata.report_summary = report_summary;
                if (knowledge_need_ids !== undefined) updates.metadata.knowledge_need_ids = knowledge_need_ids;
                if (knowledge_unresolved_need_ids !== undefined) updates.metadata.knowledge_unresolved_need_ids = knowledge_unresolved_need_ids;
                if (status_message !== undefined) updates.metadata.status_message = status_message;
                if (suspensionPatch !== undefined) {
                    if (suspensionPatch === null) delete updates.metadata.suspension;
                    else updates.metadata.suspension = suspensionPatch;
                }
            }
            // Provenance never rises on update — a task filed by an agent cannot
            // be relabelled as operator-authored by a later write — and
            // installing a NEW executable payload is itself an unverifiable
            // authority claim, so it caps the resulting tier independently of
            // whether this write also touches `source` (server/lib/provenance.js).
            let nextSource;
            if (source !== undefined) {
                const guarded = guardSourceUpdate(existing.source, source);
                if (guarded.refused) {
                    console.warn(`[Provenance] Refused provenance promotion "${existing.source}" -> "${source}" on task ${taskId}`);
                } else {
                    nextSource = guarded.source;
                }
            }
            const hasNewPayload = (antigravity_payload !== undefined && antigravity_payload !== null) ||
                (payload_delta !== undefined && ['prompt', 'commands'].some(key => Object.hasOwn(payload_delta, key)));
            const payloadDowngrade = guardPayloadUpdate(existing.source, hasNewPayload);
            if (payloadDowngrade !== undefined && (nextSource === undefined || tierOf(nextSource) > tierOf(payloadDowngrade))) {
                console.warn(`[Provenance] Payload replaced on task ${taskId} — capping provenance "${nextSource || existing.source}" -> "${payloadDowngrade}"`);
                nextSource = payloadDowngrade;
            }
            if (nextSource !== undefined) updates.source = nextSource;
            // A write that only records the report audience is a label, as on a checkpoint
            // definition. It keeps updated_at, which Praxis reads as a done task's delivery date when
            // no completion instant is recorded (taskCompletionDate in its report model), so
            // confirming or changing an audience never moves old work into the current report.
            if (existing.updated_at && Object.keys(req.body).every(key => ['report_audience', 'report_summary', 'expected_version'].includes(key))) {
                updates.updated_at = existing.updated_at;
            }
            // last_activity_at moves only on REAL changes (never on the
            // same-value rewrites the daily sweeps produce) — Groundskeeper.
            if (hasRealActivity(existing, updates, req.headers)) {
                updates.last_activity_at = updates.updated_at;
            }
            // Who is writing, as far as Nexus can verify: Robert's own contract
            // changes are authorized at any phase; everyone else's are recorded,
            // and held while an executor or QA session can be reading the brief.
            // A claimed origin that cannot be proved refuses the whole write.
            const origin = await contractAuthority.classifyWrite(req);
            console.log(`[Task Sync] Updating task ${taskId}: ${Object.keys(updates).filter(k => k !== 'updated_at').join(', ')} (origin ${origin.kind})`);
            const updated = await db.updateTask(taskId, updates, expectedVersion ?? existing.version, { origin });
            if (!updated) return res.status(500).json({ error: 'Database error' });
            maybeTriggerSuccessors(existing, updated);
            res.json({ success: true, task: updated });
        } catch (err) {
            if (sendLeaseError(res, err)) return;
            if (err.code === 'task_version_conflict') {
                return res.status(409).json({ error: err.message, code: err.code });
            }
            if (err.status && err.code) {
                const { message, status, code, stack, ...detail } = err;
                return res.status(status).json({ error: message, code, ...detail });
            }
            console.error('[Task Sync] Error updating task:', err);
            res.status(500).json({ error: 'Database error' });
        }
    });

    // ─── Batch create tasks ──────────────────────────────────────────────
    router.post('/batch', async (req, res) => {
        const { project_id, tasks } = req.body;
        if (!project_id || !tasks || !Array.isArray(tasks)) return res.status(400).json({ error: 'project_id and tasks array are required' });
        if (tasks.length > 50) return res.status(400).json({ error: `Batch too large (${tasks.length}). Max 50 tasks per batch.` });
        try {
            const admissionOptions = tasks.map(task => repeatOptions(req, task));
            const project = await db.getProject(project_id);
            if (!project) return res.status(404).json({ error: `Project '${project_id}' not found.` });
            const stableIdToRealId = new Map();
            for (const task of tasks) {
                if (!requireValidKnowledgeMetadata(res, task.metadata)) return;
                if (!requireValidReportAudience(res, task.metadata)) return;
                if (task.status !== undefined && task.status !== null) {
                    const canonicalStatus = requireValidStatus(res, task.status);
                    if (canonicalStatus === null) return;
                    task.status = canonicalStatus;
                }
            }
            // Praxis's chat dispatch attests that Robert asked for this task in a
            // verified chat turn. One attestation covers exactly one task (it
            // signs the project and that task's name); anything else falls back
            // to the ordinary claim cap below.
            let attestedSource;
            const attestation = req.get(OPERATOR_TASK_HEADER);
            if (attestation !== undefined) {
                const verdict = tasks.length === 1
                    ? operatorOrigin.verifyChatAttestation(attestation, { projectId: project_id, name: tasks[0]?.name })
                    : { ok: false, reason: 'not-single-task' };
                if (verdict.ok) attestedSource = verdict.source;
                else console.warn(`[Provenance] Operator-task attestation refused (${verdict.reason}) on batch create in project ${project_id}; source claims capped as usual`);
            }
            const preparedTasks = tasks.map(task => {
                const realId = crypto.randomUUID();
                if (task.stable_id) stableIdToRealId.set(task.stable_id, realId);
                // Same provenance boundary as the single-create path — this is
                // the endpoint praxis-mind (and therefore every MCP agent)
                // writes through.
                const claim = normalizeSourceClaim(task.source);
                if (claim.downgradedFrom && !attestedSource) {
                    console.warn(`[Provenance] Refused operator-authorship claim "${claim.downgradedFrom}" on batch task "${task.name}"; recorded as "${claim.source}"`);
                }
                const recordedSource = attestedSource || claim.source;
                return {
                    ...task, id: realId, project_id,
                    ...(recordedSource ? { source: recordedSource } : {}),
                    last_activity_at: new Date().toISOString(),
                };
            });
            for (const task of preparedTasks) {
                if (task.dependencies?.length > 0) {
                    task.dependencies = task.dependencies.map(depId => stableIdToRealId.get(depId) || depId);
                }
                // successor_id may reference a sibling by stable_id too.
                if (task.successor_id) {
                    task.successor_id = stableIdToRealId.get(task.successor_id) || task.successor_id;
                    if (task.successor_id === task.id) {
                        return res.status(400).json({ error: `Task "${task.name}" cannot be its own successor` });
                    }
                }
                delete task.stable_id;
                delete task.work_repeat;
            }
            const created = await db.batchCreateTasks(preparedTasks, admissionOptions);
            res.status(201).json({
                success: true, project: project.name, created_count: created.length,
                tasks: created.map(t => ({ id: t.id, name: t.name, status: t.status, sort_order: t.sort_order, has_payload: !!t.antigravity_payload, dependencies: t.dependencies || [], successor_id: t.successor_id || null, metadata: t.metadata }))
            });
        } catch (error) {
            if (sendLeaseError(res, error)) return;
            if (error.status) return admissionError(res, error);
            res.status(500).json({ error: 'Failed to batch-create tasks: ' + error.message });
        }
    });

    // ─── Project-scoped task routes ──────────────────────────────────────

    // GET tasks for a project
    // Third read path that emits antigravity_payload — same dispatch gate as
    // the flat list and GET /:taskId (server/lib/provenance.js).
    router.get('/:id/tasks', async (req, res) => {
        const project = await getProjectById(PROJECT_ROOT, req.params.id);
        if (!project) return res.status(404).json({ error: 'Project not found' });
        try {
            const tasks = await db.getTasks(project.id);
            res.json({ tasks: tasks.map(t => ({
                ...t, title: t.name, createdAt: t.created_at, updatedAt: t.updated_at,
                ...(t.antigravity_payload ? { antigravity_payload: guardDispatchPayload(t) } : {}),
            })) });
        } catch (err) {
            res.status(500).json({ error: 'Database error' });
        }
    });

    // POST add task to project
    router.post('/:id/tasks', async (req, res) => {
        const { title, description, model_assignment, dependencies, successor_id, antigravity_payload, source, metadata } = req.body;
        if (!title?.trim()) return res.status(400).json({ error: 'Task title is required' });
        if (!requireValidKnowledgeMetadata(res, metadata)) return;
        if (!requireValidReportAudience(res, metadata)) return;
        let payload;
        if (antigravity_payload !== undefined && antigravity_payload !== null) {
            const parsed = AntigravityPayloadSchema.safeParse(antigravity_payload);
            if (!parsed.success) {
                return res.status(400).json({ error: 'Invalid antigravity_payload: ' + parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ') });
            }
            payload = parsed.data;
        }
        const deps = Array.isArray(dependencies)
            ? [...new Set(dependencies.filter(d => typeof d === 'string' && d))]
            : [];
        for (const depId of deps) {
            if (!(await db.getTask(depId))) {
                return res.status(400).json({ error: `Predecessor task not found: ${depId}` });
            }
        }
        if (successor_id && !(await db.getTask(successor_id))) {
            return res.status(400).json({ error: `Successor task not found: ${successor_id}` });
        }

        let validation = {};
        try {
            validation = await validateInitiativeRequest({ title, description });
        } catch (valErr) {
            validation = { error: valErr.message };
        }

        const project = await getProjectById(PROJECT_ROOT, req.params.id);
        if (!project) return res.status(404).json({ error: 'Project not found' });
        try {
            const admissionOptions = repeatOptions(req);
            // This endpoint used to hardcode source: 'user' for every caller —
            // an unconditional operator-authorship grant to whoever posted
            // here, antigravity_payload included. Route it through the same
            // claim cap as every other create path: nothing over HTTP can
            // assert operator tier (see server/lib/provenance.js).
            const claim = normalizeSourceClaim(source);
            // The board's add-task form asks for the operator origin
            // (`operator: true`). Only a verified operator session earns
            // `operator:board`; without one the idea is still saved, under the
            // unverified label (server/services/operator-task-origin.js).
            const origin = await operatorOrigin.boardOrigin(req);
            if (origin.requested && !origin.verified) {
                console.warn(`[Provenance] Board create asked for operator origin without a verified operator session (${origin.reason}); recorded as "${claim.source || UNVERIFIED_OPERATOR_SOURCE}"`);
            }
            const created = await db.createTask({
                project_id: project.id, name: title.trim(), description: description?.trim() || '',
                status: 'idea', priority: 0, initiative_validation: validation,
                source: origin.verified ? OPERATOR_ORIGIN_SOURCES.board : (claim.source || UNVERIFIED_OPERATOR_SOURCE),
                model_assignment: model_assignment || null,
                ...(payload ? { antigravity_payload: payload } : {}),
                ...(deps.length > 0 ? { dependencies: deps } : {}),
                ...(successor_id ? { successor_id } : {}),
                metadata: { ...metadata, classifiedAt: new Date().toISOString() },
                last_activity_at: new Date().toISOString()
            }, ...(admissionOptions ? [admissionOptions] : []));
            res.json({
                success: true, task: { ...created, title: created.name, createdAt: created.created_at },
                ...(origin.requested ? { operator_origin: { verified: origin.verified, ...(origin.reason ? { reason: origin.reason } : {}) } } : {}),
            });
        } catch (error) {
            if (sendLeaseError(res, error)) return;
            if (error.status) return admissionError(res, error);
            res.status(500).json({ error: 'Failed to create task' });
        }
    });

    // DELETE task
    router.delete('/:id/tasks/:taskId', async (req, res) => {
        const project = await getProjectById(PROJECT_ROOT, req.params.id);
        if (!project) return res.status(404).json({ error: 'Project not found' });
        try {
            const success = await db.deleteTask(req.params.taskId);
            if (!success) return res.status(404).json({ error: 'Task not found or failed to delete' });
            res.json({ success: true, message: 'Task deleted' });
        } catch (err) {
            if (sendLeaseError(res, err)) return;
            res.status(500).json({ error: 'Database error' });
        }
    });

    // PATCH update task (project-scoped)
    router.patch('/:id/tasks/:taskId', async (req, res) => {
        const { taskId } = req.params;
        const { title, description, status, priority, model_assignment } = req.body;
        const project = await getProjectById(PROJECT_ROOT, req.params.id);
        if (!project) return res.status(404).json({ error: 'Project not found' });
        try {
            const existing = await db.getTask(taskId);
            if (!existing) return res.status(404).json({ error: 'Task not found' });
            const updates = { updated_at: new Date().toISOString() };
            if (title !== undefined) updates.name = title.trim();
            if (description !== undefined) updates.description = description.trim();
            if (priority !== undefined) updates.priority = priority;
            if (model_assignment !== undefined) updates.model_assignment = model_assignment || null;
            if (status !== undefined) {
                const gateError = await checkPredecessorGate(db, existing, status, { force: req.body.force === true });
                if (gateError) {
                    return res.status(400).json({ error: gateError, code: 'predecessors_incomplete' });
                }
                updates.status = status;
                if (status === 'idea') {
                    Object.assign(updates, {
                        research_output: null, plan_output: null, walkthrough: null,
                        research_interaction_id: null, supervisor_status: null, task_ledger: [],
                        metadata: {}, initiative_validation: null, research_metadata: null, plan_metadata: null
                    });
                }
            }
            if (hasRealActivity(existing, updates, req.headers)) {
                updates.last_activity_at = updates.updated_at;
            }
            const oldStatus = existing.status;
            const updated = await db.updateTask(taskId, updates);
            maybeTriggerSuccessors(existing, updated);
            if (status && status !== oldStatus) {
                const notifyStatuses = ['completed', 'failed', 'blocked', 'awaiting_approval', 'suspended'];
                if (notifyStatuses.includes(status)) {
                    pushService.notifyTaskUpdate(updated, oldStatus).catch(err => console.warn('[Push] Task notification failed:', err.message));
                }
            }
            res.json({ success: true, task: { ...updated, title: updated.name, createdAt: updated.created_at, updatedAt: updated.updated_at } });
        } catch (err) {
            if (sendLeaseError(res, err)) return;
            res.status(500).json({ error: 'Database error' });
        }
    });

    // ─── Research feedback ───────────────────────────────────────────────
    router.post('/:id/tasks/:taskId/research-feedback', async (req, res) => {
        const project = await getProjectById(PROJECT_ROOT, req.params.id);
        if (!project) return res.status(404).json({ error: 'Project not found' });
        const task = await db.getTask(req.params.taskId);
        if (!task) return res.status(404).json({ error: 'Task not found' });
        const newFeedback = { id: crypto.randomUUID(), content: req.body.feedback, createdAt: new Date().toISOString(), action: 'comment', stage: 'research' };
        const updatedFeedback = [...(task.feedback || []), newFeedback];
        await db.updateTask(req.params.taskId, { feedback: updatedFeedback, updated_at: new Date().toISOString() });
        res.json({ success: true, task: { ...task, feedback: updatedFeedback } });
    });

    // ─── Reject research ─────────────────────────────────────────────────
    router.post('/:id/tasks/:taskId/reject-research', async (req, res) => {
        const project = await getProjectById(PROJECT_ROOT, req.params.id);
        if (!project) return res.status(404).json({ error: 'Project not found' });
        const task = await db.getTask(req.params.taskId);
        if (!task) return res.status(404).json({ error: 'Task not found' });
        let updatedFeedback = task.feedback || [];
        if (req.body.feedback) {
            updatedFeedback.push({ id: crypto.randomUUID(), content: req.body.feedback, createdAt: new Date().toISOString(), action: 'reject', stage: 'research' });
        }
        await db.updateTask(req.params.taskId, { status: 'rejected', updated_at: new Date().toISOString(), feedback: updatedFeedback, research_metadata: { ...task.research_metadata, rejectedAt: new Date().toISOString() } });
        res.json({ success: true, task: { ...task, status: 'rejected', feedback: updatedFeedback } });
    });

    // ─── Approve research ────────────────────────────────────────────────
    router.post('/:id/tasks/:taskId/approve-research', async (req, res) => {
        const project = await getProjectById(PROJECT_ROOT, req.params.id);
        if (!project) return res.status(404).json({ error: 'Project not found' });
        const task = await db.getTask(req.params.taskId);
        if (!task) return res.status(404).json({ error: 'Task not found' });
        let updatedFeedback = task.feedback || [];
        const { feedback } = req.body || {};
        if (feedback) updatedFeedback.push({ id: crypto.randomUUID(), content: feedback, createdAt: new Date().toISOString(), action: 'approve', stage: 'research' });
        await db.updateTask(req.params.taskId, { updated_at: new Date().toISOString(), feedback: updatedFeedback, research_metadata: { ...task.research_metadata, approvedAt: new Date().toISOString() } });
        return res.json({ success: true, message: 'Research approved', task: { ...task, feedback: updatedFeedback } });
    });

    // ─── Approve plan ────────────────────────────────────────────────────
    router.post('/:id/tasks/:taskId/approve-plan', async (req, res) => {
        const project = await getProjectById(PROJECT_ROOT, req.params.id);
        if (!project) return res.status(404).json({ error: 'Project not found' });
        try {
            const task = await db.getTask(req.params.taskId);
            if (!task) return res.status(404).json({ error: 'Task not found' });
            const planMeta = task.plan_metadata || {};
            const { feedback } = req.body || {};
            if (feedback?.trim()) {
                planMeta.feedback = [...(planMeta.feedback || []), { id: `fb-${Date.now()}`, content: feedback.trim(), createdAt: new Date().toISOString(), action: 'approve' }];
            }
            await db.updateTask(req.params.taskId, { status: 'building', updated_at: new Date().toISOString(), plan_metadata: { ...planMeta, approvedAt: new Date().toISOString() } });
            const updated = await db.getTask(req.params.taskId);
            return res.json({ success: true, message: 'Plan approved', task: { ...updated, title: updated.name, createdAt: updated.created_at } });
        } catch (err) {
            if (sendLeaseError(res, err)) return;
            res.status(500).json({ error: 'Database error: ' + err.message });
        }
    });

    // ─── Execution Timeline ──────────────────────────────────────────────
    router.get('/:id/features/:featureId/timeline', async (req, res) => {
        try { res.json({ timeline: await db.getExecutionTimeline(req.params.featureId) || [] }); }
        catch (error) { res.status(500).json({ error: 'Failed to get timeline' }); }
    });

    router.post('/:id/features/:featureId/timeline', async (req, res) => {
        try {
            const { stage, action, node_id, details, next_stage } = req.body;
            const step = await db.addExecutionStep(req.params.featureId, { stage: stage || 'unknown', action: action || 'step', node_id, details, next_stage });
            res.json({ success: true, step });
        } catch (error) {
            if (sendLeaseError(res, error)) return;
            res.status(500).json({ error: 'Failed to add timeline step' }); }
    });

    // ─── Inline Comments ─────────────────────────────────────────────────
    router.get('/:id/features/:featureId/comments', async (req, res) => {
        try { res.json({ comments: await db.getInlineComments(req.params.featureId, req.query.stage || null) || [] }); }
        catch (error) { res.status(500).json({ error: 'Failed to get comments' }); }
    });

    router.post('/:id/features/:featureId/comments', async (req, res) => {
        try {
            const { stage, section_id, content, line_start, line_end, author } = req.body;
            if (!stage || !content) return res.status(400).json({ error: 'stage and content are required' });
            const comment = await db.addInlineComment(req.params.featureId, { stage, section_id: section_id || null, content, line_start: line_start || null, line_end: line_end || null, author: author || 'user' });
            res.json({ success: true, comment });
        } catch (error) {
            if (sendLeaseError(res, error)) return;
            res.status(500).json({ error: 'Failed to add comment' }); }
    });

    router.patch('/:id/features/:featureId/comments/:commentId', async (req, res) => {
        try {
            const comment = await db.updateInlineComment(req.params.commentId, { resolved: req.body.resolved });
            if (!comment) return res.status(404).json({ error: 'Comment not found' });
            res.json({ success: true, comment });
        } catch (error) {
            if (sendLeaseError(res, error)) return;
            res.status(500).json({ error: 'Failed to update comment' }); }
    });

    // ─── Resume suspended task ───────────────────────────────────────────
    router.post('/:id/tasks/:taskId/resume', async (req, res) => {
        const { taskId } = req.params;
        const { humanInput, action } = req.body;
        // action: "resume" (default) | "cancel"
        try {
            const task = await db.getTask(taskId);
            if (!task) return res.status(404).json({ error: 'Task not found' });
            if (task.status !== 'suspended') {
                return res.status(400).json({ error: `Task is not suspended (current status: ${task.status})` });
            }

            // Suspension state is stored under metadata.suspension (no
            // suspended_* columns exist on the tasks table — P0-11). The
            // block is kept as history; resume/cancel only stamp it.
            const metadata = { ...(task.metadata || {}) };
            const suspension = { ...(metadata.suspension || {}) };
            const nowIso = new Date().toISOString();

            if (action === 'cancel') {
                metadata.suspension = { ...suspension, cancelled_at: nowIso };
                await db.updateTask(taskId, {
                    status: 'cancelled',
                    metadata,
                    updated_at: nowIso,
                });
                return res.json({ success: true, action: 'cancelled' });
            }

            // Build resume instructions from human input + original context.
            // Praxis may send the context as an object ({question,
            // partialResult, workspace, ...}) or as a plain string.
            const rawContext = suspension.context;
            const context = rawContext && typeof rawContext === 'object' ? rawContext : {};
            const contextText = typeof rawContext === 'string' ? rawContext : null;
            const rawResume = suspension.resume_action;
            const resumeAction = rawResume && typeof rawResume === 'object' ? rawResume : {};
            const resumeInstructions =
                `[RESUMED FROM SUSPENSION]\n` +
                `Previous context: ${context.partialResult || contextText || 'none'}\n` +
                `Question asked: ${context.question || suspension.reason || 'none'}\n` +
                `Human answer: ${humanInput || '(no input provided)'}\n\n` +
                `Continue the task with this guidance.`;

            // Stamp the suspension as resumed and set back to in_progress
            metadata.suspension = { ...suspension, resumed_at: nowIso };
            await db.updateTask(taskId, {
                status: 'in_progress',
                metadata,
                updated_at: nowIso,
            });

            // Re-dispatch to Praxis if the resume action says to
            if (resumeAction.type === 'redispatch' || !resumeAction.type) {
                try {
                    const modelControl = await resolveTaskModel(task, task.project_id || req.params.id);
                    // No client-side timeout here, as before: the resume
                    // hand-off is awaited only for its ack.
                    await praxisFetch('/resume-task', {
                        method: 'POST',
                        body: {
                            nexusTaskId: taskId,
                            workspace: resumeAction.workspace || context.workspace,
                            instructions: resumeInstructions,
                            resolvedModel: modelControl.resolvedModel,
                            modelOverride: resumeAction.modelOverride || modelControl.modelOverride,
                        },
                    });
                } catch (fetchErr) {
                    console.warn('[Tasks] Resume dispatch to Praxis failed:', fetchErr.message);
                    // Task is already set to in-progress — Praxis just won't auto-dispatch
                }
            }

            const updated = await db.getTask(taskId);
            res.json({
                success: true,
                action: 'resumed',
                task: { ...updated, title: updated.name, createdAt: updated.created_at, updatedAt: updated.updated_at },
            });
        } catch (err) {
            if (sendLeaseError(res, err)) return;
            console.error('[Tasks] Error resuming task:', err);
            res.status(500).json({ error: 'Failed to resume task: ' + err.message });
        }
    });

    router.use((error, _req, res, next) => {
        if (!sendLeaseError(res, error)) next(error);
    });
    return router;
}

module.exports = createTasksRouter;
