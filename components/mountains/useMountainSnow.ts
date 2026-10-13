"use client";
/** One mountain's snow data for the map's mountain panel: the run (index + the mountain's point series) and its past 7 days,
 *  loaded the way the mountain page loads them (mountainLoad.ts); `id` null = nothing loads. */
import { useEffect, useState } from "react";
import { LOADING, errMsg, loadPast, loadRun, type Load, type Run } from "./mountainLoad";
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
    loadRun(id, ac.signal).then(
      (r) => setRun({ state: "ok", data: r }),
      (e) => { if (!ac.signal.aborted) setRun(e instanceof Error && e.message === "404" ? { state: "missing" } : { state: "error", message: errMsg(e, "Snow forecast unavailable") }); },
    );
    loadPast(id, ac.signal).then(
      (p) => setPast({ state: "ok", data: p }),
      (e) => { if (!ac.signal.aborted) setPast(e instanceof Error && e.message === "404" ? { state: "missing" } : { state: "error", message: errMsg(e, "Past days unavailable") }); },
    );
    return () => ac.abort();
  }, [id]);
  return { run, past };
}
