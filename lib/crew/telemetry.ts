import { localDay, type Sport } from "./competition";

// [UTC ms, latitude, longitude, elevation m, optional HDOP]. Segments are
// explicit so a GPS interruption never creates an imaginary connecting run.
export type Fix = [number, number, number, number | null, number?];
export type Recording = { sport: Sport; share: boolean; humanPowered?: boolean; tracks: Fix[][] };
export const maxSamples = 43200;
const seconds = (a: Fix, b: Fix) => (b[0] - a[0]) / 1000;
const iso = (p: Fix) => new Date(p[0]).toISOString();
function metres(a: Fix, b: Fix) {
  const rad = Math.PI / 180;
  const x = (b[2] - a[2]) * Math.cos(((a[1] + b[1]) * rad) / 2);
  return Math.hypot(b[1] - a[1], x) * rad * 6371008.8;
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
function lines(leg: Fix[], uphill: boolean): Segment[] {
  const rows: Segment[] = [];
  const height = leg.map((_, i) => medianAltitude(leg, i) * (uphill ? 1 : -1));
  let start = 0,
    end = 0;
  function save() {
    const vertical = height[end] - height[start];
    const points = leg.slice(start, end + 1),
      duration = seconds(leg[start], leg[end]);
    if (vertical < 10 || duration < 6 || points.length < 4) return;
    const distance = pathLength(points);
    if (distance < 20 || vertical > distance * 1.2) return;
    // Reject lift-like ascents. Never classify the uphill part of a ski or
    // snowboard file as earned. Touring also requires explicit human power.
    if (uphill && (distance / duration > 3 || vertical / duration > 0.75)) return;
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
    else if (height[i] < height[start] || height[end] - height[i] >= 10) {
      save();
      start = end = i;
    }
  }
  save();
  return rows;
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
    } else segments.push(...lines(leg, sport === "touring"));
  }
  for (const track of tracks) {
    let leg: Fix[] = [];
    for (const point of track) {
      const [time, lat, lon, alt, dop] = point;
      if (
        ++samples > maxSamples ||
        !Number.isSafeInteger(time) ||
        time <= previous ||
        !Number.isFinite(lat) ||
        Math.abs(lat) > 90 ||
        !Number.isFinite(lon) ||
        Math.abs(lon) > 180 ||
        (alt === null ? sport !== "surf" : !Number.isFinite(alt) || alt < -500 || alt > 9000) ||
        (dop !== undefined && (!Number.isFinite(dop) || dop <= 0))
      )
        return null;
      previous = time;
      const prev = leg.at(-1);
      if (
        (dop ?? 1) > 8 ||
        (prev &&
          (seconds(prev, point) > 15 ||
            metres(prev, point) > 45 * seconds(prev, point) ||
            (sport !== "surf" && Math.abs(alt! - prev[3]!) > 15 * seconds(prev, point) + 5)))
      ) {
        process(leg);
        leg = [];
        if ((dop ?? 1) > 8) continue;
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
    segments,
    waves: sport === "surf" ? waves : null,
  };
}
