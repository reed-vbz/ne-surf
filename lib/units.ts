"use client";
/**
 * The viewer's height unit (feet or metres), remembered in localStorage and shared by every screen through one event, the
 * way the swell-chart palette and the high-contrast switch are. Feet is the default: the forecast is computed and
 * calibrated in feet, and the coast it covers reads surf in feet.
 */
import { useSyncExternalStore } from "react";

export type Unit = "ft" | "m";
const KEY = "ne-surf-units", EVENT = "ne-surf-units";
export const readUnit = (): Unit => { try { return localStorage.getItem(KEY) === "m" ? "m" : "ft"; } catch { return "ft"; } };
export function setUnit(u: Unit) { try { localStorage.setItem(KEY, u); } catch { /* per-viewer convenience only */ } window.dispatchEvent(new Event(EVENT)); }
const subscribe = (cb: () => void) => { window.addEventListener(EVENT, cb); window.addEventListener("storage", cb); return () => { window.removeEventListener(EVENT, cb); window.removeEventListener("storage", cb); }; };
/** The server renders feet; the viewer's pick applies after hydration. */
export const useUnit = (): Unit => useSyncExternalStore(subscribe, readUnit, () => "ft");
