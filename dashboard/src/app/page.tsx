"use client"

import { useEffect, useState, useCallback } from "react";
import { getProjects, getPins, getProjectsPulse, type Project, type ProjectPulse } from "@/lib/nexus";
import { ProjectCard } from "@/components/project-card";
import { NewProjectModal } from "@/components/new-project-modal";
import { SettingsModal } from "@/components/settings-modal";
import { NavSidebar } from "@/components/nav-sidebar";
import { ScheduleTimeline } from "@/components/schedule-timeline";
import { NotesButton } from "@/components/notes-console";
import { HitlInbox } from "@/components/hitl-inbox";
import { useLiveRefetch } from "@/components/live-board-state";
import { ActivityFeed } from "@/components/activity-feed";
import { PraxisCore } from "@/components/bridge/praxis-core";
import { DispatchStation } from "@/components/bridge/dispatch-station";
import { DispatchFlightDeck } from "@/components/bridge/dispatch-flight-deck";
import { KnowledgeStation } from "@/components/bridge/knowledge-station";
import { PowerStation } from "@/components/bridge/power-station";
import { TaskBoardStation } from "@/components/bridge/taskboard-station";
import { AmbientMode } from "@/components/bridge/ambient-mode";
import { StatusStrip } from "@/components/bridge/status-strip";
import { BridgeFX, useBridgeCondition, conditionGlowClass } from "@/components/bridge/bridge-fx";
import { ShellTabs } from "@/components/shell-tabs";
import { ReviewsNavButton, useReviewQueue } from "@/components/ready-for-review";
import { Activity, Plus, Settings, Menu, FolderOpen, AlertCircle } from "lucide-react";

