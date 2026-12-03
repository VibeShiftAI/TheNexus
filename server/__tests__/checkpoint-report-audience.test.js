const { normalizeCheckpointPlan } = require('../../db/project-checkpoints');

// Whether a client status report may name a checkpoint is recorded on its definition. Like the
// title it is a label: recording or changing it never reopens the checkpoint or moves its evidence.
const options = { normalizeCriteria: raw => raw || [], source: 'operator', needs: [] };
test('a work item excerpt cannot authorize the raw title of a checkpoint', () => {
    const report_audience = { audience: 'client', set_by: 'robert', client_excerpt: { id: 'garden-copy', kind: 'next', title: 'Public calendar' } };
    expect(() => normalizeCheckpointPlan([{ id: 'cp1', title: 'Staff calendar', report_audience }], null, '2026-11-30T00:00:00.000Z', options))
        .toThrow('client_excerpt is only supported on tasks');
});
const inherited = { audience: 'internal', set_by: 'inherited', set_at: '2026-11-29T14:46:12.000Z', inherited_rule: 'shown as "Client review" instead of its recorded title' };

function stored() {
    const first = normalizeCheckpointPlan([{ id: 'cp1', title: 'Calendar live', goal: 'Clay books a class from the calendar' }], null, '2026-11-01T00:00:00.000Z', options).plan;
    const revision = first.items[0].definition_revision;
    const assessment = { evaluated_at: '2026-11-10T00:00:00.000Z', results: [], knowledge: { required: 0, satisfied: 0, unresolved: 0 }, checkpoint_id: 'cp1', definition_revision: revision };
    const completion = { at: '2026-11-10T00:00:00.000Z', definition_revision: revision, source: 'operator', assessment };
    return { ...first, items: [{ ...first.items[0], status: 'completed', completion, report_audience: inherited }] };
}

test('a recorded marker is kept when omitted, restated unchanged without a new revision, and changed or cleared as a label', () => {
    const plan = stored();
    const omitted = normalizeCheckpointPlan([{ id: 'cp1', title: 'Calendar live', goal: 'Clay books a class from the calendar' }], plan, '2026-11-30T00:00:00.000Z', options);
    expect(omitted.changed).toBe(false);
    const restated = normalizeCheckpointPlan([{ ...plan.items[0] }], plan, '2026-11-30T00:00:00.000Z', options);
    expect(restated.changed).toBe(false);

    const confirmed = normalizeCheckpointPlan([{ id: 'cp1', report_audience: { audience: 'client', set_by: 'robert' } }], plan, '2026-11-30T09:00:00.000Z', options);
    expect(confirmed.changed).toBe(true);
    const checkpoint = confirmed.plan.items[0];
    expect(checkpoint.report_audience).toEqual({ audience: 'client', set_by: 'robert', set_at: '2026-11-30T09:00:00.000Z' });
    // Still completed, on the same definition, with no reopening in its history.
    expect(checkpoint).toMatchObject({ status: 'completed', definition_revision: plan.items[0].definition_revision, completion: plan.items[0].completion });
    expect(checkpoint.history).toEqual([]);

    const cleared = normalizeCheckpointPlan([{ id: 'cp1', report_audience: null }], confirmed.plan, '2026-11-30T10:00:00.000Z', options);
    expect(cleared.changed).toBe(true);
    expect(cleared.plan.items[0]).not.toHaveProperty('report_audience');
    expect(cleared.plan.items[0].status).toBe('completed');
});

test('a new checkpoint records its writer\'s marker; a new inherited value or a malformed marker is refused', () => {
    const plan = stored();
    const added = normalizeCheckpointPlan([{ ...plan.items[0] }, { title: 'Refund policy', goal: 'Refunds under $50 approved', report_audience: { audience: 'client', set_by: 'robert', internal_lines: ['target'] } }],
        plan, '2026-11-30T11:00:00.000Z', options);
    expect(added.plan.items[1].report_audience).toEqual({ audience: 'client', set_by: 'robert', internal_lines: ['target'], set_at: '2026-11-30T11:00:00.000Z' });
    for (const report_audience of [{ ...inherited, audience: 'client' }, { audience: 'client' }, { audience: 'client', set_by: 'robert', internal_lines: ['summary', 'title'] }]) {
        let error;
        try { normalizeCheckpointPlan([{ id: 'cp1', report_audience }], plan, '2026-11-30T12:00:00.000Z', options); } catch (e) { error = e; }
        expect(error).toBeDefined();
        expect(error.status).toBe(400);
        expect(error.message).toMatch(/^checkpoint cp1: /);
    }
});
