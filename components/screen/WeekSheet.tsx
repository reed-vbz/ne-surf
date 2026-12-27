"use client";
/**
 * The week on a phone: a bottom sheet that holds the day cards (DayCards) under a compact top card, so the map stays in
 * view on first load (2026-10-12 critique). Two snap heights: peek shows the row of cards; full shows an opened day's hours.
 * Drag the handle (or swipe the header) up for full, down for peek, down again to close. A day opening inside asks for full
 * through the "nesurf-day-detail" window event that DayCards sends.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";

import { settleSheet } from "../ui/sheetMotion";
export default function WeekSheet({ open, title, onClose, children }: { open: boolean; title: string; onClose: () => void; children: ReactNode }) {
  const [full, setFull] = useState(false);
  const swipe = useRef<{ id: number; y: number; at: number; done: boolean } | null>(null);
  const [prevOpen, setPrevOpen] = useState(open);
  if (open !== prevOpen) { setPrevOpen(open); if (!open) setFull(false); }
  useEffect(() => {
    const on = (e: Event) => { const d = (e as CustomEvent<{ open: boolean }>).detail; if (d?.open) setFull(true); };
    window.addEventListener("nesurf-day-detail", on);
    return () => window.removeEventListener("nesurf-day-detail", on);
  }, []);
  const onPointerDown = (e: React.PointerEvent<HTMLElement>) => {
    if (!e.isPrimary || e.button !== 0 || (e.target as Element).closest("button")) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    swipe.current = { id: e.pointerId, y: e.clientY, at: e.timeStamp, done: false };
  };
  const onPointerMove = (e: React.PointerEvent<HTMLElement>) => {
    const g = swipe.current;
    if (!g || g.id !== e.pointerId) return;
    const dy = e.clientY - g.y;
    if (Math.abs(dy) < 5 && !g.done) return;
    g.done = true;
    const sheet = e.currentTarget.parentElement!;
    sheet.dataset.dragging = "";
    sheet.style.translate = "0 " + Math.max(-12, Math.min(90, dy)) + "px";
  };
  const onPointerEnd = (e: React.PointerEvent<HTMLElement>) => {
    const g = swipe.current;
    if (!g || g.id !== e.pointerId) return;
    swipe.current = null;
    const sheet = e.currentTarget.parentElement!;
    delete sheet.dataset.dragging;
    sheet.style.removeProperty("translate");
    const dy = e.clientY - g.y;
    if (e.type !== "pointerup" || !g.done || !settleSheet(Math.abs(dy), e.timeStamp - g.at)) return;
    if (dy < 0) setFull(true); else if (full) setFull(false); else onClose();
  };
  return (
    <>
      {/* one stylesheet for every sheet on the page (the week and Places both mount one): nothing in it may depend on this
          sheet's own state, or the last sheet's state wins for all of them; open is the data-open attribute */}
      <style>{`.nesurf-week{position:absolute;left:calc(6px + env(safe-area-inset-left));right:calc(6px + env(safe-area-inset-right));bottom:6px;z-index:8;display:flex;flex-direction:column;border-radius:20px 20px 18px 18px;overflow:hidden;
          max-height:var(--week-h);transform:translateY(calc(100% + 12px));transition:translate 165ms ease-out,transform 260ms cubic-bezier(.2,.8,.2,1),max-height 260ms cubic-bezier(.2,.8,.2,1);padding-bottom:env(safe-area-inset-bottom)}
        .nesurf-week[data-dragging]{transition:none}
        .nesurf-week[data-open]{transform:translateY(0)}
        .nesurf-week[aria-hidden=true]{visibility:hidden;pointer-events:none}
        .nesurf-week-head{display:flex;align-items:center;gap:8px;padding:8px 10px 6px 14px;touch-action:none;cursor:grab;flex-shrink:0}
        .nesurf-week-grab{position:absolute;left:50%;top:5px;width:36px;height:4px;margin-left:-18px;border-radius:2px;background:rgba(255,255,255,.28)}
        .nesurf-week-title{flex:1;min-width:0;margin-top:6px;font:800 12px 'Barlow',system-ui,sans-serif;letter-spacing:.09em;text-transform:uppercase;color:#f2f7fa;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
        .nesurf-week-body{overflow-y:auto;overscroll-behavior:contain;scrollbar-width:none;flex:1;min-height:0;padding:0 8px 10px}
        .nesurf-week-body::-webkit-scrollbar{display:none}
        .nesurf-week-btn{flex-shrink:0;width:32px;height:32px;margin-top:6px;display:flex;align-items:center;justify-content:center;border-radius:999px;border:1px solid rgba(255,255,255,.11);background:rgba(255,255,255,.055);color:#d6e8f1;cursor:pointer;padding:0}
        @media (prefers-reduced-motion: reduce){.nesurf-week{transition:none}}`}</style>
      <section className="nesurf-week nesurf-glass" data-open={open || undefined} aria-label={title} aria-hidden={!open} inert={!open} style={{ "--week-h": full ? "min(88dvh, calc(100% - 12px))" : "min(56dvh, calc(100% - 12px))" } as React.CSSProperties}>
        <div className="nesurf-week-head" onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerEnd} onPointerCancel={onPointerEnd} onLostPointerCapture={onPointerEnd}>
          <span className="nesurf-week-grab" aria-hidden="true" />
          <span className="nesurf-week-title">{title}</span>
          <button type="button" className="nesurf-week-btn hit44" aria-expanded={full} aria-label={full ? "Shorter" : "Taller"} title={full ? "Shorter (or swipe down)" : "Taller (or swipe up)"} onClick={() => setFull((v) => !v)}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ transform: full ? "rotate(180deg)" : undefined }}><polyline points="6 15 12 9 18 15" /></svg>
          </button>
          <button type="button" className="nesurf-week-btn hit44" aria-label={`Close ${title}`} onClick={onClose}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><line x1="6" y1="6" x2="18" y2="18" /><line x1="18" y1="6" x2="6" y2="18" /></svg>
          </button>
        </div>
        <div className="nesurf-week-body">{children}</div>
      </section>
    </>
  );
}
