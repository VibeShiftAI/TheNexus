"use client";

/**
 * ModelCatalogNote: the one line every model picker shows when a CLI's model
 * list is stale or missing, saying what is wrong and what to do about it.
 * Fresh lists (and executors without a registry list) render nothing.
 *
 * Feed it modelCatalogStatus(useAvailableModels(), executor), or the
 * `catalog` field of useExecutorModelOptions().optionsFor(executor).
 *
 * The next steps name what Praxis really does:
 * - Praxis rebuilds the registry when it starts (missing or a day old) and at
 *   its daily "Executor CLI and model check" (src/models/registry.ts
 *   ensureModelRegistry, src/maintenance/executor-discovery.ts).
 * - POST /api/models/available/refresh on the Praxis HTTP server reads every
 *   CLI's list now; it only answers loopback callers (src/routes/ops.ts).
 */

import { formatWhen } from "@/lib/local-model";
import type { ModelCatalogStatus } from "@/hooks/use-available-models";

// Praxis's HTTP server port (Praxis src/index.ts startWebhookServer(54322)).
const REFRESH_COMMAND = "curl -X POST http://127.0.0.1:54322/api/models/available/refresh";

// The daily check's schedule, "15 5 * * *" in America/New_York (Praxis
// src/maintenance/executor-discovery.ts startExecutorDiscoveryCron).
const DAILY_CHECK = "its daily Executor CLI and model check (5:15 AM ET)";

// The Nexus API's default port (server/server.js listens on PORT or 4000).
const LOAD_FAILED_STEP =
  "The dashboard asks again when a model picker next appears (reload the page to ask now); if it keeps failing, check that the Nexus API on port 4000 is running.";

export interface ModelCatalogNoteProps {
  /** One CLI's list state; null, undefined or `fresh` renders nothing. */
  status: ModelCatalogStatus | null | undefined;
  /** Placement classes from the caller (spacing, flex basis); the note brings its own type style. */
  className?: string;
}

function lastRead(fetchedAt: string | null): string {
  if (!fetchedAt) return "no successful read on record";
  return `last read ${formatWhen(fetchedAt) || fetchedAt}`;
}

export function ModelCatalogNote({ status, className }: ModelCatalogNoteProps) {
  if (!status || status.kind === "fresh") return null;
  const problem =
    status.kind === "stale"
      ? `${status.cli} model list is stale: ${status.reason}; ${lastRead(status.fetchedAt)}.`
      : `${status.cli} model list is missing: ${status.reason}.`;
  const loadFailed = status.kind === "missing" && status.cause === "load-failed";
  const building = status.kind === "missing" && status.cause === "no-registry";
  return (
    <span
      role="note"
      data-model-catalog={status.kind}
      data-executor={status.executor}
      className={`block text-xs leading-relaxed text-amber-200/90 ${className ?? ""}`}
    >
      {problem}{" "}
      {loadFailed ? (
        LOAD_FAILED_STEP
      ) : (
        <>
          {building
            ? `Praxis builds the model registry when it starts and at ${DAILY_CHECK}; to build it now, run `
            : `Praxis reads each CLI's list again at ${DAILY_CHECK}; to read it now, run `}
          <code className="select-all break-all rounded bg-slate-900/80 px-1 py-px font-mono text-amber-100">{REFRESH_COMMAND}</code>
          {" on the Mac running Praxis."}
        </>
      )}
    </span>
  );
}
