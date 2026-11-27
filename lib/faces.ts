/**
 * The app's three faces ("C · Three faces, one map", Reed's pick 2026-10-14): Surf, Snow and Weather share one map, one camera,
 * one set of places and one clock; a face only decides which layers start on, what the bar's key shows and what a place sheet
 * leads with. The rail's switches stay independent afterwards (Swell, Snow, Radar and Depth can all be on together, Reed
 * 2026-10-13), so a face is a starting set, never a lock. Pure; app/page.tsx owns the state, MarineMap applies the layers.
 */
export type Face = "surf" | "snow" | "weather";
export const FACES: readonly Face[] = ["surf", "snow", "weather"];
export const FACE_WORD: Record<Face, string> = { surf: "Surf", snow: "Snow", weather: "Weather" };

/** `?face=snow`, else the older `?snow=1` link (still honoured, it is in people's bookmarks), else Surf. */
export function faceFromSearch(q: URLSearchParams | null): Face {
  const f = q?.get("face");
  if (f && (FACES as readonly string[]).includes(f)) return f as Face;
  return q?.get("snow") === "1" ? "snow" : "surf";
}

/** The layers a face starts with: the swell chart for Surf, the mountain snow for Snow, the wind for Weather (temperature is one tap
 *  away on the rail). No face starts the radar: it comes on only when the viewer turns it on (Reed 2026-10-15: "the radar is always
 *  on it needs to only be turned on when clicked"), and a change of face turns it off again with the other layers. */
export function faceLayers(face: Face): { swell: boolean; snow: boolean; radar: boolean; wind: boolean; temp: boolean } {
  return { swell: face === "surf", snow: face === "snow", radar: false, wind: face === "weather", temp: false };
}

/** The forecast side's step on the shared clock: an hour with the snow run on screen (its frames are hourly), else the swell's 3 hours. */
export const HOUR_MS = 3_600_000;
export const forecastStepMs = (snowOn: boolean) => (snowOn ? HOUR_MS : 3 * HOUR_MS);
/** A scrubbed time lands on a whole hour: the snow frames, the spot forecast and the swell steps are all on the hour. */
export const roundHour = (t: number) => Math.round(t / HOUR_MS) * HOUR_MS;
/** the hour a time falls in: a radar scan at 10:36 puts the app's clock on 10 PM, never on a future 11 PM */
export const floorHour = (t: number) => Math.floor(t / HOUR_MS) * HOUR_MS;
/** Play with the swell alone: one 3-hour step every this many ms (each step loads its wave and wind grids first) */
export const SWELL_PLAY_MS = 700;
