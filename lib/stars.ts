"use client";
/** Starred breaks (favourites): spot ids in localStorage, shared across the app through one event. */
import { useSyncExternalStore } from "react";

const KEY = "ne-surf-stars", EVENT = "ne-surf-stars";
let cache: { raw: string | null; ids: string[] } = { raw: null, ids: [] };
export function readStars(): string[] {
  let raw: string | null = null;
  try { raw = localStorage.getItem(KEY); } catch { raw = null; }
  if (raw === cache.raw) return cache.ids;   // a stable array while nothing changed (useSyncExternalStore compares by identity)
  let ids: string[] = [];
  try { const v = raw ? JSON.parse(raw) : []; ids = Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []; } catch { ids = []; }
  cache = { raw, ids };
  return ids;
}
export function toggleStar(id: string) {
  const cur = readStars();
  const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id];
  writeStars(next);
}
export function moveStar(id:string, direction: -1 | 1) {
  const next = readStars().slice();
  const i = next.indexOf(id), j = i + direction;
  if (i < 0 || j < 0 || j >= next.length) return;
  [next[i],next[j]] = [next[j],next[i]];
  writeStars(next);
}
function writeStars(next:string[]) {
  try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* per-viewer convenience only */ }
  window.dispatchEvent(new Event(EVENT));
}
const EMPTY: string[] = [];
const subscribe = (cb: () => void) => { window.addEventListener(EVENT, cb); window.addEventListener("storage", cb); return () => { window.removeEventListener(EVENT, cb); window.removeEventListener("storage", cb); }; };
export const useStars = (): string[] => useSyncExternalStore(subscribe, readStars, () => EMPTY);
