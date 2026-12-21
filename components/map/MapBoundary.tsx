"use client";
/**
 * The map's error boundary (next/error catchError). When the map cannot start or crashes (WebGL 2 turned off or unsupported,
 * a lost GPU, a bug), the page keeps its forecast cards and says so where the map was, with a retry, instead of going blank.
 */
import { useEffect } from "react";
import { catchError, type ErrorInfo } from "next/error";

function MapFailed(_props: Record<string, unknown>, { error, retry }: ErrorInfo) {
  useEffect(() => { window.dispatchEvent(new Event("noreast-chart-failed")); }, []);
  const gpu = /webgl|context|gpu/i.test(error instanceof Error ? error.message : String(error));
  return <div className="nesurf-map-failed" role="alert">
    <div className="nesurf-map-failed-card nesurf-glass">
      <b>The map could not start</b>
      <span>{gpu
        ? "It needs WebGL 2, which this browser has turned off or does not support. Try another browser, or turn on hardware acceleration in this one's settings."
        : "Something went wrong while drawing it. The forecast above still works."}</span>
      <button type="button" className="nesurf-glass-btn" onClick={() => retry()}>Try again</button>
    </div>
  </div>;
}

export default catchError(MapFailed);
