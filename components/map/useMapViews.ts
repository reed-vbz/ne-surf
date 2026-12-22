"use client";

import { useMemo, useState, useSyncExternalStore } from "react";
import { platform } from "@/lib/platform";
import type { Face } from "@/lib/faces";
import { readViews, rememberView, startingView, type MapView, type MapViews } from "@/lib/mapViews";

const key = "ne-map-views-v1";
let temporary: string | undefined;
let resetToken = 0;
const resetSnapshot = () => resetToken;
const zero = () => 0;
const listeners = new Set<() => void>();
function subscribe(fn: () => void) {
  listeners.add(fn);
  const stop = platform.preferences.onExternalChange(key, () => { temporary = undefined; fn(); });
  return () => { stop(); listeners.delete(fn); };
}
const snapshot = () => temporary ?? platform.preferences.get(key) ?? null;
function save(p: MapViews) {
  const json = JSON.stringify(p);
  temporary = platform.preferences.set(key, json) ? undefined : json;
  for (const fn of listeners) fn();
}

function reset() {
  resetToken++;
  save(readViews(null));
}

export function useMapPreferences() {
  const raw = useSyncExternalStore(subscribe, snapshot, () => null);
  const prefs = useMemo(() => readViews(raw), [raw]);
  return { prefs, save, reset, temporary: temporary !== undefined };
}

// Transient gestures survive a settings dialog. On a change of mode the saved
// choice wins. The last view can override it only with explicit opt-in.
export function useMapViews(face: Face) {
  const { prefs } = useMapPreferences();
  const first = startingView(prefs, face);
  const resetVersion = useSyncExternalStore(subscribe, resetSnapshot, zero);
  const signature = [face, first.layout, first.tilted, prefs.remember, resetVersion].join("-");
  const [local, setLocal] = useState({ face, signature, view: first });
  const changed = local.face !== face || local.signature !== signature;
  if (changed) setLocal({ face, signature, view: first });
  const view = changed || prefs.remember ? first : local.view;
  const change = (patch: Partial<MapView>) => {
    const next = { ...view, ...patch };
    if (prefs.remember) save(rememberView(prefs, face, next));
    else setLocal({ face, signature, view: next });
  };
  return { view, change };
}
