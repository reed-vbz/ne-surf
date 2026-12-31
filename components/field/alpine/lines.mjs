import { clamp, mix, rad, camera, defaults, visible, turn } from "./geo.mjs";
import { keepClear } from "./control.mjs";

const horizontal = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

// Round a mapped corner for display only. Limit the quadratic's maximum
// deviation from the two source chords to 1.15 m. Preserve endpoints and
// never join neighboring paths. All measurements still use the raw survey.
export function drawnPath(line, distances) {
  if (line.length < 4) return line;
  const result = [line[0], line[1]];
  if (distances) distances.push(0);
  let arc = 0;
  for (let i = 2; i + 3 < line.length; i += 2) {
    const x = line[i],
      y = line[i + 1];
    const ax = line[i - 2] - x,
      ay = line[i - 1] - y;
    const bx = line[i + 2] - x,
      by = line[i + 3] - y;
    const a = Math.hypot(ax, ay),
      b = Math.hypot(bx, by);
    arc += a;
    if (!a || !b) continue;
    const bend = clamp(-(ax * bx + ay * by) / (a * b), -1, 1);
    if (bend < -0.48 || bend > 0.99985) {
      result.push(x, y);
      if (distances) distances.push(arc);
      continue;
    }
    const reach = Math.min(0.43 * a, 0.43 * b, 17, 4.6 / Math.max(0.001, Math.sqrt(1 - bend * bend)));
    const steps = Math.max(3, Math.ceil((reach * 2) / 2.5));
    for (let j = 0; j <= steps; j++) {
      const t = j / steps;
      const u = (reach * (1 - t) ** 2) / a,
        v = (reach * t * t) / b;
      result.push(x + ax * u + bx * v, y + ay * u + by * v);
      if (distances) distances.push(arc - a * u + b * v);
    }
  }
  result.push(line.at(-2), line.at(-1));
  if (distances) distances.push(arc + Math.hypot(line.at(-2) - line.at(-4), line.at(-1) - line.at(-3)));
  return result;
}

// The profile ink and cursor should match the rounded GPU centerline even
// under the closest chase camera. Retain each point's original distance so
// easing a bend never shifts the profile, pitch, or timestamp of a run.
export function traceRun(part, model) {
  const distances = [];
  const points = drawnPath(part.path.flat(), distances);
  const count = clamp(Math.ceil(part.distance / 1.25), 36, 2048);
  function at(d) {
    let l = 0,
      r = distances.length - 1;
    while (l + 1 < r) {
      const j = (l + r) >> 1;
      if (distances[j] <= d) l = j;
      else r = j;
    }
    const t = clamp((d - distances[l]) / (distances[r] - distances[l]), 0, 1);
    const x = mix(points[l * 2], points[r * 2], t),
      y = mix(points[l * 2 + 1], points[r * 2 + 1], t);
    return [x, y, model.height(x, y)];
  }
  return { at, samples: Array.from({ length: count + 1 }, (_, j) => at((part.distance * j) / count)) };
}

// Subdivide only existing map segments. At inspection scale, a straight
// chord between distant control points would float over gullies and ridges.
export function trailSegments(m, modeled = new Set()) {
  const segments = [];
  const add = (paths, lift) => {
    for (const [index, path] of paths.entries()) {
      const kind = lift && modeled.has(index) ? 2 : lift;
      const line = lift ? path.at(-1) : drawnPath(path.at(-1));
      for (let i = 2; i < line.length; i += 2) {
        const x = line[i - 2],
          y = line[i - 1],
          dx = line[i] - x,
          dy = line[i + 1] - y;
        const count = Math.ceil(Math.hypot(dx, dy) / 4);
        for (let n = 0; n < count; n++) {
          segments.push(
            x + (dx * n) / count,
            y + (dy * n) / count,
            x + (dx * (n + 1)) / count,
            y + (dy * (n + 1)) / count,
            kind,
          );
        }
      }
    }
  };
  add(m.runs, 0);
  add(m.lifts, 1);
  return new Float32Array(segments);
}

export function contourInterval(cam, m) {
  const [x, y] = cam.target;
  const reach = Math.max(Math.abs(x), Math.abs(y));
  const spacing = reach < m.detail.span * 0.41 ? m.detail.span / m.detail.size : m.range.span / m.range.size;
  if (m.core && Math.max(Math.abs(x - m.core.x), Math.abs(y - m.core.y)) < 0.39 * m.core.span) {
    if (cam.distance < 125) return 1;
    if (cam.distance < 360) return 2;
  }
  if ((cam.distance < 800 && spacing < 19) || (m.detail.span < 4000 && cam.distance < 4200)) return 5;
  if (cam.distance < 1800 && spacing < 19) return 10;
  return 20;
}

