"use client";
/**
 * The phone sheet's slot for the map's own pieces (D · "A + C", Reed 2026-10-18): the time bar and the radar switch live in
 * MarineMap with the layer state they drive, and on a phone they belong at the foot of the sheet. The sheet registers the
 * element here; MarineMap portals into whatever is registered (nothing while no sheet is up).
 */
import { useSyncExternalStore } from "react";

let slot: HTMLElement | null = null;
const subs = new Set<() => void>();
export const setSheetSlot = (el: HTMLElement | null) => { if (el === slot) return; slot = el; for (const f of subs) f(); };
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
export const useSheetSlot = () => useSyncExternalStore(subscribe, () => slot, () => null);
