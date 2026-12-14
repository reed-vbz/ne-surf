"use client";
import { useEffect, useState, type CSSProperties } from "react";
import { PositionMap } from "./MapInset";
import { FACE_WORD, type Face } from "@/lib/faces";
import { dayWord, hourWord } from "@/lib/report";
import type { Place } from "./model";
import Icon from "./Icon";

export interface Launch {
  place: Place;
  places: Place[];
  mode: Face;
  time: number;
  from?: DOMRect;
}

// Start the two imports in parallel. Do not start a GL context or fetch the
// regional grids on a normal feed visit. Failed speculation can be retried.
export function warmMap() {
  void import("@/app/MapExperience").catch(() => {});
  void import("@/components/map/MarineMap").catch(() => {});
}

export function MapEntry({ launch, close }: { launch: Launch; close: () => void }) {
  const { place, places, time, mode, from } = launch;
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    // On slow connections the map's own controls, fallback and retry must
    // always be accessible, even if the tile worker never returns a mask.
    const ready = () => setLeaving(true);
    const failed = () => close();
    window.addEventListener("noreast-chart-ready", ready);
    window.addEventListener("noreast-chart-failed", failed);
    window.addEventListener("popstate", failed);
    const timeout = window.setTimeout(ready, 4200);
    return () => {
      clearTimeout(timeout);
      window.removeEventListener("popstate", failed);
      window.removeEventListener("noreast-chart-ready", ready);
      window.removeEventListener("noreast-chart-failed", failed);
    };
  }, [close]);
  useEffect(() => {
    if (!leaving) return;
    const id = setTimeout(close, 210);
    return () => clearTimeout(id);
  }, [leaving, close]);
  const bounds = from && from.top >= 0 && from.bottom <= window.innerHeight
    ? { "--entry-x": from.x + "px", "--entry-y": from.y + "px",
      "--entry-r": Math.max(0, window.innerWidth - from.right) + "px",
      "--entry-b": Math.max(0, window.innerHeight - from.bottom) + "px" } as CSSProperties
    : undefined;
  return (
    <div className="atlas-entry" data-leaving={leaving || undefined} role="status">
      <div className="forecast-home atlas-sheet" style={bounds}>
        <PositionMap place={place} places={places} />
        <div className="entry-name">{place.name}</div>
        <div className="entry-progress">
          <Icon name="layers" /> {FACE_WORD[mode]} · {dayWord(time)} · {hourWord(time)} ET
        </div>
      </div>
    </div>
  );
}