// Find named runs near a zoom target using the actual line segments, not the
// centre of the resort or the nearest endpoints. This runs after a gesture.
export function nearestRuns(m, cam) {
  const [x, y] = cam.target,
    reach = cam.distance * 0.53;
  const picks = [];
  for (const run of m.tracks.values()) {
    let best = reach * reach,
      where;
    for (const path of run.lines)
      for (let j = 2; j < path.length; j += 2) {
        const ax = path[j - 2],
          ay = path[j - 1],
          bx = path[j],
          by = path[j + 1];
        if (
          x < Math.min(ax, bx) - reach ||
          x > Math.max(ax, bx) + reach ||
          y < Math.min(ay, by) - reach ||
          y > Math.max(ay, by) + reach
        )
          continue;
        const u = bx - ax,
          v = by - ay;
        const t = clamp(((x - ax) * u + (y - ay) * v) / (u * u + v * v || 1), 0, 1);
        const px = ax + t * u,
          py = ay + t * v,
          d = (px - x) ** 2 + (py - y) ** 2;
        if (d < best) {
          best = d;
          where = [px, py];
        }
      }
    if (where) picks.push({ name: run.label, grade: run.grade, d: best, at: [...where, m.height(...where)] });
  }
  return picks.sort((a, b) => a.d - b.d);
}

// A name can cover several separate paths. Join only shared endpoints.
// Keep disconnected and branching sections separately selectable.
export function sections(run, m) {
  const paths = [];
  for (const line of run.lines) {
    const a = [];
    for (let i = 0; i < line.length; i += 2) {
      const p = [line[i], line[i + 1]];
      if (!a.length || horizontal(p, a.at(-1)) > 0.2) a.push(p);
    }
    if (a.length >= 2) paths.push(a);
  }
  let found = true;
  while (found) {
    found = false;
    outer: for (let i = 0; i < paths.length; i++)
      for (const side of [0, -1]) {
        const a = paths[i],
          end = a.at(side);
        const matches = [];
        for (let j = 0; j < paths.length; j++) {
          if (j === i) continue;
          const b = paths[j];
          if (horizontal(end, b[0]) < 1.6) matches.push([j, b]);
          else if (horizontal(end, b.at(-1)) < 1.6) matches.push([j, b.slice().reverse()]);
        }
        if (matches.length === 1) {
          const [j, b] = matches[0];
          paths[i] = (side === 0 ? a.slice().reverse() : a).concat(
            b.slice(horizontal(end, b[0]) < 0.03 ? 1 : 0),
          );
          paths.splice(j, 1);
          found = true;
          break outer;
        }
      }
  }
  const data = paths.map((path) => {
    if (m.height(...path.at(-1)) > m.height(...path[0])) path.reverse();
    const len = [0];
    for (let i = 1; i < path.length; i++) len.push(len.at(-1) + horizontal(path[i], path[i - 1]));
    const distance = len[len.length - 1];
    function at(d) {
      d = clamp(d, 0, distance);
      let left = 0,
        right = len.length - 1;
      while (right > left + 1) {
        const i = (left + right) >> 1;
        if (len[i] <= d) left = i;
        else right = i;
      }
      const t = (d - len[left]) / (len[right] - len[left]);
      const x = mix(path[left][0], path[right][0], t),
        y = mix(path[left][1], path[right][1], t);
      return [x, y, m.height(x, y)];
    }
    const n = clamp(Math.ceil(distance / 4), 36, 1536);
    const samples = Array.from({ length: n + 1 }, (_, i) => at((i * distance) / n));
    const drop = samples[0][2] - samples.at(-1)[2];
    const reach = Math.max(15, (3 * m.detail.span) / m.detail.size);
    function pitch(d) {
      if (distance < 2 * reach) return null;
      const start = clamp(d - reach, 0, distance - 2 * reach);
      return Math.atan2(at(start)[2] - at(start + 2 * reach)[2], 2 * reach) / rad;
    }
    return { at, distance, drop, samples, pitch, reach, path };
  });
  return data.sort((a, b) => b.distance - a.distance);
}

// Orient one close pass down the selected run. Hold its bearing while
// scrubbing so a hairpin never spins the camera out from under the user.
export function trailCamera(part, progress) {
  const d = progress * part.distance;
  const a = part.at(d - 72),
    b = part.at(d + 72);
  const yaw = Math.atan2(b[0] - a[0], b[1] - a[1]) / rad;
  return { target: part.at(d), yaw, tilt: 41, distance: clamp(part.distance * 0.25, 145, 245) };
}

