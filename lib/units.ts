"use client";
/**
 * The viewer's height unit (feet or metres), remembered on this device and shared by every screen through one event, the
 * way the swell-chart palette and the high-contrast switch are. Feet is the default: the forecast is computed and
 * calibrated in feet, and the coast it covers reads surf in feet.
 */
import { platform } from "@/lib/platform";
import { useSyncExternalStore } from "react";

export type Unit = "ft" | "m";
const KEY = "ne-surf-units";
export const readUnit = (): Unit => platform.preferences.get(KEY) === "m" ? "m" : "ft";
export function setUnit(unit: Unit) {
  platform.preferences.set(KEY, unit);
  window.dispatchEvent(new Event(KEY));
}
const subscribe = (cb: () => void) => {
  window.addEventListener(KEY, cb);
  const stop = platform.preferences.onExternalChange(KEY, cb);
  return () => { window.removeEventListener(KEY, cb); stop(); };
};
/** The server renders feet; the viewer's pick applies after hydration. */
export const useUnit = (): Unit => useSyncExternalStore(subscribe, readUnit, () => "ft");
