import type { Weather, WeatherFrame } from "./weatherGrid";

const HOUR = 3_600_000;
const SKEW = 5 * 60_000;

// Same 12 h freshness threshold as Storm. Re-writing an index while the
// underlying GFS run is delayed must not reset the model's age.
function timestamp(iso: unknown): number {
  if (typeof iso !== "string" || !/(Z|[+-]\d\d:\d\d)$/.test(iso)) throw Error("Missing weather timestamp");
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) throw Error("Invalid weather timestamp");
  return t;
}
function record(v: unknown): Record<string, unknown> {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw Error("Invalid weather metadata");
  return v as Record<string, unknown>;
}
const number = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
const cycleKey = (t: number) => new Date(t).toISOString().slice(0, 13).replace(/[-T]/g, "");

export function weatherIndex(data: unknown, base: string, now: number): Weather {
  const doc = record(data);
  const generated = timestamp(doc.generated_at);
  const sources = record(doc.sources);
  const cycle = timestamp(record(sources.gfs).cycle);
  const expires = Math.min(generated + 12 * HOUR, cycle + 18 * HOUR);
  if (!Number.isFinite(now) || generated > now + SKEW || cycle > generated || expires <= now)
    throw Error("Weather publication outside freshness window");

  const bounds = doc.bounds;
  const { west, south, nlat, nlon, res, planes, scale } = record(doc.grid);
  if (!Array.isArray(bounds) || bounds.length !== 4 || !bounds.every(number) ||
      !number(west) || !number(south) || !number(nlat) || !number(nlon) || !number(res) ||
      !Number.isInteger(nlat) || !Number.isInteger(nlon) || Math.min(nlat, nlon) < 2 ||
      nlat * nlon > 2_000_000 || res <= 0 || bounds[0] !== west || bounds[1] !== south ||
      Math.abs(west + (nlon - 1) * res - bounds[2]) > 1e-5 ||
      Math.abs(south + (nlat - 1) * res - bounds[3]) > 1e-5)
    throw Error("Invalid weather grid");

  // Current publications label the plane order and the cycle of each file.
  // Legacy snapshots can lack these fields. Never silently reinterpret them.
  if (planes !== undefined || scale !== undefined) {
    const units = record(scale);
    if (!Array.isArray(planes) || planes.length !== 3 || planes[0] !== "temp_f" ||
        planes[1] !== "u_half_ms" || planes[2] !== "v_half_ms" ||
        units.temp_f !== 1 || units.u_half_ms !== 0.5 || units.v_half_ms !== 0.5)
      throw Error("Unexpected weather units");
  }
  let suffix: string | undefined, hrrr: number | undefined;
  if (doc.sources_key !== undefined) {
    const key = record(doc.sources_key);
    const h = record(sources.hrrr).cycle;
    hrrr = h === null ? undefined : timestamp(h);
    const hKey = hrrr === undefined ? null : cycleKey(hrrr);
    if (key.gfs !== cycleKey(cycle) || key.hrrr !== hKey || cycle % HOUR !== 0 ||
        (hrrr !== undefined && (hrrr > generated || hrrr % HOUR !== 0)))
      throw Error("Inconsistent weather cycles");
    suffix = "-h" + (hKey?.slice(-4) ?? "xxxx") + "g" + cycleKey(cycle).slice(-4);
  }

  if (!Array.isArray(doc.frames) || !doc.frames.length || doc.frames.length > 256)
    throw Error("Missing weather frames");
  const frames: WeatherFrame[] = [];
  for (const raw of doc.frames) {
    const f = record(raw);
    const t = timestamp(f.t);
    const stem = new Date(t).toISOString().slice(0, 13).replaceAll("-", "") + "Z";
    if (t % HOUR !== 0 || t < cycle || t > cycle + 120 * HOUR ||
        (frames.length && frames[frames.length - 1].t >= t) ||
        typeof f.data !== "string" || !f.data.startsWith(stem) ||
        !/^\d{8}T\d{2}Z(?:-h(?:\d{4}|xxxx)g\d{4})?\.bin$/.test(f.data) ||
        f.pic !== f.data.slice(0,-4) + ".t.png" || (f.src !== "gfs" && f.src !== "hrrr+gfs") ||
        (suffix !== undefined && (f.data !== stem + suffix + ".bin" ||
          (f.src === "hrrr+gfs" && (hrrr === undefined || t < hrrr || t > hrrr + 48 * HOUR)))))
      throw Error("Weather timestamp and files disagree");
    frames.push({ t, data: base + "/weather/" + f.data, pic: base + "/weather/" + f.pic, src: f.src });
  }
  const ramp: Weather["ramp"] = [];
  const legend = doc.legend ? record(doc.legend) : {};
  if (Array.isArray(legend.ramp)) {
    for (const stop of legend.ramp) {
      if (Array.isArray(stop) && number(stop[0]) && typeof stop[1] === "string" && /^#[\da-f]{6}$/i.test(stop[1]))
        ramp.push([stop[0], stop[1]]);
    }
  }
  return {
    generated, expires, frames, hourlyThrough: frames[0].t + 48 * HOUR,
    bounds: [bounds[0], bounds[1], bounds[2], bounds[3]],
    grid: { west, south, res, nlon, nlat }, ramp,
    attribution: typeof doc.attribution === "string" ? doc.attribution : "",
  };
}
