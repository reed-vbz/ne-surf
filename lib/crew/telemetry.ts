import { localDay, type Sport } from "./competition";

// [UTC ms, latitude, longitude, elevation m, optional quality gate].
// GPX supplies HDOP. Phone samples of reduced precision use a speed veto
// of 5. Track sections never bridge an interruption in the GPS feed.
export type Fix = [number, number, number, number | null, number?];
export type Recording = { sport: Sport; share: boolean; humanPowered?: boolean; tracks: Fix[][] };
export const maxSamples = 43200;
export const maxRecordingBytes = 3 * 1024 * 1024;
const seconds = (a: Fix, b: Fix) => (b[0] - a[0]) / 1000;
const iso = (p: Fix) => new Date(p[0]).toISOString();
function metres(a: Fix, b: Fix) {
  const rad = Math.PI / 180;
  const x = (b[2] - a[2]) * Math.cos(((a[1] + b[1]) * rad) / 2);
  return Math.hypot(b[1] - a[1], x) * rad * 6371008.8;
}
function jump(a: Fix, b: Fix, snow: boolean) {
  const time = seconds(a, b);
  return metres(a, b) > 45 * time ||
    (snow && (a[3] === null || b[3] === null || Math.abs(b[3] - a[3]) > 15 * time + 5));
}
function medianAltitude(points: Fix[], i: number) {
  // Keep a symmetric window near a boundary so short runs don't lose two
  // samples of vertical. Reject a single outlier at either end by limiting
  // the endpoint to the trend of the next two fixes.
  const radius = Math.min(2, i, points.length - 1 - i);
  if (radius === 0) {
    const d = i === 0 ? 1 : -1;
    const [a, b, c] = [points[i], points[i + d], points[i + 2 * d]];
    const estimate = b[3]! - (c[3]! - b[3]!) * Math.min(2, seconds(a, b) / seconds(b, c));
    return [a[3]!, b[3]!, estimate].sort((x, y) => x - y)[1];
  }
  if (radius === 2) {
    const h = points[i][3]!, before = points[i - 1], after = points[i + 1];
    if ((h - before[3]!) * (after[3]! - h) < 0) {
      // A real lift turnaround can be a single sample. Keep its measured
      // height only if independent trends on both sides agree within 0.5 m.
      const a = points[i - 2], b = points[i + 2];
      const left = before[3]! + (before[3]! - a[3]!) * seconds(before, points[i]) / seconds(a, before);
      const right = after[3]! + (after[3]! - b[3]!) * seconds(points[i], after) / seconds(after, b);
      if (Math.abs(left - h) <= 0.5 && Math.abs(right - h) <= 0.5) return h;
      // With noisier measurements, do not go farther than either
      // independent slope supports, or the actual observed extremum.
      if (h > before[3]! && Math.min(left, right) > Math.max(before[3]!, after[3]!))
        return Math.min(h, left, right);
      if (h < before[3]! && Math.max(left, right) < Math.min(before[3]!, after[3]!))
        return Math.max(h, left, right);
    }
  }
  const values = points
    .slice(i - radius, i + radius + 1)
    .map((f) => f[3]!)
    .sort((a, b) => a - b);
  return values[radius];
}

// A single instantaneous max, even one below the speed ceiling, never wins.
// Require sustained, spatially consistent motion on a descending line. Use
// the lower of net displacement speed and median interval speed. Sparse,
// low-precision or erratic tracks may earn vertical but no validated speed.
export function validatedSpeed(points: Fix[]): number | null {
  let best = 0;
  for (let i = 0; i + 3 < points.length; i++) {
    const speeds: number[] = [];
    let distance = 0;
    const first = points[i];
    if (first[3] == null || (first[4] ?? 1) > 4) continue;
    for (let j = i + 1; j < points.length; j++) {
      const a = points[j - 1],
        b = points[j];
      const dt = seconds(a, b),
        length = metres(a, b),
        speed = length / dt;
      if (
        a[3] == null ||
        b[3] == null ||
        (b[4] ?? 1) > 4 ||
        dt < 0.5 ||
        dt > 2.5 ||
        speed < 2 ||
        speed > 45 ||
        Math.abs(b[3] - a[3]) > length + 3 ||
        (speeds.length && Math.abs(speed - speeds[speeds.length - 1]) > 7 * dt)
      )
        break;
      distance += length;
      speeds.push(speed);
      const duration = seconds(first, b);
      if (duration < 5 || speeds.length < 3) continue;
      const straight = metres(first, b);
      if (first[3] - b[3] >= 3 && straight >= 0.82 * distance) {
        speeds.sort((x, y) => x - y);
        const median = speeds[Math.floor((speeds.length - 1) / 2)];
        if (speeds[0] >= 0.7 * median && speeds[speeds.length - 1] <= 1.3 * median)
          best = Math.max(best, Math.min(median, straight / duration));
      }
      break;
    }
  }
  return best || null;
}

