/**
 * /api/token-usage: daily token throughput across every engine on the box.
 *
 * Daily totals include provider-reported CLI throughput and local and cloud
 * API usage. Antigravity dispatch estimates have a separate labelled field.
 *
 * Bridge widgets share a poll within each page. This route must stay cheap
 * under concurrency: all requests share one refresh, a stale body answers
 * immediately while that refresh runs, and the scan never holds a whole
 * session log in memory. Incident 2026-11-20: overlapping full scans took
 * the dashboard's root route down.
 */
import { sharedTokenUsageService } from "./token-usage-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return Response.json(await sharedTokenUsageService().getUsage());
  } catch {
    // refresh() already logged the cause; the next request retries.
    return Response.json({ error: "token usage refresh failed" }, { status: 500 });
  }
}
