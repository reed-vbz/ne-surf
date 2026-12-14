"use client";
/** A page that crashed (app/error.js convention): says so plainly, with a retry and a way home, in the app's own dark glass. */
import Link from "next/link";
import { useEffect } from "react";
import { isChunkError, STALE_EVENT } from "@/lib/appUpdate";

export default function PageError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  // a part of the page that no longer exists on the server (an open tab, a deploy since): the shell reloads onto the new build
  useEffect(() => { console.error(error); if (isChunkError(error)) window.dispatchEvent(new Event(STALE_EVENT)); }, [error]);
  return <main style={{ minHeight: "100dvh", display: "flex", alignItems: "center", justifyContent: "center", padding: 16, background: "#0e2029",
    fontFamily: "'Barlow', system-ui, sans-serif", color: "#d6e8f1" }}>
    <div className="nesurf-glass" role="alert" style={{ maxWidth: 440, padding: "20px 22px", borderRadius: 18, display: "flex", flexDirection: "column", gap: 10 }}>
      <b style={{ fontSize: 17, fontWeight: 800, color: "#f2f7fa" }}>Nor’easter hit a problem</b>
      <span style={{ fontSize: 14, lineHeight: 1.45 }}>This page stopped while loading. Trying again usually fixes it; the forecast data itself is fine.</span>
      <div style={{ display: "flex", gap: 8, marginTop: 4 }}>
        <button type="button" className="nesurf-glass-btn" aria-pressed="true" onClick={() => retry()}>Try again</button>
        <Link className="nesurf-glass-btn" href="/">Back to the map</Link>
      </div>
    </div>
  </main>;
}