// A low pass follows just one connected section. Ease the *camera* around
// bends, while the line, cursor and elevations stay at their surveyed points.
// Use a section-local arc length to avoid jumping across disconnected runs.
export function flightCamera(part, fraction, m, previous, elapsed) {
  const d = clamp(fraction, 0, 1) * part.distance;
  const span = clamp(0.095 * part.distance, 26, 68);
  const a = part.at(d - span),
    b = part.at(d + span * 0.96);
  const bearing = Math.atan2(b[0] - a[0], b[1] - a[1]) / rad;
  const time = clamp(elapsed, 0, 0.08);
  const yaw = previous
    ? previous.yaw + clamp(turn(previous.yaw, bearing) * (1 - Math.exp(-time * 5.5)), -time * 47, time * 47)
    : bearing;
  const x = Math.sin(yaw * rad),
    y = Math.cos(yaw * rad);
  const target = [0, 0, 0];
  for (let j = -2; j <= 2; j++) {
    const p = part.at(d + (j * 0.16 + 0.12) * span);
    const w = (3 - Math.abs(j)) / 9;
    for (let i = 0; i < 3; i++) target[i] += p[i] * w;
  }
  target[2] += 4.3;
  const range = clamp(part.distance * 0.079, 62, 92);
  // Account for the actual rise behind the rider, including raised banks
  // across a switchback. Independent of forecast elevation selection.
  let up = range * 0.325;
  for (let j = 1; j <= 6; j++) {
    const back = (range * j) / 6;
    const z = m.height(target[0] - x * back, target[1] - y * back);
    up = Math.max(up, z - target[2] + 27 + (5 * j) / 6);
  }
  const rise = previous ? mix(previous.rise, up, 1 - Math.exp(-time * 6.5)) : up;
  return { target, yaw, tilt: Math.atan2(rise, range) / rad, distance: Math.hypot(rise, range), rise };
}

// Keep the entire selected line above the profile drawer, favouring
// angles from which the descent isn't hidden behind a shoulder.
export function followCam(part, m, w, h, chartHeight) {
  const home = defaults(m, w, h);
  const mobile = w < 640;
  const points = part.samples;
  const low = [Infinity, Infinity, Infinity],
    high = [-Infinity, -Infinity, -Infinity];
  for (const p of points)
    for (let i = 0; i < 3; i++) {
      low[i] = Math.min(low[i], p[i]);
      high[i] = Math.max(high[i], p[i]);
    }
  const center = low.map((x, i) => (x + high[i]) * 0.5);
  const first = points[0],
    last = points.at(-1);
  const bearing = Math.atan2(first[0] - last[0], first[1] - last[1]) / rad;
  const top = h <= 250 ? Math.min(68, h * 0.33) : mobile ? Math.min(121, h * 0.37) : 86;
  const floor = h - Math.min(chartHeight + 22, h * 0.41);
  const avail = Math.max(58, floor - top);
  const off = h * (w < 620 ? 0.52 : 0.528),
    dy = off - (top + floor) / 2;
  const directions = [home.yaw, bearing - 34, bearing + 34, bearing - 58, bearing + 58, bearing];
  let best = null;
  for (const tilt of [22, 32, 48, 68])
    for (const yaw of directions) {
      let cam = { target: center.slice(), distance: 1, yaw, tilt };
      const basis = camera(cam, w, h);
      const dot = (p, a) => p.reduce((s, x, j) => s + (x - center[j]) * a[j], 0);
      let dist = Math.max(260, m.extent * 0.105);
      for (const p of points) {
        const scale = Math.max(
          Math.abs(dot(p, basis.right)) / Math.max(w * 0.5 - (mobile ? 70 : 104), w * 0.29),
          Math.abs(dot(p, basis.up)) / (avail * 0.393),
        );
        dist = Math.max(dist, basis.f * scale - dot(p, basis.forward));
      }
      cam.distance = clamp(dist, 210, m.range.span * 0.378);
      cam.target = center.map((v, i) => v - (basis.up[i] * dy * cam.distance) / basis.f);
      const v = camera(keepClear(cam, m), w, h);
      let score = 0;
      for (let i = 0; i <= 40; i++) {
        const p = part.at((part.distance * i) / 40);
        const [x, y, d] = v.project(p);
        if (
          d <= 12 ||
          x < 16 ||
          x > w - 16 ||
          y < (mobile ? top - 5 : 14) ||
          y > floor ||
          (x > w - 74 && y < 274) ||
          (x < 315 && y < 68) ||
          (x < (mobile ? 247 : 292) && y < 119)
        )
          score += 7;
        if (!score && !visible(v, p, m)) score += 4;
        if (score >= best?.score) break;
      }
      const a = v.project(first),
        b = v.project(last);
      score += tilt * 0.028 + Math.max(0, (a[1] - b[1]) / avail) * 2 + (dist / Math.max(1, m.extent)) * 0.014;
      score -= Math.hypot((a[0] - b[0]) / w, (a[1] - b[1]) / h) * 0.36;
      if (!best || score < best.score) best = { cam, score };
      if (score < 0.9 && yaw === home.yaw) return cam;
    }
  return best.cam;
}
