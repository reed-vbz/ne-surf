"use client";
/**
 * The glass pill row at the top of the long pages (spot page, About): ← Map, the Nor’easter mark and wordmark, and for a spot
 * its star (favourite), share and the ft | m unit switch. The map opens on the break when it is given ?spot=<id>.
 */
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import LogoMark from "@/components/brand/LogoMark";
import { toggleStar, useStars } from "@/lib/stars";
import { setUnit, useUnit } from "@/lib/units";
import CamMark from "@/components/screen/CamMark";
import "./spot-page.css";

export default function TopBar({ spotId, spotName, cams = 0 }: { spotId?: string; spotName?: string; /** live webcams at the break: the mark links to the map with the viewer open */ cams?: number }) {
  const stars = useStars();
  const unit = useUnit();
  const [toast, setToast] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const say = (msg: string) => { setToast(msg); if (timer.current) clearTimeout(timer.current); timer.current = setTimeout(() => setToast(""), 2200); };
  const share = async () => {
    const url = window.location.href, title = spotName ? `${spotName} surf forecast — Nor’easter` : document.title;
    try {
      if (typeof navigator.share === "function") { await navigator.share({ title, url }); return; }
      await navigator.clipboard.writeText(url); say("Link copied");
    } catch (e) { if ((e as { name?: string })?.name !== "AbortError") say("Could not share"); }
  };
  const starred = !!spotId && stars.includes(spotId);

  return (
    <div className="sp-top nesurf-glass">
      <Link href={spotId ? `/?spot=${encodeURIComponent(spotId)}` : "/?map=1"} className="nesurf-glass-btn sp-back" aria-label="Back to the map">
        <span aria-hidden="true" style={{ display: "inline" }}>←</span><span>Map</span>
      </Link>
      <Link className="nesurf-brand" href="/" prefetch={false} aria-label="Back to my feed">
        <span className="nesurf-brand-mark"><LogoMark size={22} title="Nor’easter" /></span>
        <span className="nesurf-brand-name">My feed</span>
      </Link>
      {spotId && (
        <div className="sp-actions">
          {cams > 0 && <CamMark count={cams} name={spotName?.split(" (")[0] ?? "this break"} href={`/?spot=${encodeURIComponent(spotId)}&cams=1`} className="sp-cam" />}
          <button type="button" className="nesurf-glass-btn sp-icon hit44" aria-pressed={starred} aria-label={starred ? "Remove from starred breaks" : "Star this break"} title={starred ? "Starred" : "Star"} onClick={() => toggleStar(spotId)}>
            <svg viewBox="0 0 24 24" aria-hidden="true" fill={starred ? "currentColor" : "none"} stroke="currentColor" strokeWidth={2} strokeLinejoin="round">
              <path d="M12 2.8 L14.9 8.9 L21.5 9.7 L16.7 14.3 L18 21 L12 17.7 L6 21 L7.3 14.3 L2.5 9.7 L9.1 8.9 Z" />
            </svg>
          </button>
          <button type="button" className="nesurf-glass-btn sp-icon hit44" aria-label="Share this forecast" title="Share" onClick={share}>
            <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 3v12" /><path d="M8 7l4-4 4 4" /><path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7" />
            </svg>
          </button>
          <div className="sp-seg" role="group" aria-label="Height unit">
            <button type="button" className="sp-seg-btn hit44-seg" aria-pressed={unit === "ft"} onClick={() => setUnit("ft")}>ft</button>
            <button type="button" className="sp-seg-btn hit44-seg" aria-pressed={unit === "m"} onClick={() => setUnit("m")}>m</button>
          </div>
        </div>
      )}
      <div className="sp-toast nesurf-glass" role="status" aria-live="polite" data-show={toast ? "" : undefined}>{toast}</div>
    </div>
  );
}
