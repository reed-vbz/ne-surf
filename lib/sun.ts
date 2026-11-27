/**
 * Sunrise and sunset (NOAA general solar position equations, ~1-2 min accuracy at New England latitudes). Used to shade
 * night on the hourly graph and to keep a day's "best window" in daylight.
 * https://gml.noaa.gov/grad/solcalc/solareqns.PDF
 */
const RAD = Math.PI / 180;

/** Sunrise/sunset in UTC ms for the civil date `dayKey` (YYYY-MM-DD) at lat/lon (degrees, east positive). */
export function sunTimes(dayKey: string, lat: number, lon: number): { rise: number; set: number } | null {
  const midnight = Date.parse(`${dayKey}T00:00:00Z`);
  if (!Number.isFinite(midnight)) return null;
  const year = Number(dayKey.slice(0, 4)), n = Math.round((midnight - Date.UTC(year, 0, 1)) / 86_400_000) + 1;
  const days = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 366 : 365;
  const g = ((2 * Math.PI) / days) * (n - 1);   // fractional year at noon UTC is close enough for rise/set
  const eqtime = 229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g) - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g));
  const decl = 0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g) + 0.000907 * Math.sin(2 * g) - 0.002697 * Math.cos(3 * g) + 0.00148 * Math.sin(3 * g);
  const cosHa = Math.cos(90.833 * RAD) / (Math.cos(lat * RAD) * Math.cos(decl)) - Math.tan(lat * RAD) * Math.tan(decl);
  if (cosHa < -1 || cosHa > 1) return null;   // polar day or night: never at these latitudes
  const ha = Math.acos(cosHa) / RAD;
  // minutes after 00:00 UTC of that date; western longitudes put both events later in the UTC day
  const riseMin = 720 - 4 * (lon + ha) - eqtime, setMin = 720 - 4 * (lon - ha) - eqtime;
  return { rise: midnight + riseMin * 60_000, set: midnight + setMin * 60_000 };
}
