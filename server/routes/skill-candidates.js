const express = require('express');
const { createDocumentDecisionAuthority } = require('../services/document-decision-authority');
const { praxisProxyJson, operatorProvenanceHeaders } = require('../services/praxis-client');

const OPERATORS = new Set(['access_user', 'access_device', 'operator_credential']);

function createSkillCandidatesRouter({ authorize = createDocumentDecisionAuthority(), sign = operatorProvenanceHeaders } = {}) {
    const router = express.Router();

    router.get('/', (_req, res) => {
        res.set('Cache-Control', 'no-store');
        return praxisProxyJson(res, '/skill-candidates');
    });

    router.get('/:id/review', (req, res) => {
        res.set('Cache-Control', 'no-store');
        return praxisProxyJson(res, `/skill-candidates/${encodeURIComponent(req.params.id)}/review`, { headers: { 'X-Skill-Review': 'workflow' } });
    });

    router.post('/:id/decide', async (req, res) => {
        const { id } = req.params;
        const decision = req.body?.decision;
        if (req.get('sec-fetch-site') === 'cross-site') {
            return res.status(403).json({ error: 'Decide from your Nexus session.' });
        }
        // Old envelopes can only reach the diagnostic endpoint. Even during
        // a rolling upgrade, no old daemon can interpret these as a write.
        const legacy = ['approve', 'archive', 'reject', 'apply-amendment'].includes(decision);
        if (legacy && decision !== 'apply-amendment') {
            return praxisProxyJson(res, '/skill-candidates/retired', { method: 'POST', body: { id, decision } });
        }
        const { revision, feedback = '' } = req.body ?? {};
        if (!legacy && (!['implement', 'revise', 'defer', 'reject-reviewed', 'resume', 'retry', 'rollback'].includes(decision)
            || !/^[a-z0-9][a-z0-9_-]*$/.test(id) || (req.body?.id !== undefined && id !== req.body.id)
            || typeof revision !== 'string' || !/^[a-f0-9]{64}$/.test(revision)
            || typeof feedback !== 'string' || (decision === 'revise' ? !feedback.trim() : !!feedback))) {
            return res.status(400).json({ error: 'Open the current revision and provide feedback for a change request.' });
        }
        const auth = await authorize(req);
        if (!auth?.ok || !OPERATORS.has(auth.actor?.authority)) {
            return res.status(auth?.ok ? 403 : auth?.status || 403).json({ error: 'Robert’s operator session is required to decide a skill proposal.' });
        }
        if (!legacy) {
            const body = { id, revision, decision, feedback };
            const headers = sign(JSON.stringify({ purpose: 'skill-proposal', ...body }), { surface: 'nexus-skill-review' });
            if (!headers['X-Praxis-Operator-Provenance']) {
                return res.status(503).json({ error: 'Operator signing is unavailable. Check the Nexus relay.' });
            }
            return praxisProxyJson(res, '/skill-candidates/decide', { method: 'POST', headers, body });
        }
        const reviewId = req.body?.reviewId;
        if (typeof reviewId !== 'string' || !reviewId.trim()) {
            return res.status(400).json({ error: 'Open the current amendment diff before applying it.' });
        }
        const message = JSON.stringify({ purpose: 'skill-amendment-apply', id, reviewId });
        const headers = sign(message, { surface: 'nexus-skill-amendment' });
        if (!Object.keys(headers).length) {
            return res.status(503).json({ error: 'The Nexus-to-Praxis operator relay is unavailable.' });
        }
        return praxisProxyJson(res, '/skill-candidates/retired', { method: 'POST', headers, body: { id, decision, reviewId } });
    });

    return router;
}

module.exports = createSkillCandidatesRouter;
