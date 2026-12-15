"use client";
/**
 * Install: the button in the map's bottom row (OverviewScreen, after Places and Charts) that puts Nor’easter on a home screen.
 * Where Chromium offers its own install dialog the button opens it in one tap; everywhere else it opens this browser's steps
 * (lib/install.ts) in a sheet, which stays open while the viewer follows them in the browser's own toolbar. Gone once installed,
 * while running installed, and for 30 days after "Not now" (installState.ts).
 */
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import Glyph, { type GlyphName } from "@/components/ui/Glyph";
import LogoMark from "@/components/brand/LogoMark";
import type { InstallWay, WelcomeWay } from "@/lib/install";
import { currentWay, promptInstall, snooze, subscribe } from "./installState";
import "./app.css";

const Key = ({ g, children }: { g?: GlyphName; children?: ReactNode }) => (
  <span className="nesurf-key">{g && <Glyph name={g} size={14} />}{children}</span>
);

interface Steps { title: string; lead?: string; steps: ReactNode[]; note?: ReactNode; open?: "Safari" | "Chrome" }

export function stepsFor(way: Exclude<WelcomeWay, "prompt">): Steps {
  switch (way) {
    case "ios-safari": return {
      title: "Add Nor’easter to your Home Screen",
      steps: [
        <>Tap <Key g="share">Share</Key> in Safari’s page menu.</>,
        <>Choose <Key g="addbox">Add to Home Screen</Key>.</>,
        <>Turn on <b>Open as Web App</b> if shown, then tap <b>Add</b>.</>,
      ],
      note: <>Scroll down in Share and tap <b>Edit Actions</b>.</>,
    };
    case "ios-browser": return {
      title: "Add Nor’easter to your Home Screen",
      steps: [
        <>Tap <Key g="share">Share</Key> in the address bar or the browser&rsquo;s menu.</>,
        <>Tap <Key g="addbox">Add to Home Screen</Key>. Scroll down, or tap <b>More</b>, if it isn&rsquo;t listed.</>,
        <>Tap <b>Add</b>.</>,
      ],
    };
    case "ios-inapp": return {
      title: "Add Nor’easter to your Home Screen",
      lead: "Open this link in Safari to add it to your Home Screen.",
      steps: [
        <>Tap <Key g="more" /> or <Key g="share" /> and choose <b>Open in Safari</b> (some apps say <b>Open in browser</b>).</>,
        <>In Safari, tap <Key g="share">Share</Key>, then <b>Add to Home Screen</b> and <b>Add</b>.</>,
      ],
      note: "Or copy the link and paste it into Safari.",
      open: "Safari",
    };
    case "android": return {
      title: "Install Nor’easter",
      steps: [
        <>Open the <Key g="kebab">More</Key> menu.</>,
        <>Tap <b>Install app</b> or <Key g="addbox">Add to Home screen</Key>.</>,
        <>Tap <b>Install</b>.</>,
      ],
    };
    case "android-inapp": return {
      title: "Install Nor’easter",
      lead: "This page is open inside another app, which can't install it.",
      steps: [
        <>Tap <Key g="kebab" /> and choose <b>Open in Chrome</b> (some apps say <b>Open in browser</b>).</>,
        <>In Chrome, choose <b>Add to Home screen</b>, then <b>Install</b>.</>,
      ],
      note: "Or copy the link and paste it into Chrome.",
      open: "Chrome",
    };
    case "desktop-chrome": return {
      title: "Install Nor’easter",
      steps: [
        <>Open <Key g="kebab">More</Key> in Chrome.</>,
        <>Choose <b>Cast, save, and share</b>, then <b>Install page as app</b>.</>,
        <>Confirm with <b>Install</b>.</>,
      ],
    };
    case "desktop-edge": return {
      title: "Install Nor’easter",
      steps: [
        <>Open <Key g="more">Settings and more</Key> in Edge.</>,
        <>Choose <b>More tools</b>, then <b>Apps</b>.</>,
        <>Select <b>Install this site as an app</b>.</>,
      ],
    };
    case "mac-safari": return {
      title: "Add Nor’easter to your Dock",
      steps: [
        <>In Safari&rsquo;s menu bar choose <b>File</b>, then <b>Add to Dock</b>.</>,
        <>Click <b>Add</b>. Nor’easter then opens in its own window.</>,
      ],
    };
  }
}

