"use client";

import { useState, useEffect } from "react";
import { timeoutSignal } from "@/lib/abort";
import { useSnowExpiry, watchLiveSnow } from "@/lib/useSnowExpiry";
import {
  parseSnowManifest,
  parseSnowIndex,
  parseSnowPoints,
  resolveSnowUrl,
  SNOW_ROOT,
  type SnowPoints,
  type SnowIndex,
} from "@/lib/snow";

async function json(url: string, signal: AbortSignal, immutable = false) {
  const r = await fetch(url, { signal: timeoutSignal(15000, signal), cache: immutable ? "default" : "no-cache" });
  if (!r.ok) throw Error("Missing forecast");
  return r.json();
}
type Snapshot = { points: SnowPoints; cycle: string; index: SnowIndex; url: string };
// Keep one validated revision in memory across feed/map transitions. The
// manifest is still rechecked, and useSnowExpiry gates every render on age.
let latest: Snapshot | null = null;
function newer(prev: Snapshot | null, next: Snapshot) {
  if (!prev) return next;
  if (prev.cycle !== next.cycle) return Date.parse(prev.cycle) > Date.parse(next.cycle) ? prev : next;
  return Date.parse(prev.index.built_at) > Date.parse(next.index.built_at) ? prev : next;
}

async function readPublication(signal: AbortSignal) {
  const path = SNOW_ROOT + "/manifest.json";
  const manifest = parseSnowManifest(await json(path, signal));
  if (latest?.index.run === manifest.revision) return latest;
  const url = resolveSnowUrl(path, manifest.index);
  // The versioned index contract fixes the sibling name to points.json.
  // Overlap both transfers, then validate them together before committing.
  const [rawIndex, data] = await Promise.all([
    json(url, signal, true),
    json(resolveSnowUrl(url, "points.json"), signal, true),
  ]);
  const index = parseSnowIndex(rawIndex, manifest);
  const points = parseSnowPoints(data, index);
  return { points, cycle: manifest.nbm_cycle, index, url };
}

// Start the first publication while the map bundle and catalogue arrive.
// Ownership passes to the map when it mounts. Navigating away earlier
// cancels the unused transfer. A failed preload never blocks a normal read.
let opening: { controller: AbortController; result: Promise<Snapshot> } | null = null;
let readers = 0;
export function primeSnow() {
  if (latest || opening || readers || document.hidden) return;
  const controller = new AbortController();
  const job = { controller, result: readPublication(controller.signal) };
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

export function useSnowPoints(on: boolean) {
  const [snapshot, set] = useState<Snapshot | null>(() => on ? latest : null),
    [failed, fail] = useState(false);
  useEffect(() => {
    if (!on) return;
    readers++;
    const job = opening;
    opening = null;
    const c = job?.controller ?? new AbortController();
    let initial = job?.result;
    const load = async () => {
      try {
        const request = initial ?? readPublication(c.signal);
        initial = undefined;
        const result = await request;
        if (c.signal.aborted) return;
        latest = newer(latest, result);
        set(latest);
        fail(false);
      } catch {
        if (!c.signal.aborted) fail(true);
      }
    };
    const unwatch = watchLiveSnow(load, 300000);
    return () => {
      readers--;
      unwatch();
      c.abort();
    };
  }, [on]);
  const expired = useSnowExpiry(snapshot?.cycle);
  return { snow: expired ? null : snapshot?.points ?? null, failed: expired || failed, expired,
    index: expired ? null : snapshot?.index ?? null, indexUrl: expired ? null : snapshot?.url ?? null };
}
