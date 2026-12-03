"use client";

import { getUsageMonitorState } from "@/lib/nexus/usage";
import { createSharedPoll } from "./shared-poll";

// Praxis refreshes the Claude and Antigravity account meters every 30 s and
// throttles its own scan to the same period (Praxis src/usage/usage-alerts.ts,
// USAGE_SCAN_INTERVAL_MS); a minute here matches the token-usage poll beside it.
const POLL_MS = 60_000;

// The time the reading arrived travels with it: every figure derived from the
// clock (share of the week elapsed, time left) is worked out for that moment.
const usageMeters = createSharedPoll(async () => ({ state: await getUsageMonitorState(), receivedAt: Date.now() }));

/** Praxis usage state through the /api/usage-monitor proxy, shared by every mounted consumer. */
export function useUsageMeters() {
    const { value, failures } = usageMeters.useSnapshot(POLL_MS);
    return { reading: value, failed: failures > 0 };
}