export default function Home() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [pins, setPins] = useState<string[]>([]);
  const [pulses, setPulses] = useState<Record<string, ProjectPulse>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Navigation / Modals State
  const [isNavOpen, setIsNavOpen] = useState(false);
  const [showNewProjectModal, setShowNewProjectModal] = useState(false);
  const [showSettings, setShowSettings] = useState(false);

  // Status-report condition glow on the header (bridge-fx).
  const bridgeCondition = useBridgeCondition();

  // Documents waiting on Robert: the registry query feeds the header Reviews badge.
  const reviewQueue = useReviewQueue();

  const loadData = useCallback(async () => {
    try {
      const [projectsData, pinsData] = await Promise.all([
        getProjects(),
        getPins()
      ]);
      setProjects(projectsData || []);
      setPins(pinsData || []);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Filesystem Error");
    } finally {
      setLoading(false);
    }
    // Pulse is heavier (git scan across every repo) — let the cards render
    // first and stream the activity readouts in when the batch lands.
    try {
      setPulses(await getProjectsPulse());
    } catch (e) {
      console.error("Failed to load project pulse:", e);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const refreshProjectPulse = useCallback(async () => {
    try { setPulses(await getProjectsPulse()); } catch { /* Keep history; arrival glows expire independently. */ }
  }, []);
  useLiveRefetch(["activity", "task"], refreshProjectPulse, { immediate: false, fallbackPollMs: 60_000 });

  const handleNewProjectSuccess = () => {
    loadData();
  };

  const handlePinChange = (id: string, pinned: boolean) => {
    if (pinned) {
      setPins(prev => [...prev, id]);
    } else {
      setPins(prev => prev.filter(p => p !== id));
    }
  };

  // Sort projects: pinned first, then most recently active
  const sortedProjects = [...projects].sort((a, b) => {
    const aPinned = pins.includes(a.id);
    const bPinned = pins.includes(b.id);
    if (aPinned && !bPinned) return -1;
    if (!aPinned && bPinned) return 1;
    const aAt = Date.parse(pulses[a.id]?.lastActivityAt ?? "") || 0;
    const bAt = Date.parse(pulses[b.id]?.lastActivityAt ?? "") || 0;
    return bAt - aAt;
  });

  return (
    <main className="min-h-screen bg-slate-950 hud-backdrop text-slate-200 selection:bg-cyan-500/30 flex flex-col pb-12">
      <BridgeFX />
      {/* Header HUD */}
      <header className={`sticky top-0 z-40 border-b border-slate-800 bg-slate-950/80 backdrop-blur-md shrink-0 ${conditionGlowClass(bridgeCondition)}`}>
        <div className="mx-auto w-full max-w-[2400px] flex min-h-16 flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-1 sm:px-6 sm:py-0">
          <div className="flex items-center gap-3">
            <button
              onClick={() => setIsNavOpen(true)}
              className="p-1.5 rounded-lg border border-slate-800 bg-slate-900/50 hover:bg-slate-800 text-slate-400 hover:text-white transition-all mr-1"
              aria-label="Open navigation menu"
            >
              <Menu size={20} />
            </button>
            <div className="h-2 w-2 rounded-full bg-cyan-500 animate-pulse shrink-0" />
            <h1 className="text-lg font-bold tracking-tight text-white flex items-baseline gap-1.5">
              THE <span className="text-cyan-400">NEXUS</span>
              <span className="text-[10px] text-slate-500 font-mono font-medium border border-slate-800/80 px-1.5 py-0.5 rounded bg-slate-950">
                Bridge
              </span>
            </h1>
          </div>

          {/* Travel-shell tabs — renders only inside the Windows shell,
              collapsing its native strip and this header into one row. */}
          <div className="flex-1 flex justify-center min-w-0">
            <ShellTabs />
          </div>

          <div className="flex items-center gap-2 sm:gap-3">
            <ReviewsNavButton pending={reviewQueue.pending} />
            <AmbientMode />
            <NotesButton />
            <button
              onClick={() => setShowNewProjectModal(true)}
              aria-label="New project"
              className="flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-cyan-500/20 to-purple-500/20 hover:from-cyan-500/30 hover:to-purple-500/30 border border-cyan-500/30 hover:border-cyan-500/50 px-3.5 py-1.5 text-xs font-semibold text-cyan-400 hover:text-cyan-300 transition-all shadow-lg shadow-cyan-500/5"
            >
              <Plus size={14} />
              <span className="hidden sm:inline">New Project</span>
            </button>
            <button
              onClick={() => setShowSettings(true)}
              className="p-1.5 rounded-lg border border-slate-800 bg-slate-900/50 hover:bg-slate-800 text-slate-400 hover:text-white transition-all"
              aria-label="Open settings"
            >
              <Settings size={18} />
            </button>
          </div>
        </div>
      </header>

      {/* Main Workspace */}
      <div className="mx-auto w-full max-w-[2400px] p-3 sm:p-6 flex-1 flex flex-col min-h-0">
        {error && (
          <div className="rounded-lg border border-red-500/50 bg-red-500/10 p-4 text-red-400 mb-6 flex items-start gap-2.5 text-left">
            <AlertCircle size={18} className="shrink-0 mt-0.5" />
            <div>
              <p className="font-bold text-sm">Connection Error</p>
              <p className="text-xs mt-0.5 opacity-90">{error}</p>
            </div>
          </div>
        )}

        {/* Headline KPI strip — click a chip to warp to its station */}
        <StatusStrip />

        {/* Desktop keeps two independent columns. Below xl, contents lets the
            schedule slot directly after the core, ahead of the stations. */}
        <div className="mb-6 grid items-start gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          {/* Left column — main viewer over the bridge stations */}
          <div className="contents xl:flex xl:min-w-0 xl:flex-col xl:gap-4">
            <div id="station-core" className="order-1 min-w-0 xl:order-none">
              <PraxisCore />
            </div>


            {/* Stations, 2-up: Tactical and Dispatch sit directly under the
                core, side by side, then Knowledge and Power. Tactical is on
                the left (above, when the stations stack) so a dispatch reads
                left to right: out of its task on Tactical, across to the Ops
                hub, on to the executor. Rows stretch so paired stations stay
                flush (h-full panels). The flight deck is the grid itself plus
                a layer above it, where that flight is drawn. */}
            <DispatchFlightDeck className="order-3 grid min-w-0 gap-4 md:grid-cols-2 xl:order-none">
              <div id="station-taskboard">
                <TaskBoardStation />
              </div>
              <div id="station-dispatch">
                <DispatchStation />
              </div>
              <div id="station-knowledge">
                <KnowledgeStation />
              </div>
              <div id="station-power">
                <PowerStation />
              </div>
            </DispatchFlightDeck>
          </div>

          {/* Right column — schedule / inbox / activity rail */}
          <div className="contents xl:flex xl:min-w-0 xl:flex-col xl:gap-4">
            <div id="panel-schedule" className="order-2 min-w-0 xl:order-none">
              <ScheduleTimeline />
            </div>
            <div id="panel-inbox" className="order-4 flex min-w-0 flex-col gap-4 xl:order-none">
              <HitlInbox />
              <div id="panel-activity">
                <ActivityFeed />
              </div>
            </div>
          </div>
        </div>

        {/* Pinned / Active Projects Section */}
        <div className="mt-12 pt-8 border-t border-slate-800/80 text-left shrink-0">
          <div className="mb-6 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <FolderOpen size={18} className="text-cyan-400" />
              <h2 className="text-lg font-bold text-white tracking-tight">PROJECT REFERENCE</h2>
            </div>
          </div>

          {loading ? (
            <div className="flex h-32 items-center justify-center">
              <Activity className="animate-spin text-cyan-500" size={24} />
            </div>
          ) : sortedProjects.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-slate-800 py-12 text-center bg-slate-900/10">
              <span className="text-xs text-slate-500">No active projects detected.</span>
            </div>
          ) : (
            <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {sortedProjects.map((p) => (
                <ProjectCard
                  key={p.id}
                  project={p}
                  pulse={pulses[p.id]}
                  isPinned={pins.includes(p.id)}
                  onPinChange={handlePinChange}
                  pendingReviews={p.stats?.pending_reviews}
                />
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Global Slide-over Nav Menu */}
      <NavSidebar
        isOpen={isNavOpen}
        onClose={() => setIsNavOpen(false)}
        onOpenSettings={() => setShowSettings(true)}
      />

      {/* Modals */}
      <NewProjectModal
        isOpen={showNewProjectModal}
        onClose={() => setShowNewProjectModal(false)}
        onSuccess={handleNewProjectSuccess}
      />

      <SettingsModal
        isOpen={showSettings}
        onClose={() => setShowSettings(false)}
      />
    </main>
  );
}
