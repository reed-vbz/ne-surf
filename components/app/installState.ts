"use client";
/**
 * The Install button's state (InstallButton.tsx), one store for the page: what this browser can do (lib/install.ts), whether NE
 * Surf already runs installed, Chromium's waiting install dialog (kept by app/layout.tsx's head script, which can run before
 * React does), and the viewer's "Not now". Only per-viewer conveniences live in localStorage; blocked storage just means the
 * button may come back sooner.
 */
import { installWay, PROMPT_EVENT, SNOOZE_MS, standaloneQuery, type InstallWay } from "@/lib/install";

/** Chromium's `beforeinstallprompt` event (not in TypeScript's DOM types) */
export interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform?: string }>;
}
declare global {
  interface Window { __nesurfInstall?: InstallPromptEvent | null }
}

const KEY = "ne-surf-install";   // "installed" | "snooze:<until, ms>"
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());
const read = () => { try { return localStorage.getItem(KEY); } catch { return null; } };
const write = (v: string) => { try { localStorage.setItem(KEY, v); } catch { /* per-viewer convenience only */ } emit(); };

let wired = false;
function wire() {
  if (wired) return;
  wired = true;
  window.addEventListener(PROMPT_EVENT, emit);
  window.addEventListener("appinstalled", () => { window.__nesurfInstall = null; write("installed"); });
  try { matchMedia(standaloneQuery).addEventListener("change", emit); } catch { /* an old Safari: no change events, nothing lost */ }
}

export const subscribe = (cb: () => void) => { wire(); subs.add(cb); return () => { subs.delete(cb); }; };

/** Running from the home screen, the dock or an app window (iOS also says so through navigator.standalone). */
export function standalone(): boolean {
  try { return matchMedia(standaloneQuery).matches || (navigator as Navigator & { standalone?: boolean }).standalone === true; }
  catch { return false; }
}

/** What the button offers now, or null for no button (installed, running installed, "Not now", or no way in). */
export function currentWay(): InstallWay | null {
  if (standalone()) return null;
  const v = read(), prompt = !!window.__nesurfInstall;
  if (v?.startsWith("snooze:") && Date.now() < Number(v.slice(7))) return null;
  // installed here before: no button, unless Chromium offers its dialog again (it only does once the app is gone)
  if (v === "installed" && !prompt) return null;
  return installWay({ ua: navigator.userAgent, touchPoints: navigator.maxTouchPoints ?? 0, prompt });
}

/** "Not now": the button stays away for SNOOZE_MS. */
export const snooze = () => write(`snooze:${Date.now() + SNOOZE_MS}`);

/** Chromium's dialog (it can be shown once; a "no" counts as "Not now"). */
export async function promptInstall(): Promise<"accepted" | "dismissed" | null> {
  const e = window.__nesurfInstall;
  if (!e) return null;
  window.__nesurfInstall = null;
  try {
    await e.prompt();
    const { outcome } = await e.userChoice;
    if (outcome === "dismissed") snooze(); else emit();   // "appinstalled" follows an accept and marks the device
    return outcome;
  } catch { emit(); return null; }
}
