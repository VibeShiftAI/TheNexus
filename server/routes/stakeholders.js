/**
 * Stakeholder governance routes (2026-08-22, Robert's directive).
 *
 *  GET  /api/projects/:id/stakeholders       — { decision_makers, members }
 *  GET  /api/projects/:id/requests?status=   — tasks carrying a stakeholder gate
 *  POST /api/tasks/:taskId/stakeholder-decision — approve / reject / duplicate / defer
 *
 * A "request" is an ordinary task that Praxis's feedback pipeline filed as
 * `blocked` with `metadata.stakeholder_gate` because the project has Primary
 * Decision Makers (PDMs). The decision endpoint is the ONE place the gate is
 * flipped — the dashboard, Praxis (hosted-report responses, email replies),
 * and the mobile app all call it, so the status transition, history, and
 * member interaction-log note happen identically for every caller.
 *
 * Shapes: @praxis/contract entities/stakeholders.ts (StakeholderGate,
 * StakeholderDecision, STAKEHOLDER_DECISION_STATUS).
 */
const express = require('express');
const { requireStakeholderAuthority } = require('../services/stakeholder-authority');
const { reservedKind } = require('../../db/stakeholder-policy');

const DECISIONS = ['approve', 'reject', 'duplicate', 'defer'];
// Mirrors STAKEHOLDER_DECISION_STATUS in the contract (kept inline — this
// server is plain CJS and must not depend on the ESM contract build).
const DECISION_STATUS = { approve: 'idea', reject: 'cancelled', duplicate: 'cancelled', defer: 'blocked' };
const DECISION_GATE = { approve: 'approved', reject: 'rejected', duplicate: 'duplicate', defer: 'deferred' };
const GATE_MESSAGE = {
    approved: 'Approved by a Primary Decision Maker — ready for scheduling',
    rejected: 'Declined by a Primary Decision Maker',
    duplicate: 'Closed as a duplicate by a Primary Decision Maker',
    deferred: 'Changes requested by a Primary Decision Maker — awaiting revision',
    pending: 'Awaiting Primary Decision Maker approval',
};

function cleanParty(raw) {
    if (!raw || typeof raw !== 'object') return undefined;
    const out = {};
    for (const key of ['member_id', 'name', 'email']) {
        if (typeof raw[key] === 'string' && raw[key].trim()) out[key] = raw[key].trim().slice(0, 200);
    }
    if (['operator', 'report', 'email', 'api'].includes(raw.via)) out.via = raw.via;
    return Object.keys(out).length ? out : undefined;
}

/**
 * Two routers because the surface spans two mounts: `projects` goes under
 * /api/projects, `tasks` under /api/tasks (mounting one router on both would
 * expose nonsense paths like /api/tasks/:id/requests).
 */
