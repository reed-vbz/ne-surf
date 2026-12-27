"use client";
import { useEffect, useRef, useState } from "react";
import bathyJson from "@/data/bathymetry.json";
import {
  CACHE_BASE, resolveDataSource, validGrid, fresh, loadJson, acceptEcmwf,
  loadCalibration, loadEcmwfSpots, loadHrrrIndex, loadHrrrSpots, loadNdbc, loadTideStation, loadTidesIndex, loadWw3Index, loadWw3Spots,
  type Bathymetry, type EcmwfSpots, type HrrrIndex, type HrrrSpots, type NdbcLatest, type TideStation, type Ww3Index, type Ww3Spots,
} from "./cache";
import { currentWaves, olderWaves, usableSurf } from "./surfValidity";
import { watchLiveSnow } from "./useSnowExpiry";
import { taperKey } from "./conditions";
import type { ForecastData } from "./forecast";
export const BATHY = bathyJson as unknown as Bathymetry;
export interface RefreshStatus {state:string;checked_at:string;last_success:string|null;error?:string}
export interface LoadedData extends ForecastData {
  refreshStatus:RefreshStatus|null;
  tidesPending?: boolean;
  ww3: { index: Ww3Index; spots: Ww3Spots } | null;
  hrrr: { index: HrrrIndex; spots: HrrrSpots } | null;
  ecmwf: EcmwfSpots | null;
  ndbc: NdbcLatest | null; error: string | null; loading: boolean;
  base: string; revision: string; stale: boolean; checkedAt: number;
}
export function useForecastData(enabled = true, preferredTide?: string): LoadedData {
  const [state, setState] = useState<LoadedData>({ refreshStatus:null, tidesPending:true, ww3: null, hrrr: null, ecmwf: null, tides: {}, cal: null, bathy: BATHY, ndbc: null, error: null, loading: true, base: CACHE_BASE, revision: "unversioned", stale: true, checkedAt: 0 });
  const tidesSig = useRef("");
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    const refresh = async () => {
      if (!live || document.hidden) return;
      try {
        const source = await resolveDataSource();
        // Don't start wave, wind or tide downloads for a report that closed
        // while the manifest was in flight. Visibility changes trigger a retry.
        if (!live || document.hidden) return;
        const auxiliaryBase=source.base.startsWith(`${CACHE_BASE}/runs/`)?CACHE_BASE:source.base;
        // ECMWF is optional and read from the SAME immutable run folder as ww3 (a missing file = GFS-Wave only)
        const core = Promise.all([loadWw3Index(source.base), loadWw3Spots(source.base), loadEcmwfSpots(source.base)]);
        const extras = Promise.all([loadHrrrIndex(source.base), loadHrrrSpots(source.base), loadCalibration(auxiliaryBase)]);
        // The health receipt and buoy display don't decide the featured hour.
        const observations = Promise.all([
          loadNdbc(auxiliaryBase), loadJson<RefreshStatus>(CACHE_BASE + "/refresh-status.json"),
        ]).then(([ndbc, refreshStatus]) => {
          if (!live) return;
          setState(prev => {
            const same = prev.ndbc?.generated_at === ndbc?.generated_at;
            if (same && prev.refreshStatus?.checked_at === refreshStatus?.checked_at) return prev;
            return { ...prev, refreshStatus, ndbc: same ? prev.ndbc : ndbc };
          });
        });
        // Let a fast batch arrive together, but never hold the coast hostage to a single slow station.
        // A direct report knows its station. Start it alongside the tide index
        // on first load. Only the validated index below can publish its data.
        const firstTide = preferredTide && !tidesSig.current
          ? loadTideStation(preferredTide, auxiliaryBase) : null;
        const stations = loadTidesIndex(auxiliaryBase).then(async ti => {
          if (!live || !ti?.stations.length) return;
          const sig = [ti.generated_at, ...ti.stations.map(st => st.id)].join("|");
          if (sig === tidesSig.current) return;
          const tides: Record<string,TideStation> = {};
          let flushTimer: ReturnType<typeof setTimeout> | undefined;
          const flush = () => {
            flushTimer = undefined;
            if (!live) return;
            const snapshot = {...tides};
            const complete = Object.keys(snapshot).length === ti.stations.length;
            if (complete) tidesSig.current = sig;
            setState(prev => ({...prev, tidesPending: !complete && prev.tidesPending, tides: complete ? snapshot : {...prev.tides, ...snapshot}}));
          };
          await Promise.all(ti.stations.map(async st => {
            const v = await (st.id === preferredTide && firstTide ? firstTide : loadTideStation(st.id, auxiliaryBase));
            if (!live || !v || !Array.isArray(v.hilo) || !Array.isArray(v.series)) return;
            tides[st.id] = v;
            if (st.id === preferredTide) {
              clearTimeout(flushTimer);
              flush();
            } else flushTimer ??= setTimeout(flush, 100);
          }));
          if (flushTimer) { clearTimeout(flushTimer); flush(); }
        }).finally(() => {
          // Missing stations or index must not keep day picks loading forever.
          if (live) setState(prev => prev.tidesPending ? { ...prev, tidesPending: false } : prev);
        });
        const [wi,ws,es] = await core;
        if (!live) return;
        if (!validGrid(wi) || !ws || ws.cycle !== wi.cycle || !Array.isArray(ws.spots)) {
          setState(s => ({...s,loading:false,stale:true,checkedAt:Date.now(),error:"Forecast unavailable. Retrying shortly."}));
          await Promise.all([stations, observations]);
          return;
        }
        if (!currentWaves(wi)) {
          setState(s => usableSurf({ ...s, loading: false, error: "Wave update delayed. Retrying shortly." }, Date.now()));
          await Promise.all([stations, observations]);
          return;
        }
        const ecmwf = acceptEcmwf(es, wi.cycle);
        const early = setTimeout(() => {
          if (live) setState(prev => prev.ww3 ? prev : ({...prev, ...source, ww3:{index:wi,spots:ws}, ecmwf,
            loading:true, checkedAt:Date.now(), stale:!fresh(wi.cycle,18) || !fresh(wi.generated_at,12), error:null}));
        }, 80);
        const [hi,hs,cal] = await extras;
        clearTimeout(early);
        if (!live) return;
        const hrrr = validGrid(hi) && fresh(hi.cycle, 8) && hs?.cycle === hi.cycle && Array.isArray(hs.spots) ? { index: hi, spots: hs } : null;
        // a stale file is dropped here (not only inside calibrationFor) so the forecasts recompute without it; a buoy going quiet
        // inside a kept file changes taperKey(cal, checkedAt), which memoised forecasts must list in their deps (app/page.tsx)
        const calNow = cal?.cycle === wi.cycle && fresh(cal.generated_at, 12) ? cal : null;
        // The minute check re-reads the same files as new objects. Keep the previous ones when nothing changed (a published
        // run is immutable per revision), so every spot forecast is not recomputed and the map does not rebuild its swell
        // flow once a minute (a 150-260 ms hitch in the animation).
        setState((prev) => {
          if (olderWaves(prev.ww3?.index, wi)) return usableSurf(prev, Date.now());
          const sameRun = !!prev.ww3 && prev.revision === source.revision && prev.base === source.base && prev.ww3.index.cycle === wi.cycle;
          return { refreshStatus: prev.refreshStatus, ww3: sameRun ? prev.ww3 : { index: wi, spots: ws },
            // wind can be republished inside a run (newer HRRR cycle, or a corrected rebuild): compare generated_at too
            hrrr: sameRun && prev.hrrr && hrrr && prev.hrrr.index.cycle === hrrr.index.cycle && prev.hrrr.index.generated_at === hrrr.index.generated_at ? prev.hrrr : hrrr,
            // ECMWF is swapped in place inside a run (newer settled run): compare cycle and generated_at; a failed read of a file
            // this run already served keeps it, so spot heights do not flip to GFS-only and back for one minute
            ecmwf: sameRun && prev.ecmwf && (es === null || (ecmwf && prev.ecmwf.cycle === ecmwf.cycle && prev.ecmwf.generated_at === ecmwf.generated_at)) ? prev.ecmwf : ecmwf,
            tides: prev.tides, tidesPending: prev.tidesPending,
            // calibrate rewrites the file every 10 min, mostly with the same factors: keep the previous object while it is younger
            // than 11 h and nothing the forecast uses changed (taperKey, judged now), so the spot forecasts are not all recomputed each time
            cal: calNow && prev.cal && prev.cal.cycle === calNow.cycle && (prev.cal.generated_at === calNow.generated_at || (fresh(prev.cal.generated_at, 11) && taperKey(prev.cal) === taperKey(calNow))) ? prev.cal : calNow,
            ndbc: prev.ndbc,
            bathy: BATHY, error: null, loading: false,
            ...source, stale: !fresh(wi.cycle, 18) || !fresh(wi.generated_at, 12), checkedAt: Date.now() };
        });
        await Promise.all([stations, observations]);
      } catch { if (live) setState((s) => ({ ...s, error: "Forecast refresh failed. Retrying shortly.", loading: false, stale: true })); }
    };
    const unwatch = watchLiveSnow(refresh, 60_000);
    return () => {
      live = false;
      unwatch();
    };
  }, [enabled, preferredTide]);

  // Keep expiring any retained surf snapshot, even while the viewer
  // studies a mountain and coastal downloads are suspended.
  useEffect(() => {
    const expire = () => setState(s => usableSurf(s, Date.now()));
    const timer = setInterval(expire, 15_000);
    document.addEventListener("visibilitychange", expire);
    window.addEventListener("pageshow", expire);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", expire);
      window.removeEventListener("pageshow", expire);
    };
  }, []);
  return state;
}
export function hoursAgo(iso: string | undefined): number | null {
  if (!iso) return null;
  const age = (Date.now() - Date.parse(iso)) / 3_600_000;
  return Number.isFinite(age) ? age : null;
}
