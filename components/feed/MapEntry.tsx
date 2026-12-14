"use client";
import { useEffect, useState, type CSSProperties } from "react";
import { PositionMap } from "./MapInset";
import { FACE_WORD, type Face } from "@/lib/faces";
import { dayWord, hourWord } from "@/lib/report";
import type { Place } from "./model";
import ForecastNav from "./ForecastNav";
import Icon from "./Icon";

export interface Launch {
  place: Place;
  places: Place[];
  mode: Face;
  time: number;
  from?: DOMRect;
  scroll: number;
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
  const [started] = useState(() => performance.now());

  useEffect(() => {
    // On slow connections the map's own controls, fallback and retry must
    // always be accessible, even if the tile worker never returns a mask.
    let fade = 0;
    const ready = () => {
      window.clearTimeout(fade);
      const duration = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 310;
      fade = window.setTimeout(() => setLeaving(true), Math.max(0, duration - performance.now() + started));
    };
    const failed = () => close();
    window.addEventListener("noreast-chart-ready", ready);
    window.addEventListener("noreast-chart-failed", failed);
    window.addEventListener("popstate", failed);
    if (document.querySelector("[data-chart-ready]")) ready();
    const timeout = window.setTimeout(ready, 4200);
    return () => {
      clearTimeout(timeout);
      clearTimeout(fade);
      window.removeEventListener("popstate", failed);
      window.removeEventListener("noreast-chart-ready", ready);
      window.removeEventListener("noreast-chart-failed", failed);
    };
  }, [close, started]);
  useEffect(() => {
    if (!leaving) return;
    const id = setTimeout(close, 210);
    return () => clearTimeout(id);
  }, [leaving, close]);
  const bounds =
    from && from.top < window.innerHeight && from.bottom > 0
      ? ({
          "--entry-x": from.x + "px",
          "--entry-y": Math.max(0, from.y) + "px",
          "--entry-dx": from.left + from.width / 2 - window.innerWidth / 2 + "px",
          "--entry-dy": from.top + from.height / 2 - window.innerHeight / 2 + "px",
          "--entry-scale": from.width / window.innerWidth,
          "--entry-r": Math.max(0, window.innerWidth - from.right) + "px",
          "--entry-b": Math.max(0, window.innerHeight - from.bottom) + "px",
        } as CSSProperties)
      : undefined;
  return (
    <div className="atlas-entry" data-leaving={leaving || undefined} role="status">
      <div inert aria-hidden="true" className="forecast-home entry-navigation">
        <ForecastNav face={mode} select={() => {}} openFeed={() => {}} />
      </div>
      <div className="forecast-home atlas-sheet" style={bounds}>
        <div className="entry-crop">
          <PositionMap place={place} places={places} />
        </div>
        <div className="entry-name">{place.name}</div>
        <div className="entry-progress">
          <Icon name="layers" /> {FACE_WORD[mode]} · {dayWord(time)} · {hourWord(time)} ET
        </div>
      </div>
    </div>
  );
}
