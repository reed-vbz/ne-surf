"use client";
/**
 * The Install button's state (InstallButton.tsx), one store for the page: what this browser can do (lib/install.ts), whether NE
 * Surf already runs installed, Chromium's waiting install dialog (kept by app/layout.tsx's head script, which can run before
 * React does), and the viewer's "Not now". Only per-viewer conveniences live in localStorage; blocked storage just means the
 * button may come back sooner.
 */
import { isRideLaunch } from "@/lib/rideLink";
import { platform } from "@/lib/platform";
import { appWindowQuery, phoneInstall, isForecastLink, welcomeWay, installWay, PROMPT_EVENT, SNOOZE_MS, standaloneQuery, STEP_WAYS, type InstallWay } from "@/lib/install";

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
const read = () => platform.preferences.get(KEY) ?? null;
const write = (v: string) => { platform.preferences.set(KEY, v); emit(); };

let wired = false;
function wire() {
  if (wired || platform.host !== "web") return;
  wired = true;
  window.addEventListener(PROMPT_EVENT, emit);
  window.addEventListener("appinstalled", () => { window.__nesurfInstall = null; finished = true; write("installed"); });
  try { matchMedia(standaloneQuery).addEventListener("change", emit); } catch { /* an old Safari: no change events, nothing lost */ }
}

export const subscribe = (cb: () => void) => { wire(); subs.add(cb); return () => { subs.delete(cb); }; };

/** Running from the home screen, the dock or an app window (iOS also says so through navigator.standalone). */
export function standalone(): boolean {
  if (platform.host === "native") return true;
  try { return matchMedia(standaloneQuery).matches || (navigator as Navigator & { standalone?: boolean }).standalone === true; }
  catch { return false; }
}

/** `next dev` only: ?install=ios-safari (or any of STEP_WAYS) shows the button and that browser's steps anywhere, "Not now"
 *  included, so each sheet can be looked at in the preview pane (a desktop browser that never offers an install). Never in a
 *  production build. */
function previewWay(): InstallWay | null {
  if (process.env.NODE_ENV === "production") return null;
  const w = new URLSearchParams(location.search).get("install");
  return (STEP_WAYS as readonly string[]).includes(w ?? "") ? (w as InstallWay) : null;
}

/** What the button offers now, or null for no button (installed, running installed, "Not now", or no way in). */
export function currentWay(): InstallWay | null {
  if (platform.host !== "web") return null;
  const preview = previewWay();
  if (preview) return preview;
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

// Dismissing setup should not hide the permanent Install action in the map.
const WELCOME = "noreaster-install-seen-v1";
let finished = false;
export function finishWelcome() {
  finished = true;
  platform.preferences.set(WELCOME, "1");
  emit();
}

export function appWindow() {
  return platform.host === "native" || matchMedia(appWindowQuery).matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

export function firstVisitWay() {
  if (appWindow() || !isForecastLink(location.pathname)) return null;
  // Shared runs are playable in a tab, even on a first visit. Do not
  // dismiss setup for a later visit to the regular forecast.
  if (location.pathname === "/" && isRideLaunch(new URLSearchParams(location.search))) return null;
  const browser = { ua: navigator.userAgent, touchPoints: navigator.maxTouchPoints ?? 0, prompt: !!window.__nesurfInstall };
  const preview = previewWay();
  const required = phoneInstall(browser.ua, browser.touchPoints) || preview?.startsWith("ios-") || preview?.startsWith("android");
  const v = read();
  if (required) {
    if ((v === "installed" || finished) && !browser.prompt) return "launch" as const;
    return preview ?? welcomeWay(browser);
  }
  if (finished || window.self !== window.top || v === "installed" || v?.startsWith("snooze:")) return null;
  if (platform.preferences.get(WELCOME)) return null;
  return preview ?? welcomeWay(browser);
}