type Segment = {
  kind: "downhill" | "uphill" | "surf";
  start: string;
  end: string;
  vertical: number;
  distance: number;
  confidence: number;
  peak: number | null;
};
function pathLength(fixes: Fix[]) {
  let distance = 0;
  for (let i = 1; i < fixes.length; i++) distance += metres(fixes[i - 1], fixes[i]);
  return distance;
}
// Measure vertical jitter against the local trend, independent of the slope
// and the sampling cadence. A noisy flat traverse must not generate runs
// just because the altitude wanders ten metres. Cap isolated residuals so a
// single spike cannot disqualify an otherwise consistent descent.
function minimumRelief(leg: Fix[]) {
  if (leg.length < 12) return 10;
  let threshold = 10;
  // Check both short and longer oscillations. A regular watch cadence
  // can hide an altitude wobble between immediately adjacent fixes.
  for (const stride of [1, 2]) {
    let residual = 0;
    for (let i = stride; i < leg.length - stride; i++) {
      const a = leg[i - stride], p = leg[i], b = leg[i + stride];
      const trend = a[3]! + (b[3]! - a[3]!) * seconds(a, p) / seconds(a, b);
      residual += Math.min(8, Math.abs(p[3]! - trend));
    }
    threshold = Math.max(threshold, 8 * residual / (leg.length - 2 * stride));
  }
  return threshold;
}
function lines(leg: Fix[], uphill: boolean) {
  let peak: number | null = null;
  const rows: Segment[] = [];
  const relief = minimumRelief(leg);
  const height = leg.map((_, i) => medianAltitude(leg, i) * (uphill ? 1 : -1));
  let start = 0,
    end = 0;
  function save() {
    const vertical = height[end] - height[start];
    const points = leg.slice(start, end + 1),
      duration = seconds(leg[start], leg[end]);
    if (vertical < relief || duration < 6 || points.length < 4) return;
    const distance = pathLength(points);
    if (distance < 20 || vertical > distance * 1.2) return;
    // A stationary phone can accumulate "distance" from small errors while
    // its altitude drifts. Require actual progress away from the start.
    if (!points.some(point => metres(points[0], point) >= 15)) return;
    // Reject lift-like ascents. Never classify the uphill part of a ski or
    // snowboard file as earned. Touring also requires explicit human power.
    if (uphill && (distance / duration > 3 || vertical / duration > 0.75)) return;
    // Only the high end of a qualifying climb or descent. This is a
    // filtered GPS measurement, not a surveyed summit elevation.
    peak = Math.max(peak ?? -500, uphill ? height[end] : -height[start]);
    rows.push({
      kind: uphill ? "uphill" : "downhill",
      start: iso(leg[start]),
      end: iso(leg[end]),
      distance,
      vertical,
      confidence: 0.9,
      peak: uphill ? null : validatedSpeed(points),
    });
  }
  for (let i = 1; i < leg.length; i++) {
    if (height[i] >= height[end]) end = i;
    else if (height[i] < height[start] || height[end] - height[i] >= relief) {
      save();
      start = end = i;
    }
  }
  save();
  return { rows, peak };
}

