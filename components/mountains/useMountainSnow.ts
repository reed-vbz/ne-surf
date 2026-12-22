"use client";
/** One mountain's snow data for the map's mountain panel: the run (index + the mountain's point series) and its past 7 days,
 *  loaded the way the mountain page loads them (mountainLoad.ts); `id` null = nothing loads. */
import { useEffect, useState } from "react";
import { LOADING, errMsg, loadPast, loadRun, type Load, type Run } from "./mountainLoad";
import { SNOW_DELAYED, useSnowExpiry, watchLiveSnow } from "@/lib/useSnowExpiry";
import type { MountainPast } from "./mountainData";

export interface MountainSnow { run: Load<Run>; past: Load<MountainPast> }

export function useMountainSnow(id: string | null): MountainSnow {
  const [run, setRun] = useState<Load<Run>>(LOADING);
  const [past, setPast] = useState<Load<MountainPast>>(LOADING);
  const [prevId, setPrevId] = useState(id);
  if (id !== prevId) { setPrevId(id); setRun(LOADING); setPast(LOADING); }   // a new mountain: back to loading before its data lands
  useEffect(() => {
    if (!id) return;
    const ac = new AbortController();
    const refresh = async () => {
      try {
        const data = await loadRun(id, ac.signal);
        if (!ac.signal.aborted) setRun(prev => prev.state === "ok" &&
          Date.parse(prev.data.index.inputs.nbm.cycle) > Date.parse(data.index.inputs.nbm.cycle)
          ? prev : { state: "ok", data });
      } catch (e) {
        if (!ac.signal.aborted) setRun(prev => prev.state === "ok" ? prev :
          e instanceof Error && e.message === "404" ? { state: "missing" } :
          { state: "error", message: errMsg(e, "Snow forecast unavailable") });
      }
    };
    const unwatch = watchLiveSnow(refresh, 300000);
    loadPast(id, ac.signal).then(
      (p) => { if (!ac.signal.aborted) setPast({ state: "ok", data: p }); },
      (e) => { if (!ac.signal.aborted) setPast(e instanceof Error && e.message === "404" ? { state: "missing" } : { state: "error", message: errMsg(e, "Past days unavailable") }); },
    );
    return () => {
      unwatch();
      ac.abort();
    };
  }, [id]);
  const expired = useSnowExpiry(run.state === "ok" ? run.data.index.inputs.nbm.cycle : undefined);
  return { run: expired ? { state: "error", message: SNOW_DELAYED } : run, past };
}
