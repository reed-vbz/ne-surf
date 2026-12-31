import { clamp, mix, rad, smooth, turn } from "./geo.mjs";

// A single, opt-in flight through this survey. Prefer an actual lift with
// sustained vertical gain and a terminal near the top. Remote peaks and
// hills without a qualifying lift follow the forecast band's aspect.
// The camera path is an illustration, never a suggested hiking/ski route.
export function flyover(m, lifts = []) {
  const [summit, , base] = m.stations.map((s) => s.at);
  const gap = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  let best = 0,
    selected = null;
  for (const lift of lifts) {
    const first = lift.nodes[0],
      last = lift.nodes.at(-1);
    const net = last.foot - first.foot,
      length = lift.length;
    if (
      net < Math.max(16, (summit[2] - base[2]) * 0.45) ||
      length < 140 ||
      Math.hypot(first.x - last.x, first.y - last.y) < length * 0.92
    )
      continue;
    const score = net - 0.085 * gap(summit, [last.x, last.y]) + 0.035 * length;
    if (score > best) {
      best = score;
      selected = lift;
    }
  }
  const arc = selected?.nodes;
  const length = selected?.length || Math.max(165, gap(summit, base));
  let start = base;
  if (!selected && gap(summit, base) < 165) {
    // Colocated station labels can occur at low hills. Approach from the
    // lowest of the nearby samples, without moving the actual stations.
    let low = Infinity;
    for (let i = 0; i < 24; i++) {
      const a = (i * Math.PI) / 12;
      const x = summit[0] + length * Math.sin(a),
        y = summit[1] + length * Math.cos(a);
      const z = m.height(x, y);
      if (z < low) {
        start = [x, y, z];
        low = z;
      }
    }
  }
  const approach = clamp(length * 0.27, 48, 96);
  const ascent = clamp(length / 45, 11, 54);
  const turnTime = 13;
  const seconds = ascent + turnTime;
  const count = clamp(Math.ceil(length / 9), 48, 640);
  const points = [];
  let j = 1;
  for (let i = 0; i <= count; i++) {
    const t = i / count;
    if (arc) {
      const d = t * length;
      while (j < arc.length - 1 && d > arc[j].s) j++;
      const a = arc[j - 1],
        b = arc[j],
        f = (d - a.s) / (b.s - a.s);
      points.push([mix(a.x, b.x, f), mix(a.y, b.y, f)]);
    } else {
      points.push([mix(start[0], summit[0], t), mix(start[1], summit[1], t)]);
    }
  }
  // Smooth the view direction independently of small survey bends. Build
  // a bounded height envelope once, outside the animation loop. It
  // prevents metre-scale changes in ground height from jolting the lens.
  let yaw = 0;
  const aim = Math.ceil(count * Math.min(0.29, 94 / length));
  const path = points.map(([x, y], i) => {
    const a = points[Math.max(0, i - aim)],
      b = points[Math.min(count, i + aim)];
    const bearing = Math.atan2(b[0] - a[0], b[1] - a[1]) / rad;
    yaw += turn(yaw, bearing);
    const z = m.height(x, y);
    const across = selected ? 7 : 15;
    return [x + across * Math.cos(yaw * rad), y - across * Math.sin(yaw * rad), z, yaw];
  });
  const smoothed = path.map((p, i) => {
    const value = [0, 0, 0, 0];
    let weight = 0;
    for (let n = -5; n <= 5; n++) {
      const w = 6 - Math.abs(n);
      const q = path[clamp(i + n, 0, count)];
      for (let k = 0; k < 4; k++) value[k] += q[k] * w;
      weight += w;
    }
    return value.map((v) => v / weight);
  });
  function at(progress) {
    const time = clamp(progress, 0, 1) * seconds;
    const r = Math.min(1, time / ascent);
    // Ease only near the endpoints. A constant pace through the middle
    // lets the viewer follow treelines and individual lift towers.
    const f = r < 0.15 ? (r * r) / 0.3 : r > 0.85 ? 0.85 - ((1 - r) * (1 - r)) / 0.3 : r - 0.075;
    const index = clamp(f / 0.85, 0, 1) * count;
    const n = Math.min(Math.floor(index), count - 1);
    const [x, y, z, bearing] = smoothed[n].map((v, k) => mix(v, smoothed[n + 1][k], index - n));
    const arrive = 1 - smooth(r * 4.2);
    const reveal = smooth((time - ascent + 3) / (turnTime + 3));
    const backing = smooth((time - ascent - 1) / (turnTime - 1));
    const cruise = selected ? approach : Math.max(88, approach * 1.64);
    const distance =
      cruise + arrive * clamp(length * 0.24, 110, 315) + backing * clamp(length * 0.164, 140, 480);
    return {
      target: [x, y, z + 10 + arrive * 10 + reveal * 12],
      tilt: (selected ? 9 : 13) + arrive * 6 + reveal * 6,
      yaw: bearing - 15 * arrive + 145 * reveal,
      distance,
    };
  }
  return { at, seconds, lift: selected?.index };
}
