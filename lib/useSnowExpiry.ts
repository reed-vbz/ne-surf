import { useCallback, useSyncExternalStore } from "react";

// Measure from the model origin, never from the user's playback cursor or download time.
export const MAX_SNOW_AGE = 18 * 60 * 60 * 1000;
export function snowExpired(origin: string | undefined, now: number) {
  if (!origin) return false;
  const start = Date.parse(origin);
  return !Number.isFinite(start) || now - start >= MAX_SNOW_AGE;
}

export function useSnowExpiry(origin?: string) {
  const subscribe = useCallback((notify: () => void) => {
    if (!origin) return () => {};
    const remaining = Date.parse(origin) + MAX_SNOW_AGE - Date.now();
    const timer = remaining > 0 ? setTimeout(notify, remaining + 1) : undefined;
    document.addEventListener("visibilitychange", notify);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", notify);
    };
  }, [origin]);
  return useSyncExternalStore(subscribe, () => snowExpired(origin, Date.now()), () => false);
}