// Count a sustained ride once, then require a return to paddling. This is
// a GPS estimate, never a number entered by the member.
function waveCount(points: Fix[]) {
  let start = -1,
    count = 0,
    last = -Infinity;
  for (let i = 1; i < points.length; i++) {
    const dt = seconds(points[i - 1], points[i]);
    const speed = metres(points[i - 1], points[i]) / dt;
    if (dt > 3 || speed < 3 || speed > 15) {
      start = -1;
      continue;
    }
    if (start < 0) start = i - 1;
    if (
      seconds(points[start], points[i]) >= 5 &&
      i - start >= 3 &&
      metres(points[start], points[i]) >= 20 &&
      points[start][0] - last >= 10000
    ) {
      count++;
      last = points[i][0];
    }
  }
  return count;
}
export function evaluateRecording({ sport, tracks, share, humanPowered }: Recording, now: number) {
  const first = tracks[0]?.[0],
    last = tracks.at(-1)?.at(-1);
  const segments: Segment[] = [];
  if (
    !first ||
    !last ||
    tracks.length > 250 ||
    (sport === "touring" && !humanPowered) ||
    !Number.isSafeInteger(first[0]) ||
    !Number.isSafeInteger(last[0]) ||
    last[0] <= first[0] ||
    last[0] > now ||
    first[0] < Date.UTC(1990, 0) ||
    seconds(first, last) > 43200 ||
    localDay(first[0]) !== localDay(last[0])
  )
    return null;
  let samples = 0,
    previous = 0,
    waves = 0,
    duration = 0;
  let high: number | null = null;
  function process(leg: Fix[]) {
    if (leg.length < 4) return;
    if (sport === "surf") {
      const distance = pathLength(leg);
      if (seconds(leg[0], leg.at(-1)!) < 30 || distance < 20) return;
      segments.push({
        kind: "surf",
        start: iso(leg[0]),
        end: iso(leg.at(-1)!),
        distance,
        vertical: 0,
        confidence: 0.9,
        peak: null,
      });
      waves += waveCount(leg);
    } else {
      const { rows, peak } = lines(leg, sport === "touring");
      if (peak !== null) high = Math.max(high ?? -500, peak);
      segments.push(...rows);
    }
  }
  for (const track of tracks) {
    let leg: Fix[] = [];
    for (let i = 0; i < track.length; i++) {
      const point = track[i];
      const [time, lat, lon, alt, dop] = point;
      if (
        ++samples > maxSamples ||
        !Number.isSafeInteger(time) ||
        time <= previous ||
        !Number.isFinite(lat) ||
        Math.abs(lat) > 90 ||
        !Number.isFinite(lon) ||
        Math.abs(lon) > 180 ||
        (alt !== null && (!Number.isFinite(alt) || alt < -500 || alt > 9000)) ||
        (dop !== undefined && (!Number.isFinite(dop) || dop <= 0))
      )
        return null;
      previous = time;
      const prev = leg.at(-1);
      const snow = sport !== "surf";
      const missing = (dop ?? 1) > 8 || (snow && alt === null);
      if (missing || (prev && (seconds(prev, point) > 15 || jump(prev, point, snow)))) {
        // One corrupt observation can look like two chair rides. Drop it
        // only between consistent fixes in the same continuous snow track.
        // Do not fabricate a sample or validate a speed across the dropout.
        const next = track[i + 1];
        if (snow && prev && next && next[0] > time && seconds(prev, point) <= 5 && seconds(point, next) <= 5 &&
            Math.abs(seconds(prev, point) - seconds(point, next)) <= 1 &&
            (prev[4] ?? 1) <= 4 && (next[4] ?? 1) <= 4 && !jump(prev, next, true) &&
            (missing || jump(point, next, true))) {
          leg[leg.length - 1] = [prev[0], prev[1], prev[2], prev[3], 5];
          continue;
        }
        process(leg);
        leg = [];
        if (missing) continue;
      }
      leg.push(point);
    }
    process(leg);
  }
  if (!segments.length || segments.length > 500) return null;
  for (const s of segments) duration += Date.parse(s.end) - Date.parse(s.start);
  if (sport === "surf" && duration < 300000) return null;
  return {
    sport,
    share,
    start: iso(first),
    end: iso(last),
    seconds: Math.floor(duration / 1000),
    peak_elevation_m: high,
    segments,
    waves: sport === "surf" ? waves : null,
  };
}