/** the page's address on the clipboard; in-app browsers without the Clipboard API take the old select-and-copy */
export async function copyLink(host: HTMLElement = document.body): Promise<boolean> {
  try { await navigator.clipboard.writeText(location.href); return true; } catch { /* fall through */ }
  try {
    const t = document.createElement("textarea");
    t.value = location.href; t.setAttribute("readonly", ""); t.style.cssText = "position:fixed;top:0;left:0;opacity:0";
    host.appendChild(t); t.select();
    const ok = document.execCommand("copy");
    t.remove();
    return ok;
  } catch { return false; }
}

function InstallSheet({ way, onClose }: { way: Exclude<InstallWay, "prompt">; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [copied, setCopied] = useState(false);
  // a modal <dialog>: the top layer (over every panel, whatever its z-index), Escape, focus kept inside, the page behind inert
  useEffect(() => { const d = ref.current; if (d && !d.open) d.showModal(); }, []);
  const close = () => ref.current?.close();
  const s = stepsFor(way);
  return (
    <dialog ref={ref} className="nesurf-install" aria-labelledby="nesurf-install-title" onClose={onClose}
      onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className="nesurf-install-card nesurf-glass">
        <div className="nesurf-install-head">
          <span className="nesurf-brand-mark" aria-hidden="true"><LogoMark size={30} /></span>
          <div>
            <h2 id="nesurf-install-title">{s.title}</h2>
            <p>Open your forecasts from the app icon. Updates are automatic.</p>
          </div>
          <button type="button" className="nesurf-install-x hit44" aria-label="Close" onClick={close}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><line x1="6" y1="6" x2="18" y2="18" /><line x1="18" y1="6" x2="6" y2="18" /></svg>
          </button>
        </div>
        {s.lead && <p className="nesurf-install-lead">{s.lead}</p>}
        <ol className="nesurf-install-steps">
          {s.steps.map((step, i) => <li key={i}><b aria-hidden="true">{i + 1}</b><span>{step}</span></li>)}
        </ol>
        {s.note && <p className="nesurf-install-note">{s.note}</p>}
        <div className="nesurf-install-foot">
          <button type="button" className="nesurf-install-quiet" onClick={() => { snooze(); close(); }}>Not now</button>
          {s.open
            ? <button type="button" className="nesurf-install-main" onClick={async () => { if (await copyLink()) { setCopied(true); window.setTimeout(() => setCopied(false), 2400); } }}>
                {copied ? "Link copied" : "Copy link"}
              </button>
            : <button type="button" className="nesurf-install-main" onClick={() => { snooze(); close(); }}>Done</button>}
        </div>
      </div>
    </dialog>
  );
}

export default function InstallButton() {
  const way = useSyncExternalStore(subscribe, currentWay, () => null);
  const [sheet, setSheet] = useState<Exclude<InstallWay, "prompt"> | null>(null);
  if (!way) return null;
  return (
    <>
      <button type="button" className="nesurf-dock-toggle nesurf-glass nesurf-install-pill" aria-label="Install app" aria-haspopup={way === "prompt" ? undefined : "dialog"} style={{ position: "static" }}
        onClick={() => { if (way === "prompt") void promptInstall(); else setSheet(way); }}>
        <Glyph name="install" size={13} />
        <span>Install<span className="nesurf-install-app"> app</span></span>
      </button>
      {sheet && <InstallSheet way={sheet} onClose={() => setSheet(null)} />}
    </>
  );
}
