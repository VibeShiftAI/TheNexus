/**
 * The recorded status-report audience on a task (`metadata.report_audience`) or a checkpoint
 * definition (`report_audience`), checked against the contract's schema (nexus-shared
 * src/reports/audience.ts). A client status report shows a row only when this says client; nothing
 * reads the row's words to decide (Nexus task 920f54e5, 2026-11-29).
 *
 * A starting value carried over from the retired wording rules (`set_by: "inherited"`) is written
 * only by the one-time carry-over (db/report-audience-inherited.js). A write may keep one exactly
 * as it is stored; it can never write a new one, so every later marker names who set it.
 */
const { isDeepStrictEqual } = require('util');
const { ReportAudienceMarkerSchema, INHERITED_REPORT_AUDIENCE } = require('@praxis/contract');

/** Why a marker cannot be stored, or null when it can. `previous` is the stored marker, if any. */
function reportAudienceError(marker, previous) {
    if (marker === undefined) return null;
    const parsed = ReportAudienceMarkerSchema.safeParse(marker);
    if (!parsed.success) {
        return 'Invalid report_audience: ' + parsed.error.issues
            .map(issue => `${issue.path.join('.') || 'marker'}: ${issue.message}`).join('; ');
    }
    if (isDeepStrictEqual(marker, previous)) return null;
    if (parsed.data.set_by === INHERITED_REPORT_AUDIENCE) {
        return 'report_audience: an "inherited" starting value is written only by the one-time carry-over. Record who set this marker.';
    }
    if (parsed.data.inherited_rule !== undefined) {
        return 'report_audience: inherited_rule belongs to a carried-over starting value only.';
    }
    return null;
}

/** The marker to store from a write: `set_at` is stamped now when the writer left it out. */
function stampReportAudience(marker, previous, now = new Date().toISOString()) {
    if (isDeepStrictEqual(marker, previous) || marker.set_at) return marker;
    return { ...marker, set_at: now };
}

function requireValidReportSummary(res, summary) {
    if (summary == null || typeof summary === 'string') return true;
    res.status(400).json({ error: 'report_summary must be a string or null', code: 'invalid_report_summary' });
    return false;
}

/**
 * Route guard for task metadata on create: responds 400 and returns false when the marker is
 * invalid; otherwise stamps `set_at` on a marker that has none and returns true.
 */
function requireValidReportAudience(res, metadata) {
    if (!metadata || typeof metadata !== 'object') return true;
    if (!requireValidReportSummary(res, metadata.report_summary)) return false;
    if (metadata.report_summary === null) delete metadata.report_summary;
    if (metadata.report_audience === undefined) return true;
    const error = reportAudienceError(metadata.report_audience, undefined);
    if (error) {
        res.status(400).json({ error, code: 'invalid_report_audience' });
        return false;
    }
    metadata.report_audience = stampReportAudience(metadata.report_audience, undefined);
    return true;
}

module.exports = { reportAudienceError, stampReportAudience, requireValidReportAudience, requireValidReportSummary };
