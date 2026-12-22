"use client";
/**
 * The drawn swell flow for the active hour: the offshore train grid (built here, cheap) refracted near shore in a worker.
 * While refraction is pending, use the current grid's direction. Never
 * show a previous hour's arrows over a new forecast or a disabled layer.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { SwellGrid } from "@/lib/swellChart";
import { buildTrainGrid, flowSampler, type DepthRaster, type FlowPoint, type RegionalWaves } from "./swellFlow";
import type { FlowRequest, FlowResponse } from "./swellFlow.worker";

export const FLOW_BOUNDS: [number, number, number, number] = [-78, 35, -55, 50];   // the map's maxBounds

export function useSwellFlow(enabled: boolean, regional: RegionalWaves | null, chart: SwellGrid | null, fine: DepthRaster | null, coarse: DepthRaster | null) {
  const train = useMemo(() => (enabled && (regional || chart) ? buildTrainGrid(regional, chart, FLOW_BOUNDS, 0.1) : null), [enabled, regional, chart]);
  const [ready, setReady] = useState<{ train: typeof train; at: (lon: number, lat: number) => FlowPoint | null; ms: number } | null>(null);
  const seq = useRef(0);
  const workerRef = useRef<Worker | null>(null);
  const busyRef = useRef(false);
  useEffect(() => () => { workerRef.current?.terminate(); workerRef.current = null; busyRef.current = false; }, []);
  useEffect(() => {
    if (!train) {
      workerRef.current?.terminate();
      workerRef.current=null;busyRef.current=false;
      return;
    }
    if (busyRef.current && workerRef.current) { workerRef.current.terminate(); workerRef.current = null; busyRef.current = false; }
    const w = workerRef.current ?? (workerRef.current = new Worker(new URL("./swellFlow.worker.ts", import.meta.url), { type: "module" }));
    const id = ++seq.current;
    busyRef.current = true;
    let live = true;
    const onMessage = (e: MessageEvent<FlowResponse>) => {
      if (e.data.id === id) busyRef.current = false;
      if (!live || e.data.id !== id) return;
      // on a worker error keep the forecast's own direction rather than nothing
      setReady({ train, at: flowSampler(train, fine, coarse, e.data.fine, e.data.coarse), ms: e.data.ms });
    };
    const onError = () => {
      busyRef.current = false;
      if (workerRef.current === w) { w.terminate(); workerRef.current = null; }
      if (live) setReady({ train, at: flowSampler(train, fine, coarse, null, null), ms: 0 });
    };
    w.addEventListener("message", onMessage);
    w.addEventListener("error", onError);
    const req: FlowRequest = { id, train, fine, coarse };
    w.postMessage(req);
    return () => { live = false; w.removeEventListener("message", onMessage); w.removeEventListener("error", onError); };
  }, [train, fine, coarse]);
  return useMemo(() => train ? (ready?.train === train ? ready :
    {train,at:flowSampler(train,fine,coarse,null,null),ms:0}) : null,[train,ready,fine,coarse]);
}
