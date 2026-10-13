"use client";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { dockCard } from "./OverviewScreen";

/** A card inside the forecast drawer's Charts tab: full width, a fixed working height so the SVGs have room. */
const drawerCard: CSSProperties = { height: 210, borderRadius: 14, boxSizing: "border-box", padding: "10px 10px 8px 10px", display: "flex", flexDirection: "column", gap: 6, position: "relative",
  background: "linear-gradient(180deg, rgba(255,255,255,.05) 0%, rgba(255,255,255,.015) 100%)", border: "1px solid rgba(255,255,255,.09)", boxShadow: "inset 0 1px 0 rgba(255,255,255,.08)" };

/** A native modal gives keyboard focus containment and Escape/return-focus behavior. */
export default function ChartPanel({ title, children, variant = "dock" }: { title: string; children: ReactNode; variant?: "dock" | "drawer" }) {
  const [expanded, setExpanded] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (expanded) dialog.current?.showModal();
    else if (dialog.current?.open) { dialog.current.close(); trigger.current?.focus(); }
  }, [expanded]);
  return <>
    <div className={variant === "dock" ? "nesurf-chart-card nesurf-glass" : "nesurf-chart-card"} style={variant === "dock" ? { ...dockCard, position: "relative" } : drawerCard}>
      <button ref={trigger} aria-label={`Expand ${title}`} title="Expand" onClick={() => setExpanded(true)} className="nesurf-expand">↗</button>
      {!expanded && children}
    </div>
    <dialog ref={dialog} aria-label={title} onCancel={() => setExpanded(false)} onClose={() => setExpanded(false)} className="nesurf-chart-dialog">
      <button autoFocus aria-label={`Close ${title}`} onClick={() => setExpanded(false)} className="nesurf-expand">×</button>
      {expanded && children}
    </dialog>
  </>;
}
