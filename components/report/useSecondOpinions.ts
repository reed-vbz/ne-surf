"use client";
/** NWPS nearshore and GEFS spread for the report, read once per data base and cycle. They sit at the cache root, not in a run
 *  folder, so a versioned run base reads them from the root (as useForecastData does for its other auxiliary files). */
import { useEffect, useState } from "react";
import { CACHE_BASE } from "@/lib/cache";
import { loadSecondOpinions, type SecondOpinions } from "@/lib/secondOpinions";

const cache = new Map<string, Promise<SecondOpinions>>();

export function useSecondOpinions(base: string | null | undefined, cycle: string | null | undefined): SecondOpinions | null {
  const [v, setV] = useState<SecondOpinions | null>(null);
  useEffect(() => {
    if (!base) return;
    const root = base.startsWith(`${CACHE_BASE}/runs/`) ? CACHE_BASE : base;
    const key = `${root}|${cycle ?? ""}`;
    let p = cache.get(key);
    if (!p) { p = loadSecondOpinions(root).catch(() => ({ nwps: null, gefs: null })); cache.set(key, p); }
    let live = true;
    p.then((x) => { if (live) setV(x); });
    return () => { live = false; };
  }, [base, cycle]);
  return v;
}
