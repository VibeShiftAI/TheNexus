"use client";

/**
 * Header control and body wrapper of the project page's one collapse
 * mechanism (state and storage: hooks/use-section-collapse.ts). Every section
 * of the page collapses through these two components.
 */
import type { ReactNode } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { sectionCollapseButtonProps, type SectionCollapse } from "@/hooks/use-section-collapse";

/** The chevron the collapse control shows: up while expanded, down while collapsed. */
export function SectionCollapseChevron({ collapsed, size = 14, className = "" }: { collapsed: boolean; size?: number; className?: string }) {
  const Icon = collapsed ? ChevronDown : ChevronUp;
  return <Icon size={size} aria-hidden="true" className={className} />;
}

/**
 * The collapse button that sits in a section's header. It is 24px square, so
 * a header row whose tallest item is a text-sm title (a 20px line) grows by
 * 4px; the after: layer widens the tap area to 40px for phone fingers without
 * moving anything.
 */
export function SectionCollapseToggle({ collapse, className = "" }: { collapse: SectionCollapse; className?: string }) {
  const props = sectionCollapseButtonProps(collapse);
  return (
    <button
      {...props}
      title={props["aria-label"]}
      className={`relative inline-flex h-6 w-6 shrink-0 items-center justify-center rounded border border-slate-700/80 bg-slate-900/60 text-slate-400 transition-colors after:absolute after:-inset-2 after:content-[''] hover:border-slate-500 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-400 ${className}`}
    >
      <SectionCollapseChevron collapsed={collapse.collapsed} />
    </button>
  );
}

/**
 * A section's body. With a collapse descriptor it is hidden while collapsed
 * but stays mounted, so unsaved input and data refresh inside it survive.
 * Without one (a caller off the project page) it is a plain wrapper. A body
 * split across a layout (Mission brief's two columns) names its second part
 * with `part`; the control's aria-controls points at the main part.
 */
export function SectionCollapseBody({ collapse, part, className, children }: { collapse?: SectionCollapse; part?: string; className?: string; children: ReactNode }) {
  if (!collapse) return className ? <div className={className}>{children}</div> : <>{children}</>;
  return (
    <div id={part ? `${collapse.bodyId}-${part}` : collapse.bodyId} hidden={collapse.collapsed} data-section-body={collapse.sectionId} className={className}>
      {children}
    </div>
  );
}
