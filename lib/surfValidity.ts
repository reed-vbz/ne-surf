import { fresh, type Ww3Index } from "./forecastInputs";
import type { LoadedData } from "./useForecastData";

// A daylight recommendation uses wind and the break's tide as well as
// waves. Don't rank an incomplete first pass or wait on unrelated stations.
// A settled but missing tide remains a supported, labelled fallback.
export function surfInputsPending(data: LoadedData, station: string) {
  return data.loading || (!!data.ww3 && !!data.tidesPending && !data.tides[station]);
}

export function currentWaves(index: Pick<Ww3Index, "cycle" | "generated_at">, now = Date.now()) {
  return fresh(index.cycle, 18, now) && fresh(index.generated_at, 12, now);
}

export function olderWaves(current: Ww3Index | undefined, candidate: Ww3Index) {
  if (!current) return false;
  const dt = Date.parse(candidate.cycle) - Date.parse(current.cycle);
  return dt < 0 || (dt === 0 && Date.parse(candidate.generated_at) < Date.parse(current.generated_at));
}

// Runs may stay mounted overnight, including offline. Expire on the clock
// even if a failed network request never delivers a replacement manifest.
export function usableSurf(data: LoadedData, now: number): LoadedData {
  if (data.ww3 && !currentWaves(data.ww3.index, now)) {
    return { ...data, ww3: null, cal: null, hrrr: null, ecmwf: null, stale: true,
      error: "Wave update delayed. Waiting for a fresh forecast.", loading: false, checkedAt: now };
  }
  const hrrr = data.hrrr && fresh(data.hrrr.index.cycle, 8, now) ? data.hrrr : null;
  const cal = data.cal && fresh(data.cal.generated_at, 12, now) ? data.cal : null;
  if (cal === data.cal && hrrr === data.hrrr) return data;
  return { ...data, hrrr, cal, checkedAt: now };
}
