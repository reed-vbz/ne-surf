"use client";

import { useState, useEffect } from "react";
import { readSnowPublication, type Snapshot } from "@/lib/snowPublication";
import { useSnowExpiry, watchLiveSnow } from "@/lib/useSnowExpiry";

// Keep one validated revision in memory across feed/map transitions. The
// manifest is still rechecked, and useSnowExpiry gates every render on age.
let latest: Snapshot | null = null;
function newer(prev: Snapshot | null, next: Snapshot) {
  if (!prev) return next;
  if (prev.cycle !== next.cycle) return Date.parse(prev.cycle) > Date.parse(next.cycle) ? prev : next;
  return Date.parse(prev.index.built_at) > Date.parse(next.index.built_at) ? prev : next;
}

// Start the first publication while the map bundle and catalogue arrive.
// Ownership passes to the map when it mounts. Navigating away earlier
// cancels the unused transfer. A failed preload never blocks a normal read.
let opening: { controller: AbortController; result: Promise<Snapshot> } | null = null;
let readers = 0;
export function primeSnow() {
  if (latest || opening || readers || document.hidden) return;
  const controller = new AbortController();
  const job = { controller, result: readSnowPublication(controller.signal) };
  opening = job;
  const discard = () => {
    if (opening === job) {
      opening = null;
      controller.abort();
    }
  };
  void job.result.catch(discard);
  return discard;
}

export function useSnowPoints(on: boolean, checkRun = "", retry = 0) {
  const [snapshot, set] = useState<Snapshot | null>(() => on ? latest : null),
    [failed, fail] = useState(false),
    [checked, setChecked] = useState("");
  useEffect(() => {
    if (!on) return;
    readers++;
    const job = opening;
    let force = (!!checkRun && checkRun === latest?.index.run) || retry > 0;
    opening = null;
    const c = job?.controller ?? new AbortController();
    let initial = job?.result;
    const load = async () => {
      try {
        const request = initial ?? readSnowPublication(c.signal, latest, force);
        force = false;
        initial = undefined;
        const result = await request;
        if (c.signal.aborted) return;
        latest = newer(latest, result);
        set(latest);
        fail(false);
      } catch {
        if (!c.signal.aborted) fail(true);
      } finally {
        if (checkRun && !c.signal.aborted) setChecked(checkRun);
      }
    };
    const unwatch = watchLiveSnow(load, 300000);
    return () => {
      readers--;
      unwatch();
      c.abort();
    };
  }, [on, checkRun, retry]);
  const expired = useSnowExpiry(snapshot?.cycle);
  return { snow: expired ? null : snapshot?.points ?? null, failed: expired || failed, expired, checked,
    index: expired ? null : snapshot?.index ?? null, indexUrl: expired ? null : snapshot?.url ?? null };
}
