"use client";
/**
 * The drawn swell flow for the active hour: the offshore train grid (built here, cheap) refracted near shore in a worker.
 * Until the worker answers, the previous hour's complete sampler keeps drawing, so trails never snap from unrefracted
 * to refracted mid-view; obsolete work is terminated on every change.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { SwellGrid } from "@/lib/swellChart";
import { buildTrainGrid, flowSampler, type DepthRaster, type FlowPoint, type RegionalWaves } from "./swellFlow";
import type { FlowRequest, FlowResponse } from "./swellFlow.worker";

export const FLOW_BOUNDS: [number, number, number, number] = [-78, 35, -55, 50];   // the map's maxBounds

export function useSwellFlow(enabled: boolean, regional: RegionalWaves | null, chart: SwellGrid | null, fine: DepthRaster | null, coarse: DepthRaster | null) {
  const train = useMemo(() => (enabled && (regional || chart) ? buildTrainGrid(regional, chart, FLOW_BOUNDS, 0.1) : null), [enabled, regional, chart]);
  const [ready, setReady] = useState<{ at: (lon: number, lat: number) => FlowPoint | null; ms: number } | null>(null);
  const seq = useRef(0);
  useEffect(() => {
    if (!train) return;
    const w = new Worker(new URL("./swellFlow.worker.ts", import.meta.url), { type: "module" }), id = ++seq.current;
    let live = true;
    w.onmessage = (e: MessageEvent<FlowResponse>) => {
      if (!live || e.data.id !== id) return;
      // on a worker error keep the forecast's own direction rather than nothing
      setReady({ at: flowSampler(train, fine, coarse, e.data.fine, e.data.coarse), ms: e.data.ms });
      w.terminate();
    };
    w.onerror = () => { if (live) setReady({ at: flowSampler(train, fine, coarse, null, null), ms: 0 }); };
    const req: FlowRequest = { id, train, fine, coarse };
    w.postMessage(req);
    return () => { live = false; w.terminate(); };
  }, [train, fine, coarse]);
  return ready;
}
