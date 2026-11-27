"use client";
/** Live ocean buoys from /api/buoys (NDBC + CDIP + NERACOOS, merged server-side). Re-read every 5 min while visible. */
import { useEffect, useState } from "react";
import type { LiveBuoys } from "./liveBuoys/fetch";

export function useLiveBuoys(): LiveBuoys | null {
  const [value, setValue] = useState<LiveBuoys | null>(null);
  useEffect(() => {
    let live = true;
    const load = async () => {
      if (document.hidden) return;
      try {
        const r = await fetch("/api/buoys", { cache: "no-cache" });
        if (!r.ok) throw Error(String(r.status));
        const j = (await r.json()) as LiveBuoys;
        if (!live || !Array.isArray(j.stations)) return;
        // same answer (the route caches 5 min): keep the object so nothing downstream rebuilds
        setValue((prev) => (prev && prev.generated_at === j.generated_at ? prev : j));
      } catch { /* keep the last good answer; the page falls back to the cached NDBC snapshot when there is none */ }
    };
    void load();
    const id = setInterval(load, 5 * 60_000);
    document.addEventListener("visibilitychange", load);
    return () => { live = false; clearInterval(id); document.removeEventListener("visibilitychange", load); };
  }, []);
  return value;
}

/** Great-circle distance in km. */
export function kmBetween(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const r = Math.PI / 180, dLat = (b.lat - a.lat) * r, dLon = (b.lon - a.lon) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}
