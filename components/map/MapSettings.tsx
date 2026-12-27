"use client";

import { FACES } from "@/lib/faces";
import { LAYOUTS, setStartingView, type MapLayout } from "@/lib/mapViews";
import { useMapPreferences } from "./useMapViews";
import "./map-settings.css";

const modes = { surf: "Surf", snow: "Snow", weather: "Weather & radar" };
export const layoutLabel: Record<MapLayout, string> = { expand: "Readings", focus: "Map only", profile: "Cross section" };

export default function MapSettings() {
  const { prefs, save, reset, temporary } = useMapPreferences();
  return <section className="ne-map-settings" aria-label="Map settings">
    <div className="ne-settings-title"><h3>Map</h3><button type="button" onClick={reset}>Reset map defaults</button></div>
    <p>Choose a starting view on this device. Surf opens over the seafloor in 3D. Snow opens over the selected mountain.</p>
    {FACES.map(face => {
      const first = prefs.defaults[face];
      const last = prefs.last[face];
      return <div key={face} className="ne-map-default" role="group" aria-label={modes[face] + " starting view"}>
        <div><strong>{modes[face]}</strong>
          <div className="ne-map-choices">{[false, true].map(on =>
            <button type="button" key={String(on)} aria-pressed={first.tilted === on}
              onClick={() => save(setStartingView(prefs, face, { tilted: on }))}>{on ? "3D" : "2D"}</button>)}</div>
        </div>
        {face === "weather" && <div className="ne-map-choices">{LAYOUTS.map(layout =>
          <button key={layout} type="button" aria-pressed={first.layout === layout}
            onClick={() => save(setStartingView(prefs, face, { layout }))}>{layoutLabel[layout]}</button>)}</div>}
        {last && ((face === "weather" && last.layout !== first.layout) || last.tilted !== first.tilted) &&
          <small>Reopens in {face === "weather" ? layoutLabel[last.layout]+" · " : ""}{last.tilted ? "3D" : "2D"}</small>}
      </div>;
    })}
    <button type="button" role="switch" aria-checked={prefs.remember} className="ne-map-memory"
      onClick={() => save({ ...prefs, remember: !prefs.remember, last: {} })}>Remember last view<span /></button>
    <p>{temporary ? "Device storage is unavailable. Changes apply to this session only." :
      "Remember the last 2D or 3D view for each map. Location and time follow the feed."}</p>
  </section>;
}