function createStakeholderRouters({ db }) {
    const router = express.Router();
    const tasksRouter = express.Router();

    const respondError = (res, error) => res.status([400, 403, 404, 409, 503].includes(error.status) ? error.status : 500)
        .json({ error: error.status ? error.message : 'Stakeholder operation failed' });
    router.get('/:id/stakeholder-policy', async (req, res) => {
        try {
            if (!await db.getProject(req.params.id)) return res.status(404).json({ error: 'Project not found' });
            res.json({ policy: db.getStakeholderPolicy(), project_id: req.params.id, project_policy: null });
        } catch (error) { respondError(res, error); }
    });
    tasksRouter.get('/:taskId/stakeholder-proposal', (req, res) => {
        try {
            const proposal = db.getStakeholderProposal(req.params.taskId);
            if (!proposal) return res.status(404).json({ error: 'Proposal not found' });
            res.json({ proposal });
        } catch (error) { respondError(res, error); }
    });
    tasksRouter.post('/:taskId/stakeholder-proposal', (req, res) => {
        try { res.status(201).json({ proposal: db.proposeStakeholderAction(req.params.taskId, req.body || {}) }); }
        catch (error) { respondError(res, error); }
    });
    tasksRouter.post('/:taskId/stakeholder-receipt', (req, res) => {
        try {
            requireStakeholderAuthority(req, 'runtime');
            res.json({ proposal: db.recordStakeholderReceipt(req.params.taskId, req.body || {}) });
        } catch (error) { respondError(res, error); }
    });

    // GET /api/projects/:id/stakeholders
    router.get('/:id/stakeholders', async (req, res) => {
        try {
            const members = await db.listProjectContacts(req.params.id);
            const decision_makers = members.filter((m) => m.decision_maker === true && (m.status ?? 'active') !== 'dormant');
            res.json({ decision_makers, members, policy: db.getStakeholderPolicy(), project_policy: null,
                proposals: db.listStakeholderProposals(req.params.id) });
        } catch (error) {
            console.error('Error listing stakeholders:', error);
            respondError(res, error);
        }
    });

    // GET /api/projects/:id/requests?status=pending|all|approved|…
    router.get('/:id/requests', async (req, res) => {
        const status = typeof req.query.status === 'string' && req.query.status ? req.query.status : 'pending';
        try {
            const tasks = await db.listStakeholderRequests(req.params.id, { status: 'all' });
            const proposals = new Map(db.listStakeholderProposals(req.params.id).map(proposal => [proposal.task_id, proposal]));
            // Registry survives metadata removal and preserves exact original project scope.
            for (const proposal of proposals.values()) {
                if (!tasks.some(t => t.id === proposal.task_id)) {
                    const task = await db.getTask(proposal.task_id);
                    if (task) tasks.push(task);
                }
            }
            const requests = tasks.map((t) => ({
                id: t.id,
                name: t.name,
                description: t.description ?? null,
                status: t.status,
                priority: t.priority ?? null,
                source: t.source ?? null,
                created_at: t.created_at,
                updated_at: t.updated_at ?? null,
                gate: t.metadata?.stakeholder_gate,
                // Read from the task itself, so a task listed through a proposal
                // bound here after it moved to another project carries its flag
                // too: Praxis keeps an internal-only task out of client reports.
                internal_only: t.metadata?.internal_only === true,
                // The task's recorded report audience, served beside the flag for the same reason:
                // a client report shows a row only when this says client.
                ...(t.metadata?.report_audience !== undefined ? { report_audience: t.metadata.report_audience } : {}),
                ...(typeof t.metadata?.report_summary === 'string' ? { report_summary: t.metadata.report_summary } : {}),
                // A moved task may have a proposal bound to another project. Read
                // uncached tasks to preserve the exact-project filter below.
                proposal: proposals.get(t.id) ?? db.getStakeholderProposal(t.id),
            }));
            res.json({ requests: requests.filter(r => (!r.proposal || r.proposal.project_id === req.params.id) && (status === 'all' || (r.proposal
                ? (status === 'pending' ? ['proposed', 'deferred', 'invalidated'].includes(r.proposal.state) : r.proposal.state === status)
                : r.gate?.status === status))), policy: db.getStakeholderPolicy(), project_policy: null });
        } catch (error) {
            console.error('Error listing stakeholder requests:', error);
            respondError(res, error);
        }
    });

    // POST /api/tasks/:taskId/stakeholder-decision
    tasksRouter.post('/:taskId/stakeholder-decision', async (req, res) => {
        const { decision, note, duplicate_of, decided_by } = req.body || {};
        if (!DECISIONS.includes(decision)) {
            return res.status(400).json({ error: `decision must be one of: ${DECISIONS.join(', ')}` });
        }
        if (decision === 'duplicate' && !duplicate_of) {
            return res.status(400).json({ error: 'duplicate_of is required for a duplicate decision' });
        }
        try {
            const task = await db.getTask(req.params.taskId);
            if (!task) return res.status(404).json({ error: 'Task not found' });
            if (db.getStakeholderProposal(task.id) || ['invitation', 'scope_change'].includes(reservedKind(task))) {
                const authority = requireStakeholderAuthority(req, 'operator');
                const proposal = db.decideStakeholderProposal(task.id, req.body, authority);
                const updated = await db.getTask(task.id);
                return res.json({ success: true, task: updated, gate: updated.metadata.stakeholder_gate, proposal });
            }
            const gate = task.metadata && typeof task.metadata === 'object' ? task.metadata.stakeholder_gate : null;
            if (!gate || typeof gate !== 'object') {
                return res.status(409).json({ error: 'Task has no stakeholder gate' });
            }
            if (duplicate_of) {
                if (duplicate_of === task.id) return res.status(400).json({ error: 'A request cannot duplicate itself' });
                if (!(await db.getTask(duplicate_of))) return res.status(400).json({ error: `duplicate_of task not found: ${duplicate_of}` });
            }
            const nowIso = new Date().toISOString();
            const by = cleanParty(decided_by);
            const nextStatus = DECISION_GATE[decision];
            // The decision maker's note is kept whole and every decision stays
            // in the history (they were cut to 4,000 characters and the last 40
            // until 2026-11-01).
            const history = Array.isArray(gate.history) ? [...gate.history] : [];
            history.push({ at: nowIso, status: nextStatus, ...(by ? { by } : {}), ...(note ? { note: String(note) } : {}) });
            const nextGate = {
                ...gate,
                status: nextStatus,
                decided_at: nowIso,
                ...(by ? { decided_by: by } : {}),
                ...(note ? { note: String(note) } : {}),
                ...(decision === 'duplicate' ? { duplicate_of } : {}),
                history,
            };
            if (decision !== 'duplicate') delete nextGate.duplicate_of;
            const updates = {
                status: DECISION_STATUS[decision],
                metadata: { ...task.metadata, stakeholder_gate: nextGate, status_message: GATE_MESSAGE[nextStatus] },
                updated_at: nowIso,
                last_activity_at: nowIso,
            };
            const updated = await db.updateTask(task.id, updates);
            if (!updated) return res.status(500).json({ error: 'Failed to apply decision' });

            // Leave a trace on the deciding member's interaction log (best-effort).
            if (by?.member_id && typeof db.appendContactLog === 'function') {
                const verb = { approved: 'approved', rejected: 'declined', duplicate: 'marked as duplicate', deferred: 'asked for changes on' }[nextStatus];
                db.appendContactLog(by.member_id, {
                    note: `${verb} request "${String(task.name)}"${note ? `: ${String(note)}` : ''}`,
                    source: 'stakeholder-decision',
                    touchContact: by.via === 'report' || by.via === 'email',
                }).catch(error => console.warn(`[Stakeholders] member log note for ${by.member_id} not saved: ${error.message}`));
            }
            res.json({ success: true, task: updated, gate: nextGate });
        } catch (error) {
            respondError(res, error);
        }
    });

    return { projects: router, tasks: tasksRouter };
}

module.exports = createStakeholderRouters;
