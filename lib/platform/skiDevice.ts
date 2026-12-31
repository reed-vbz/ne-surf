import type { SkiListener } from "./ski";

// One watch per visible recording, acquired only from the Start/Resume button.
// A wake lock is a convenience, never a promise of background location.
export function watchSkiing(listener: SkiListener) {
  if (!window.isSecureContext || !navigator.geolocation) throw Error("GPS needs HTTPS and location access on this device.");
  if (document.hidden) throw Error("Open the recording screen to use GPS.");
  let alive = true;
  let lock: WakeLockSentinel | undefined;
  const pause = () => {
    if (alive) listener.pause("Recording paused while the page was hidden. Resume for a new GPS section.");
  };
  const visibility = () => { if (document.hidden) pause(); };
  const watch = navigator.geolocation.watchPosition(
    (sample) => { if (alive) listener.sample(sample); },
    (error) => {
      if (!alive) return;
      if (error.code === 1) listener.pause("Location access is off. Allow precise location for this site, then try again.");
      else listener.weak("Looking for a GPS signal. Keep this page open with a clear view of the sky.");
    },
    { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 },
  );
  document.addEventListener("visibilitychange", visibility);
  window.addEventListener("pagehide", pause);
  void navigator.wakeLock?.request("screen").then((held) => {
    if (!alive) return held.release();
    lock = held;
    listener.screen(!held.released);
    held.addEventListener("release", () => { if (alive) listener.screen(false); }, { once: true });
  }).catch(() => { if (alive) listener.screen(false); });
  return () => {
    if (!alive) return;
    alive = false;
    navigator.geolocation.clearWatch(watch);
    document.removeEventListener("visibilitychange", visibility);
    window.removeEventListener("pagehide", pause);
    void lock?.release().catch(() => {});
  };
}
