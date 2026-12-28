import { useCallback, useSyncExternalStore } from "react";

// Use NOAA's model cycle. Rebuilding a run resets its accumulation origin, never its age.
export const MAX_SNOW_AGE = 18 * 60 * 60 * 1000;
export const SNOW_DELAYED = "Snow update delayed. Waiting for a fresh forecast.";
export function snowExpired(cycle: string | undefined, now: number) {
  if (cycle === undefined) return false;
  const start = Date.parse(cycle);
  return !Number.isFinite(start) || start > now + 300_000 || now - start >= MAX_SNOW_AGE;
}

/** If a phone reconnects while the old request is failing, poll again once
 * it settles. Coalesce simultaneous wake/online events into one refresh. */
export function watchLiveSnow(load: () => Promise<void>, intervalMs: number) {
  let active = true, busy = false, pending = false;
  const refresh = async () => {
    if (!active || document.hidden) return;
    if (busy) { pending = true; return; }
    busy = true;
    try {
      do {
        pending = false;
        await load();
      } while (pending && active && !document.hidden);
    } finally {
      busy = false;
    }
  };
  // The expiry hook still clears the display on an offline wake. Wait for
  // reconnection to fetch. Never gate the initial load or periodic retries on
  // navigator.onLine, which can be unreliable on some networks.
  const wake = () => { if (globalThis.navigator?.onLine !== false) void refresh(); };
  // The initial pageshow can arrive while the first read is still retrying.
  // Only a page restored from the back/forward cache needs another read.
  const restored = (event: PageTransitionEvent) => { if (event.persisted) wake(); };
  void refresh();
  const timer = setInterval(refresh, intervalMs);
  document.addEventListener("visibilitychange", wake);
  window.addEventListener("online", refresh);
  window.addEventListener("pageshow", restored);
  return () => {
    active = false;
    clearInterval(timer);
    document.removeEventListener("visibilitychange", wake);
    window.removeEventListener("online", refresh);
    window.removeEventListener("pageshow", restored);
  };
}

export function useSnowExpiry(cycle?: string) {
  const subscribe = useCallback((notify: () => void) => {
    if (!cycle) return () => {};
    const remaining = Date.parse(cycle) + MAX_SNOW_AGE - Date.now();
    const timer = remaining > 0 ? setTimeout(notify, remaining + 1) : undefined;
    document.addEventListener("visibilitychange", notify);
    window.addEventListener("pageshow", notify);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", notify);
      window.removeEventListener("pageshow", notify);
    };
  }, [cycle]);
  return useSyncExternalStore(subscribe, () => snowExpired(cycle, Date.now()), () => false);
}
