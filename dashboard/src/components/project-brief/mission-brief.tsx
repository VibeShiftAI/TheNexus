/**
 * MissionBrief — the hero block of the project screen. Reads like a starship
 * mission briefing: designation + classification on the left with the mission
 * directive (end state), acceptance criteria, and outstanding needs; a live
 * readout column of pulse stats on the right.
 */
"use client";

import type { Project, ProjectBrief, PulseCrew } from "@/lib/nexus";
import { knowledgeSatisfied, questionAudienceLabel } from "@/lib/project-endpoint";
import { currentWorkNeeds } from "@praxis/contract";
import { checkpointView } from "@/lib/project-checkpoints";
import { useIntakeCheckpoint } from "@/lib/intake-checkpoint";
import { CornerBrackets } from "@/components/bridge/hud";
import { ActivityLed, activityBand, BAND_STYLES, timeAgo } from "@/components/pulse-visuals";
import { Crosshair, ListChecks, CircleAlert, Tag, Flag } from "lucide-react";
import { resolveUsageSource, USAGE_SOURCE_TAG } from "@/lib/usage-source";
import type { SectionCollapse } from "@/hooks/use-section-collapse";
import { SectionCollapseBody, SectionCollapseToggle } from "@/components/section-collapse";

function Readout({ label, value, tone, sub }: { label: string; value: React.ReactNode; tone?: string; sub?: string }) {
    return (
        <div className="rounded-md border border-slate-800 bg-slate-950/60 px-3 py-2">
            <div className="text-[9px] uppercase tracking-widest text-slate-600">{label}</div>
            <div className={`text-base font-bold tabular-nums leading-tight ${tone ?? "text-slate-200"}`}>{value}</div>
            {sub && <div className="truncate text-[10px] text-slate-500">{sub}</div>}
        </div>
    );
}

/**
 * Sub-label for the 7d token readout: the coverage behind the sum, plus the
 * 24h figure when there is one. Zero counted runs reads "no usage reported"
 * rather than a 0 that would claim the work was free.
 */
function tokenCoverageSub(crew: PulseCrew): string {
    const { tokensCounted7d, dispatches7d, tokens24h, tokensEstimated } = crew;
    if (dispatches7d === 0) return "no runs in 7d";
    if (tokensCounted7d === 0) return `no usage reported (0 of ${dispatches7d} runs)`;
    const coverage = `${tokensCounted7d} of ${dispatches7d} runs reported`;
    // An older payload has no 24h marker; fall back to the 7d estimate flag.
    const source24h = resolveUsageSource(tokens24h, crew.tokens24hSource, tokensEstimated);
    return tokens24h != null && tokens24h > 0
        ? `${source24h === "estimated" ? "~" : ""}${fmtTokensShort(tokens24h)}${
            source24h === "measured" ? "" : ` ${USAGE_SOURCE_TAG[source24h]}`
        } in 24h · ${coverage}`
        : coverage;
}

export function fmtTokensShort(n: number): string {
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
    if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
    return String(n);
}

