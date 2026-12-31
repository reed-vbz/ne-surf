"use client";
import Link from "next/link";
import { platform } from "@/lib/platform";
import { useAccount } from "@/lib/stars";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import LogoMark from "@/components/brand/LogoMark";
import Glyph from "@/components/ui/Glyph";
import { copyLink, stepsFor } from "./InstallButton";
import { usePathname } from "next/navigation";
import { appWindow, finishWelcome, firstVisitWay, promptInstall, subscribe } from "./installState";
import { forecastDestination, isForecastLink, phoneInstall, type WelcomeWay } from "@/lib/install";
import "./installWelcome.css";

const HANDOFF = "noreaster-pending-forecast";

// Resolve before mounting the feed so a shared report never starts the default forecast requests.
function pendingForecast() {
  try {
    if (platform.host !== "web" || !appWindow() || location.pathname !== "/" || location.search || location.hash) return null;
    const raw = platform.preferences.get(HANDOFF);
    if (!raw) return null;
    const { at, dest } = JSON.parse(raw);
    const url = new URL(dest, location.origin);
    const age = Date.now() - at;
    return typeof dest === "string" && url.origin === location.origin && age >= 0 && age < 900000 &&
      forecastDestination(url) === dest ? dest : null;
  } catch { return null; }
}

export default function InstallWelcome({ children }: { children: ReactNode }) {
  const path = usePathname();
  const way = useSyncExternalStore(subscribe, firstVisitWay, () => undefined);
  const pending = useSyncExternalStore(subscribe, pendingForecast, () => null);
  useEffect(() => {
    if (platform.host !== "web" || way === undefined || !isForecastLink(path)) return;
    // Some installed browsers share storage with the tab and some isolate it.
    // Only resume a fresh public link once, on a plain home-screen launch.
    try {
      if (appWindow()) {
        platform.preferences.remove(HANDOFF);
        if (pending) location.replace(pending);
      } else if (way && phoneInstall(navigator.userAgent, navigator.maxTouchPoints)) {
        const dest = forecastDestination(new URL(location.href));
        if (dest) platform.preferences.set(HANDOFF, JSON.stringify({ at: Date.now(), dest }));
        else platform.preferences.remove(HANDOFF);
      }
    } catch { /* isolated or unavailable storage */ }
  }, [way, path, pending]);
  if (pending || (way === undefined && isForecastLink(path))) return null;
  if (way && isForecastLink(path)) return <Welcome way={way} />;
  return children;
}

function Welcome({ way }: { way: WelcomeWay | "launch" }) {
  const required = way === "launch" || phoneInstall(navigator.userAgent, navigator.maxTouchPoints) || way.startsWith("ios-") || way.startsWith("android");
  const { user } = useAccount();
  const dialog = useRef<HTMLDialogElement>(null);
  const [copy, setCopy] = useState<"idle" | "copied" | "manual">("idle");
  const [busy, setBusy] = useState(false);
  const guide = way === "prompt" || way === "launch" ? null : stepsFor(way);
  const browser = way.startsWith("ios-") ? "iPhone & iPad" : way.startsWith("android") ? "Android" :
    way === "desktop-chrome" ? "Chrome" : way === "desktop-edge" ? "Edge" : way === "mac-safari" ? "Safari" : null;
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    el.querySelector("h1")?.focus({preventScroll:true});
    return () => el.close();
  }, []);

  async function install() {
    setBusy(true);
    const result = await promptInstall();
    setBusy(false);
    if (result === "accepted" || (!required && result === "dismissed")) finishWelcome();
  }

  return (
    <dialog ref={dialog} className="ne-welcome" aria-labelledby="welcome-title"
      onCancel={e => { e.preventDefault(); if (!required) finishWelcome(); }}>
      <div className="ne-welcome-art" role="img" aria-label="Nor’easter · New England surf, snow and weather" />
      <section>
        <div className="ne-install-label">{way === "launch" ? "App launch" : "App setup"}{browser && <span>{browser}</span>}</div>
        <h1 id="welcome-title" tabIndex={-1}>{way === "launch" ? "Open Nor’easter" : way.startsWith("ios-") ? "Add to Home Screen" : way === "mac-safari" ? "Add to Dock" : "Install Nor’easter"}</h1>
        <p>{way === "launch" ? "Tap the Nor’easter icon on your Home Screen or in your app list to see the forecast." : guide?.lead ?? (required ? "Install once for your local surf, snow and weather." : "Keep your breaks, mountains and local weather one click away.")}</p>
        {/* A phone can open a personal account in the browser before installing.
            Use a clean destination, never a forecast, place or invitation URL. */}
        <Link className="ne-welcome-skip" prefetch={false} href={user ? "/crew/log" : "/crew/profile"}>
          {user ? "My ski log" : "Create profile or sign in"} <span aria-hidden="true">→</span>
        </Link>
        {guide && <ol>
          {guide.steps.map((step, index) => <li key={index}><span>{step}</span></li>)}
        </ol>}
        {guide?.note && <details className="ne-welcome-note"><summary>{guide.open ? "Another way to open the link" : "Can’t find the option?"}</summary>{guide.note}</details>}
        {way === "prompt" && <button type="button" className="ne-welcome-action" disabled={busy} aria-busy={busy} onClick={install}>
          <Glyph name="install" size={18}/> {busy ? "Opening installer…" : "Install Nor’easter"}
        </button>}
        {guide?.open && <>
          <button type="button" className="ne-welcome-action" onClick={async () => setCopy(await copyLink(dialog.current ?? document.body) ? "copied" : "manual")}>
            {copy === "copied" ? "Link copied" : "Copy link for " + guide.open}
          </button>
          {copy === "manual" && <input aria-label="Copy this link" readOnly value={location.href} onFocus={e => e.target.select()} />}
        </>}
        {required && guide && !guide.open && <div className="ne-launch-note"><LogoMark size={26}/><span><b>Open Nor’easter</b> from the app icon after setup.</span></div>}
        {!required && <button type="button" className="ne-welcome-skip" onClick={finishWelcome}>Continue in browser <span aria-hidden="true">→</span></button>}
      </section>
    </dialog>
  );
}
