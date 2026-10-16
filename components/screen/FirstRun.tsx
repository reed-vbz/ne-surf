"use client";
/**
 * First-run hint: three short steps on a glass card the first time the map opens (2026-10-12 critique: no onboarding).
 * Dismissed for good with "Got it" (localStorage); Escape closes it too. Never shown again, never on the reference page.
 */
import { useEffect, useState, useSyncExternalStore } from "react";

const KEY = "ne-surf-onboarded";
const subs = new Set<() => void>();
const subscribe = (cb: () => void) => { subs.add(cb); return () => { subs.delete(cb); }; };
const wanted = () => { try { return !localStorage.getItem(KEY); } catch { return false; } };   // storage blocked: no hint
/** Dismiss for good: the viewer tapped "Got it", or started using the app (opened the week, the forecast or the charts). */
export const dismissFirstRun = () => { try { localStorage.setItem(KEY, "1"); } catch { /* per-viewer convenience only */ } subs.forEach((f) => f()); };
const dismiss = dismissFirstRun;
export default function FirstRun({ phone }: { phone: boolean }) {
  const show = useSyncExternalStore(subscribe, wanted, () => false);
  const [step, setStep] = useState(0);
  const done = () => dismiss();
  useEffect(() => {
    if (!show) return;
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") done(); };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [show]);
  if (!show) return null;
  const steps = [
    { t: "Pick a beach", d: "Tap a pin on the map. The card at the top shows that break's surf for the hour the map is on." },
    { t: "See the week", d: phone ? "Tap the chart button on the card for the week, then a day for its hour-by-hour forecast." : "Tap a day card for its hour-by-hour forecast; tap an hour to move the map to it." },
    { t: "Go deeper", d: "The forecast button opens the 24-hour detail and the 7-day list. Charts shows the swell radar and the buoy spectra." },
  ];
  const s = steps[step];
  return (
    <div role="dialog" aria-label="Getting started" className="nesurf-glass" style={{ position: "absolute", left: "50%", bottom: "max(calc(66px + env(safe-area-inset-bottom)), calc(100% - var(--nesurf-wx-top, 100%) + 10px))" /* above the Places/Charts pills and the time bar */, transform: "translateX(-50%)", zIndex: 9, width: "min(380px, calc(100vw - 24px))", padding: "12px 14px 12px", borderRadius: 16, fontFamily: "'Barlow', system-ui, sans-serif", color: "#eef5f9" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
        <span style={{ fontSize: 10.5, fontWeight: 800, letterSpacing: ".12em", textTransform: "uppercase", color: "#8ea2ad" }}>Getting started · {step + 1} of {steps.length}</span>
        <span style={{ flex: 1 }} />
        <button type="button" className="hit44" aria-label="Dismiss" onClick={done} style={{ width: 28, height: 28, border: 0, background: "transparent", color: "#9fb1bc", cursor: "pointer", padding: 0, display: "flex", alignItems: "center", justifyContent: "center" }}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><line x1="6" y1="6" x2="18" y2="18" /><line x1="18" y1="6" x2="6" y2="18" /></svg>
        </button>
      </div>
      <div style={{ fontSize: 15, fontWeight: 800, letterSpacing: ".01em" }}>{s.t}</div>
      <div style={{ fontSize: 12.5, lineHeight: 1.45, color: "#b9c9d3", marginTop: 2 }}>{s.d}</div>
      <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 10 }}>
        {steps.map((_, i) => <i key={i} aria-hidden="true" style={{ width: 6, height: 6, borderRadius: 3, background: i === step ? "#91edff" : "rgba(255,255,255,.22)" }} />)}
        <span style={{ flex: 1 }} />
        {step < steps.length - 1
          ? <button type="button" className="nesurf-glass-btn" onClick={() => setStep((v) => v + 1)} aria-pressed={true} style={{ height: 30 }}>Next</button>
          : <button type="button" className="nesurf-glass-btn" onClick={done} aria-pressed={true} style={{ height: 30 }}>Got it</button>}
      </div>
    </div>
  );
}
