import { clamp, rad } from "./geo.mjs";
// NOAA GML fractional-year model (https://gml.noaa.gov/grad/solcalc/solareqns.PDF).
// Mountain civil time is resolved at midday, after any daylight-saving switch.
// "Daylight" is the geometric sun above 3°; it is not a sunrise prediction.
const east = "America/New_York",
  msDay = 86400000;
export const clock = (minutes) =>
  (Math.floor(minutes / 60) % 12 || 12) +
  ":" +
  String(minutes % 60).padStart(2, "0") +
  (minutes >= 720 ? " PM" : " AM");
export function localDay(now = new Date(), tz = east) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  return ["year", "month", "day"].map((k) => parts.find((p) => p.type === k).value).join("-");
}
export function daylight(m, iso) {
  const tz = m.tz || east;
  const ref = iso && /^20\d\d-\d\d-\d\d$/.test(iso) ? Date.parse(iso + "T00:00Z") : NaN;
  const date =
    Number.isFinite(ref) && new Date(ref).toISOString().startsWith(iso) ? iso : localDay(new Date(), tz);
  const t = Date.parse(date + "T00:00Z"),
    year = Number(date.slice(0, 4));
  const start = Date.UTC(year, 0, 1),
    days = (Date.UTC(year + 1, 0, 1) - start) / msDay;
  const noon = new Date(t + 17 * 3600000);
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hour: "numeric",
    minute: "numeric",
    hourCycle: "h23",
  }).formatToParts(noon);
  const offset =
    Number(parts.find((p) => p.type === "hour").value) +
    Number(parts.find((p) => p.type === "minute").value) / 60 -
    17;
  const stamp = new Intl.DateTimeFormat("en-US", { timeZone: tz, month: "short", day: "numeric" }).format(noon);
  const lat = m.lat * rad;
  function at(min) {
    const a = ((2 * Math.PI) / days) * ((t - start) / msDay + (min / 60 - 12) / 24);
    const c = Math.cos(a),
      s = Math.sin(a),
      c2 = Math.cos(2 * a),
      s2 = Math.sin(2 * a);
    const eq = 229.18 * (0.000075 + 0.001868 * c - 0.032077 * s - 0.014615 * c2 - 0.040849 * s2);
    const decl =
      0.006918 -
      0.399912 * c +
      0.070257 * s -
      0.006758 * c2 +
      0.000907 * s2 -
      0.002697 * Math.cos(3 * a) +
      0.00148 * Math.sin(3 * a);
    const ha = ((min + eq + 4 * m.lon - 60 * offset) / 4 - 180) * rad;
    const h = Math.sin(lat) * Math.sin(decl) + Math.cos(lat) * Math.cos(decl) * Math.cos(ha);
    const el = Math.asin(clamp(h, -1, 1)) / rad;
    const az = 180 + Math.atan2(Math.sin(ha), Math.cos(ha) * Math.sin(lat) - Math.tan(decl) * Math.cos(lat)) / rad;
    const warm = clamp(1.12 - el * 0.042, 0.04, 1);
    return { el, az, warm, name: clock(min), min, date };
  }
  let lo = 240,
    hi = 1320;
  while (lo < 720 && at(lo).el < 3) lo += 5;
  while (hi > 780 && at(hi).el < 3) hi -= 5;
  return { date, stamp, offset, lo, hi, at };
}
