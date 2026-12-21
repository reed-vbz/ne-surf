"use client";
/**
 * First-run hint: one short tip in the lower-left corner the first time the map opens (was a three-step card mid-map; Reed 2026-11-27).
 * Dismissed for good with "Got it" on this device; Escape closes it too. Never shown again, never on the reference page.
 */
import { platform } from "@/lib/platform";
import { useEffect, useSyncExternalStore } from "react";

const KEY = "ne-surf-onboarded";
const subs = new Set<() => void>();
const subscribe = (cb: () => void) => { subs.add(cb); return () => { subs.delete(cb); }; };
const wanted = () => platform.preferences.get(KEY) === null;   // storage blocked: no hint
/** Dismiss for good: the viewer tapped "Got it", or started using the app (opened the week, the forecast or the charts). */
export const dismissFirstRun = () => { platform.preferences.set(KEY, "1"); subs.forEach((f) => f()); };
const dismiss = dismissFirstRun;
export default function FirstRun({ phone }: { phone: boolean }) {
  const show = useSyncExternalStore(subscribe, wanted, () => false);
  const done = () => dismiss();
  useEffect(() => {
    if (!show) return;
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") done(); };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [show]);
  if (!show) return null;
  // one small tip in the corner above Places and Charts, not a three-step card over the middle of the map (Reed 2026-11-27)
  const tip = phone
    ? "Tap a pin for that break's surf. Tap the chart button on the card for the week."
    : "Click a pin for that break's surf. Drag the time bar to change the hour, or click a day on the card.";
  return (
    <div role="note" aria-label="Tip" className="nesurf-glass nesurf-firstrun">
      <p><b>Tip</b>{tip}</p>
      <button type="button" className="nesurf-glass-btn" onClick={done} style={{ height: 28, flex: "none" }}>Got it</button>
    </div>
  );
}
