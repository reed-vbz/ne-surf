"use client";
/**
 * The app shell, on every page (app/layout.tsx), in production builds:
 *  - the service worker (public/sw.js): an offline screen, and the fetch handler Chromium's install dialog asks for;
 *  - auto-update: open copies of Nor’easter move themselves onto a new deploy at a moment nobody is using them (lib/appUpdate.ts),
 *    so a push reaches every phone and tab without anyone reinstalling or refreshing;
 *  - the app's short notices: "Nor’easter updated…" after such a reload, "Nor’easter is installed".
 * In `next dev` it does nothing: Fast Refresh does the updating, and a worker would sit between the dev server and the page.
 */
import { useEffect, useState } from "react";
import { isChunkError, parseVersion, POLL_MS, STALE_EVENT, updateAction, type ReloadGuard, type UpdateMoment } from "@/lib/appUpdate";
import { followAccount } from "@/lib/stars";
import { standalone } from "./installState";
import { controlFeedback } from "./controlFeedback";
import "./app.css";

/** this page's build (next.config.ts); /api/version names the server's */
const BUILD = process.env.NEXT_PUBLIC_BUILD_ID ?? "dev";
const LIVE = process.env.NODE_ENV === "production";
const GUARD = "ne-surf-reload";          // sessionStorage: the reload we started {to, at}, so a stale cache can't loop us
const FROM = "ne-surf-updated-from";     // sessionStorage: the build we reloaded away from, for the notice

const sget = (k: string) => { try { return sessionStorage.getItem(k); } catch { return null; } };
const sset = (k: string, v: string) => { try { sessionStorage.setItem(k, v); return true; } catch { return false; } };
const sdel = (k: string) => { try { sessionStorage.removeItem(k); } catch { /* nothing kept */ } };
const readGuard = (): ReloadGuard | null => {
  try { const g = JSON.parse(sget(GUARD) ?? "null"); return g && typeof g.to === "string" && typeof g.at === "number" ? g : null; } catch { return null; }
};

export default function AppShell() {
  useEffect(controlFeedback, []);
  useEffect(followAccount, []);
  const [note, setNote] = useState<{ id: number; text: string } | null>(null);
  useEffect(() => {
    if (!LIVE) return;
    const timers: number[] = [];
    const later = (ms: number, f: () => void) => { timers.push(window.setTimeout(f, ms)); };
    const say = (text: string) => { const id = Date.now(); setNote({ id, text }); later(3600, () => setNote((n) => (n?.id === id ? null : n))); };
    if (standalone()) document.documentElement.dataset.standalone = "";

    // the notice for a reload this shell started (not for one the viewer did, nor for one that brought the same build back); a
    // reload made in the background waits for the viewer to come back
    const from = sget(FROM);
    let owed = from !== null && from !== BUILD;
    if (from !== null) sdel(FROM);
    const pay = () => { if (owed && document.visibilityState === "visible") { owed = false; later(700, () => say("Nor’easter updated to the latest version")); } };
    pay();

    // the worker, once the page has loaded: it never competes with the map's first load
    const register = () => later(3000, () => { navigator.serviceWorker?.register("/sw.js", { scope: "/", updateViaCache: "none" }).catch(() => {}); });
    if (document.readyState === "complete") register(); else window.addEventListener("load", register, { once: true });

    // auto-update (lib/appUpdate.ts has the rules)
    let served: string | null = null, lastInput = Date.now(), busy = false, asked = 0;
    const decide = (moment: UpdateMoment) => {
      const now = Date.now();
      if (updateAction({ running: BUILD, served, moment, idleMs: now - lastInput, guard: readGuard(), now }) !== "reload" || !served) return;
      // no storage, no loop guard: then never reload unasked
      if (!sset(GUARD, JSON.stringify({ to: served, at: now })) || !sset(FROM, BUILD)) return;
      location.reload();
    };
    const check = async (moment: UpdateMoment) => {
      // one question at a time, and not one per tab flick (then the last answer stands); a broken page ("chunk") always asks
      if (busy) return;
      if (moment !== "chunk" && Date.now() - asked < 10_000) { decide(moment); return; }
      busy = true; asked = Date.now();
      try {
        const r = await fetch("/api/version", { cache: "no-store" });
        if (r.ok) served = parseVersion(await r.json()) ?? served;
        decide(moment);
      } catch { /* offline, or a hiccup: the next moment asks again */ } finally { busy = false; }
    };
    // going into the background: reload there, unseen, onto a build the last check found (no request: a hidden page may be frozen)
    const onVisibility = () => { if (document.visibilityState === "hidden") decide("hidden"); else { pay(); void check("wake"); } };
    const onShow = (e: PageTransitionEvent) => { if (e.persisted) void check("wake"); };   // back from the back-forward cache
    const onOnline = () => void check("poll");
    const onInput = () => { lastInput = Date.now(); };
    const onError = (e: ErrorEvent) => { if (isChunkError(e.error ?? e.message)) void check("chunk"); };
    const onRejection = (e: PromiseRejectionEvent) => { if (isChunkError(e.reason)) void check("chunk"); };
    const onStale = () => void check("chunk");
    const onInstalled = () => say("Nor’easter is installed");
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pageshow", onShow);
    window.addEventListener("online", onOnline);
    for (const t of ["pointerdown", "keydown", "wheel"] as const) window.addEventListener(t, onInput, { passive: true, capture: true });
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onRejection);
    window.addEventListener(STALE_EVENT, onStale);
    window.addEventListener("appinstalled", onInstalled);
    later(60_000, () => void check("poll"));
    const poll = window.setInterval(() => { if (document.visibilityState === "visible") void check("poll"); }, POLL_MS);
    return () => {
      timers.forEach(clearTimeout); clearInterval(poll);
      window.removeEventListener("load", register);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pageshow", onShow);
      window.removeEventListener("online", onOnline);
      for (const t of ["pointerdown", "keydown", "wheel"] as const) window.removeEventListener(t, onInput, { capture: true });
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onRejection);
      window.removeEventListener(STALE_EVENT, onStale);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);
  return <div aria-live="polite" aria-atomic="true">{note && <div key={note.id} className="nesurf-app-note nesurf-glass">{note.text}</div>}</div>;
}
