"use client";

/**
 * ModelCatalogNote: the one line every model picker shows when a CLI's model
 * list is stale or missing, saying what is wrong and what to do about it.
 * Fresh lists (and executors without a registry list) render nothing.
 *
 * Feed it modelCatalogStatus(useAvailableModels(), executor), or the
 * `catalog` field of useExecutorModelOptions().optionsFor(executor). A picker
 * offering several CLIs' models at once uses ModelCatalogNotes.
 *
 * The next steps name what Praxis really does:
 * - Praxis rebuilds the registry when it starts (missing or a day old) and at
 *   its daily "Executor CLI and model check" (src/models/registry.ts
 *   ensureModelRegistry, src/maintenance/executor-discovery.ts).
 * - POST /api/models/available/refresh on the Praxis HTTP server reads every
 *   CLI's list now; it only answers loopback callers (src/routes/ops.ts).
 */

import { Fragment } from "react";
import { formatWhen } from "@/lib/local-model";
import type { ModelCatalogStatus } from "@/hooks/use-available-models";

// Praxis's HTTP server port (Praxis src/index.ts startWebhookServer(54322)).
const REFRESH_COMMAND = "curl -X POST http://127.0.0.1:54322/api/models/available/refresh";

// The command wraps at its spaces and after each path slash ("http://" stays
// whole), so a phone-width note never splits a word such as "curl" or "http";
// <wbr> adds no characters, so a copy of the command is unchanged.
const REFRESH_COMMAND_PARTS = REFRESH_COMMAND.replace(/\/(?!\/)/g, "/\n").split("\n");

// The daily check's schedule, "15 5 * * *" in America/New_York (Praxis
// src/maintenance/executor-discovery.ts startExecutorDiscoveryCron).
const DAILY_CHECK = "its daily Executor CLI and model check (5:15 AM ET)";

// The Nexus API's default port (server/server.js listens on PORT or 4000).
const LOAD_FAILED_STEP =
  "The dashboard asks again when a model picker next appears or this window comes back into view (reload the page to ask now); if it keeps failing, check that the Nexus API on port 4000 is running.";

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

type NonFreshStatus = Exclude<ModelCatalogStatus, { kind: "fresh" }>;
type MissingStatus = Extract<ModelCatalogStatus, { kind: "missing" }>;

/** The note line: the problem, then the next step its cause calls for. */
function NoteLine({ status, executor, problem, className }: {
  status: NonFreshStatus;
  executor: string;
  problem: string;
  className?: string;
}) {
  const loadFailed = status.kind === "missing" && status.cause === "load-failed";
  const building = status.kind === "missing" && status.cause === "no-registry";
  return (
    <span
      role="note"
      data-model-catalog={status.kind}
      data-executor={executor}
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
          <code className="select-all break-words rounded bg-slate-900/80 px-1 py-px font-mono text-amber-100">
            {REFRESH_COMMAND_PARTS.map((part, i) => (
              <Fragment key={i}>
                {i > 0 && <wbr />}
                {part}
              </Fragment>
            ))}
          </code>
          {" on the Mac running Praxis."}
        </>
      )}
    </span>
  );
}

export function ModelCatalogNote({ status, className }: ModelCatalogNoteProps) {
  if (!status || status.kind === "fresh") return null;
  const problem =
    status.kind === "stale"
      ? `${status.cli} model list is stale: ${status.reason}; ${lastRead(status.fetchedAt)}.`
      : `${status.cli} model list is missing: ${status.reason}.`;
  return <NoteLine status={status} executor={status.executor} problem={problem} className={className} />;
}

export interface ModelCatalogNotesProps {
  /** One status per CLI the picker offers, in the picker's order; null, undefined or `fresh` add nothing. */
  statuses: ReadonlyArray<ModelCatalogStatus | null | undefined>;
  /** Placement classes for each note. */
  className?: string;
}

/** No registry to serve, or no answer from the API: the same problem for every CLI. */
function registryWide(status: NonFreshStatus): status is MissingStatus {
  return status.kind === "missing" && (status.cause === "no-registry" || status.cause === "load-failed");
}

/** "Codex", "Claude Code and Codex", "Claude Code, Codex and Antigravity". */
function joinNames(names: string[]): string {
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/**
 * The notes for a picker that offers several CLIs' models at once (Call-site
 * roles, the model ladder, council seats): one ModelCatalogNote per CLI whose
 * list is stale or missing. When the registry itself is missing, or the
 * dashboard could not load it, every CLI has the same reason and the same next
 * step, so the picker says it once and names each CLI.
 */
export function ModelCatalogNotes({ statuses, className }: ModelCatalogNotesProps) {
  const shown = statuses.filter((s): s is NonFreshStatus => s != null && s.kind !== "fresh");
  const wide = shown.length > 1 && shown.every(registryWide) ? shown : null;
  if (wide && wide.every((s) => s.cause === wide[0].cause && s.reason === wide[0].reason)) {
    return (
      <NoteLine
        status={wide[0]}
        executor={wide.map((s) => s.executor).join(" ")}
        problem={`${joinNames(wide.map((s) => s.cli))} model lists are missing: ${wide[0].reason}.`}
        className={className}
      />
    );
  }
  return (
    <>
      {shown.map((status) => (
        <ModelCatalogNote key={status.executor} status={status} className={className} />
      ))}
    </>
  );
}