export function MissionBrief({ project, brief, collapse }: { project: Project; brief: ProjectBrief | null; collapse?: SectionCollapse }) {
    const band = activityBand(brief?.lastActivityAt);
    const bandStyle = BAND_STYLES[band];
    const directive = project.end_state?.trim() || project.description?.trim() || "No mission directive on file.";
    const checkpoints = checkpointView(project);
    // Intake is the first checkpoint of a project that came through intake.
    const intake = useIntakeCheckpoint(project);
    const intakeCheckpoint = intake.state === "ready" && intake.checkpoint.status === "current" ? intake.checkpoint : null;
    const criteria = (checkpoints.current?.criteria ?? project.end_state_criteria ?? []).filter(c => c.enabled !== false);
    const openNeeds = currentWorkNeeds(project.checkpoints, project.needs ?? []).filter(n => n.knowledge
        ? n.status !== "dropped" && !knowledgeSatisfied(n, project.end_state_updated_at)
        : n.status === "open");
    const crew = brief?.crew;
    // Zero counted runs is unavailable even on a payload whose sum still reads 0.
    const source7d = crew
        ? resolveUsageSource(crew.tokensCounted7d > 0 ? crew.tokens7d : null, crew.tokens7dSource, crew.tokensEstimated)
        : "unavailable";
    // Checkpoint sequence under the directive: the current checkpoint is what
    // the crew works toward now; the directive itself stays the long-term goal.

    return (
        <section className="hud-scanlines relative overflow-hidden rounded-xl border border-slate-800 bg-gradient-to-br from-slate-900/70 via-slate-950/80 to-slate-950/90">
            <CornerBrackets accent="cyan" />
            <span className="pointer-events-none absolute inset-x-6 top-0 h-px bg-gradient-to-r from-transparent via-cyan-400/50 to-transparent" />
            {/* faint radial glow behind the designation */}
            <span className="pointer-events-none absolute -top-24 left-1/4 h-56 w-[36rem] rounded-full bg-cyan-500/5 blur-3xl" />

            <div className="relative grid gap-6 p-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
                {/* Directive column */}
                <div className="min-w-0">
                    <div className="mb-1 flex items-center gap-2.5">
                        <ActivityLed band={band} />
                        <h1 className="truncate text-2xl font-bold tracking-tight text-white">{project.name}</h1>
                        {collapse && <SectionCollapseToggle collapse={collapse} />}
                    </div>
                    <div className={`${collapse?.collapsed ? "" : "mb-4 "}flex flex-wrap items-center gap-2 pl-[18px] text-[10px] uppercase tracking-widest`}>
                        <span className="text-slate-500">{project.type}</span>
                        <span className={`font-semibold ${bandStyle.text}`}>{bandStyle.label}</span>
                        {project.status && project.status !== "active" && (
                            <span className="rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-amber-300">{project.status}</span>
                        )}
                        {typeof project.priority === "number" && project.priority !== 0 && (
                            <span className={project.priority > 0 ? "text-cyan-300" : "text-slate-600"}>
                                priority {project.priority > 0 ? `+${project.priority}` : project.priority}
                            </span>
                        )}
                    </div>

                    <SectionCollapseBody collapse={collapse}>
                    <div className="mb-1.5 flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-widest text-cyan-400/90">
                        <Crosshair size={11} />
                        Mission directive
                    </div>
                    <p className="whitespace-pre-line text-sm leading-relaxed text-slate-300">{directive}</p>

                    {intakeCheckpoint && (
                        <div data-intake-checkpoint="current" className="mt-3 rounded-md border border-cyan-800/60 bg-cyan-950/30 px-3 py-2">
                            <div className="flex flex-wrap items-center gap-2 text-[10px] font-bold uppercase tracking-widest text-cyan-300">
                                <Flag size={11} />
                                Working toward now
                                <span className="font-mono text-cyan-500/80">first checkpoint · {intakeCheckpoint.stages_settled} of {intakeCheckpoint.stages.length} stages settled</span>
                            </div>
                            <div className="mt-1 break-words text-sm font-semibold text-white">{intakeCheckpoint.title}</div>
                            {intakeCheckpoint.goal && (
                                <p className="mt-0.5 whitespace-pre-line break-words text-xs leading-relaxed text-slate-300">{intakeCheckpoint.goal}</p>
                            )}
                        </div>
                    )}
                    {intake.state === "unavailable" && (
                        <p data-intake-checkpoint="unavailable" className="mt-3 text-xs text-amber-300">
                            Intake checkpoint not read: {intake.reason}.
                        </p>
                    )}
                    {checkpoints.phase === "current" && checkpoints.current && (
                        <div className="mt-3 rounded-md border border-cyan-800/60 bg-cyan-950/30 px-3 py-2">
                            <div className="flex flex-wrap items-center gap-2 text-[10px] font-bold uppercase tracking-widest text-cyan-300">
                                <Flag size={11} />
                                {intakeCheckpoint ? "Next, once Intake is complete" : "Working toward now"}
                                <span className="font-mono text-cyan-500/80">checkpoint {checkpoints.position} of {checkpoints.total}</span>
                            </div>
                            <div className="mt-1 break-words text-sm font-semibold text-white">{checkpoints.current.title}</div>
                            {checkpoints.current.goal && (
                                <p className="mt-0.5 whitespace-pre-line break-words text-xs leading-relaxed text-slate-300">{checkpoints.current.goal}</p>
                            )}
                        </div>
                    )}
                    {checkpoints.phase === "complete" && (
                        <div className="mt-3 rounded-md border border-emerald-800/60 bg-emerald-950/20 px-3 py-2 text-xs text-emerald-200">
                            <Flag size={11} className="mr-1 inline" />
                            All {checkpoints.total} checkpoints verified · final goal {checkpoints.finalGoal.achieved ? "verified" : "awaiting verification"}
                        </div>
                    )}

                    {criteria.length > 0 && (
                        <div className="mt-4">
                            <div className="mb-1.5 flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-widest text-emerald-400/90">
                                <ListChecks size={11} />
                                {checkpoints.current ? "Current checkpoint acceptance criteria" : "Final-goal acceptance criteria"}
                            </div>
                            <ul className="space-y-1">
                                {criteria.map(c => (
                                    <li key={c.id} className="flex items-start gap-2 text-xs text-slate-400">
                                        <span className="mt-1 h-1 w-1 shrink-0 rounded-full bg-emerald-500/70" />
                                        <span className="min-w-0">
                                            {c.description}
                                            <span className="ml-1.5 font-mono text-[10px] text-slate-600">[{c.kind}]</span>
                                        </span>
                                    </li>
                                ))}
                            </ul>
                        </div>
                    )}

                    {openNeeds.length > 0 && (
                        <div className="mt-4">
                            <div className="mb-1.5 flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-widest text-amber-400/90">
                                <CircleAlert size={11} />
                                Outstanding needs
                            </div>
                            <ul className="space-y-1">
                                {openNeeds.map(n => (
                                    <li key={n.id} className="flex items-start gap-2 text-xs text-amber-200/80">
                                        <span className="mt-1 h-1 w-1 shrink-0 rounded-full bg-amber-400/80" />
                                        <span className="min-w-0">
                                            {n.knowledge?.question || n.description}
                                            {n.knowledge && <a className="ml-2 text-cyan-300 underline" href={`#need-${encodeURIComponent(n.id)}`}>{questionAudienceLabel(n.knowledge.client_facing)}</a>}
                                            {n.knowledge?.blocking && <span className="ml-1 text-amber-300"> · blocking knowledge</span>}
                                            <span className="ml-1.5 font-mono text-[10px] text-amber-500/60">[{n.kind}]</span>
                                        </span>
                                    </li>
                                ))}
                            </ul>
                        </div>
                    )}

                    {Array.isArray(project.tags) && project.tags.length > 0 && (
                        <div className="mt-4 flex flex-wrap gap-1.5">
                            {project.tags.map(tag => (
                                <span key={tag} className="flex items-center gap-1 rounded border border-slate-800 bg-slate-900/80 px-1.5 py-0.5 text-[10px] text-slate-500">
                                    <Tag size={9} />
                                    {tag}
                                </span>
                            ))}
                        </div>
                    )}
                    </SectionCollapseBody>
                </div>

                {/* Readout column */}
                <SectionCollapseBody collapse={collapse} part="readout" className="min-w-0">
                    <div className="mb-2 text-[10px] font-bold uppercase tracking-widest text-slate-500">
                        Status readout
                    </div>
                    <div className="grid grid-cols-2 gap-2 xl:grid-cols-3">
                        <Readout
                            label="Last contact"
                            value={brief?.lastActivityAt ? `Δ ${timeAgo(brief.lastActivityAt)}` : "—"}
                            tone={bandStyle.text}
                        />
                        <Readout
                            label="Ops active"
                            value={brief ? brief.tasks.active + (crew?.running ?? 0) : "—"}
                            tone={brief && (brief.tasks.active + (crew?.running ?? 0)) > 0 ? "text-cyan-300" : undefined}
                            sub={brief?.tasks.activeNames[0]}
                        />
                        <Readout
                            label="Needs input"
                            value={brief ? brief.tasks.attention : "—"}
                            tone={brief && brief.tasks.attention > 0 ? "text-amber-300" : undefined}
                        />
                        <Readout
                            label="Done · 7d"
                            value={brief ? brief.tasks.done7d : "—"}
                            tone={brief && brief.tasks.done7d > 0 ? "text-emerald-300" : undefined}
                        />
                        <Readout
                            label="Queued"
                            value={brief ? brief.tasks.queued : "—"}
                        />
                        {/* The 7d token sum covers only the runs that reported
                            usage, and char/4 estimates land in the same column
                            as measured counts — so the figure carries both its
                            coverage and its provenance instead of reading as a
                            complete measurement. */}
                        <Readout
                            label={source7d === "estimated" ? "Tokens · 7d (est)"
                                : source7d === "unknown" ? "Tokens · 7d (source unknown)"
                                    : "Tokens · 7d"}
                            value={
                                !crew ? "—"
                                    : source7d === "unavailable" || crew.tokens7d == null ? "unavailable"
                                        : `${source7d === "estimated" ? "~" : ""}${fmtTokensShort(crew.tokens7d)}`
                            }
                            sub={crew ? tokenCoverageSub(crew) : undefined}
                            tone={crew && source7d === "unavailable" ? "text-slate-500" : "text-purple-300"}
                        />
                    </div>

                    {crew?.last && (
                        <div className="mt-2 rounded-md border border-slate-800 bg-slate-950/60 px-3 py-2">
                            <div className="text-[9px] uppercase tracking-widest text-slate-600">Last crew run</div>
                            <div className="mt-0.5 flex items-center gap-2 text-xs">
                                <span className={
                                    crew.last.outcome === "success" ? "text-emerald-400"
                                        : crew.last.outcome === "failure" || crew.last.outcome === "timeout" ? "text-red-400"
                                            : crew.last.outcome === "running" ? "text-cyan-300"
                                                : "text-slate-400"
                                }>
                                    {crew.last.outcome}
                                </span>
                                <span className="truncate font-mono text-slate-400">
                                    {crew.last.executor}
                                    {crew.last.model ? ` · ${crew.last.model}` : ""}
                                </span>
                                <span className="ml-auto shrink-0 text-slate-600">Δ {timeAgo(crew.last.at)}</span>
                            </div>
                            {crew.last.taskName && (
                                <div className="mt-0.5 truncate text-[11px] text-slate-500">{crew.last.taskName}</div>
                            )}
                        </div>
                    )}
                </SectionCollapseBody>
            </div>
        </section>
    );
}
