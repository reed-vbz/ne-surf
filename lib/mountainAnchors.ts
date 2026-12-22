import type { Mountain } from "./mountains";

// The app and the offline trail builder must use exactly the same terrain frame.
// The legacy 3 km elevation search picked a hill east of McIntyre. Only correct
// that catalogue revision, using the west double chair (OpenSkiMap, Dec 2026).
export function alignMountain(m: Mountain): Mountain {
  if (m.id !== "mcintyre-ski-area-nh" || m.lon !== -71.42075 || m.lat !== 43.00967) return m;
  return {
    ...m, lon: -71.43888, lat: 43.00377,
    summit: [-71.43888, 43.00377, m.summit_m],
    mid: [-71.43942, 43.00438, m.mid_m],
    base: [-71.44092, 43.00602, m.base_m],
  };
}
