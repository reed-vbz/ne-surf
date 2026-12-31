// East, north, up, all in metres. Everything on the chart uses this one coordinate system.
export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v)),
  mix = (a, b, t) => a + (b - a) * t,
  rad = Math.PI / 180;
export const smooth = (t) => {
  t = clamp(t, 0, 1);
  return t * t * (3 - 2 * t);
};
export const turn = (a, b) => ((((b - a + 180) % 360) + 360) % 360) - 180;
const dot = (p, q) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
export function sampler(spec, bytes) {
  const { size, span } = spec;
  const v = (i) => (bytes[2 * i] * 256 + bytes[2 * i + 1]) * 0.125 - 128;
  return function (x, y) {
    const u = clamp((0.5 + x / span) * size - 0.5, 0, size - 1.00001),
      w = clamp((0.5 - y / span) * size - 0.5, 0, size - 1.00001);
    const a = Math.floor(u),
      b = Math.floor(w),
      k = b * size + a;
    return mix(mix(v(k), v(k + 1), u - a), mix(v(k + size), v(k + size + 1), u - a), w - b);
  };
}
function refined(base, patch, x, y) {
  if (!patch) return base(x, y);
  const u = x - patch.x,
    v = y - patch.y;
  const edge = Math.max(Math.abs(u), Math.abs(v)) / patch.span;
  if (edge >= 0.492) return base(x, y);
  const value = patch.sample(u, v);
  return edge <= 0.393 ? value : mix(value, base(x, y), smooth((edge - 0.393) / 0.099));
}
export function ground(s, inside, outside) {
  const sample = sampler(s.detail, inside),
    world = sampler(s.range, outside);
  // Match ground() in the terrain shader. Each patch refines its own
  // source before the local and regional surveys meet. Applying the
  // patch after that join would blend the coarser height in twice.
  return (x, y, layers = null) => {
    const f = Math.max(Math.abs(x), Math.abs(y)) / s.detail.span;
    if (f >= 0.495) return refined(world, layers?.patch, x, y);
    const local = refined(sample, layers?.core, x, y);
    if (f <= 0.422) return local;
    return mix(local, refined(world, layers?.patch, x, y), smooth((f - 0.422) / 0.073));
  };
}
export function camera(cam, w, h) {
  const a = cam.yaw * rad,
    b = cam.tilt * rad,
    ca = Math.cos(a),
    sa = Math.sin(a),
    cb = Math.cos(b),
    sb = Math.sin(b);
  const scale = cam.scale || 1;
  const right = [ca, -sa, 0],
    up = [sa * sb, ca * sb, cb * scale],
    forward = [sa * cb, ca * cb, -sb * scale];
  const eye = cam.target.map((t, i) => t - (forward[i] * cam.distance) / (i === 2 ? scale * scale : 1));
  const f = Math.min(w * 1.34, h * 1.32);
  const off = h * (w < 620 ? 0.52 : 0.528);
  function project(p) {
    const delta = [p[0] - eye[0], p[1] - eye[1], p[2] - eye[2]];
    const d = dot(delta, forward);
    return [w * 0.5 + (dot(delta, right) * f) / d, off - (dot(delta, up) * f) / d, d];
  }
  function ray(x, y) {
    return forward.map(
      (v, i) =>
        (v + ((x - w * 0.5) / f) * right[i] + ((off - y) / f) * up[i]) / (i === 2 ? scale * scale : 1),
    );
  }
  return { right, up, forward, eye, f, w, h, off, project, ray };
}
export function hit(view, x, y, m) {
  const [ex, ey, ez] = view.eye,
    v = view.ray(x, y);
  const half = m.range.span * 0.49;
  function above(d) {
    const a = ex + v[0] * d,
      b = ey + v[1] * d;
    if (Math.max(Math.abs(a), Math.abs(b)) > half) return Infinity;
    return ez + v[2] * d - m.height(a, b);
  }
  let prev = 2;
  for (let d = 8; d < m.range.span * 1.28; d += Math.min(135, 5 + d * 0.014)) {
    if (above(d) <= 0) {
      let hi = d,
        lo = prev;
      for (let i = 0; i < 12; i++) {
        const k = (hi + lo) / 2;
        if (above(k) > 0) lo = k;
        else hi = k;
      }
      return [ex + v[0] * hi, ey + v[1] * hi, ez + v[2] * hi];
    }
    prev = d;
  }
  return null;
}
export function visible(view, p, m) {
  const eye = view.eye;
  const steps = clamp(Math.ceil(Math.hypot(eye[0] - p[0], eye[1] - p[1]) / 40), 35, 256);
  for (let k = 1; k < steps; k++) {
    const u = k / steps;
    if (m.height(mix(p[0], eye[0], u), mix(p[1], eye[1], u)) > mix(p[2], eye[2], u) + 8) return false;
  }
  return true;
}
export function keepClear(cam, m) {
  // Preserve angle and 1:1 relief. Lift the camera *and* its aim point in
  // tandem where a high foreground ridge would otherwise cut into the lens.
  const {
    target: [x, y, z],
    yaw,
    tilt,
    distance,
  } = cam;
  const d = distance * Math.cos(tilt * rad);
  const rise = (distance * Math.sin(tilt * rad)) / (cam.scale || 1);
  const margin = Math.min(distance * 0.055, 140);
  function along(angle, clearance) {
    const dx = d * Math.sin(angle * rad),
      dy = d * Math.cos(angle * rad);
    let amount = 0;
    for (let j = 1; j <= 24; ++j) {
      const k = j / 24;
      amount = Math.max(amount, m.height(x - k * dx, y - k * dy) - z + (clearance - rise) * k);
    }
    return amount;
  }
  // A succession of narrow spurs can make the highest obstruction swap
  // every frame. Look a few degrees either way and follow a continuous
  // cubic envelope. No temporal lag or dependence on the gesture speed.
  // Keep the direct sight line as a hard floor for a sharp foreground lip.
  const step = 5;
  const index = Math.floor(yaw / step),
    u = yaw / step - index,
    v = 1 - u;
  const a = along((index - 1) * step, margin),
    b = along(index * step, margin);
  const c = along((index + 1) * step, margin),
    e = along((index + 2) * step, margin);
  const arc =
    (a * v * v * v +
      b * (4 - 6 * u * u + 3 * u * u * u) +
      c * (4 - 6 * v * v + 3 * v * v * v) +
      e * u * u * u) /
    6;
  // Keep the wider clearance around modeled trees at trail scale. Far
  // above a valley, let the arc handle headroom and use the direct probe
  // only to catch actual clipping against an unusually narrow spur.
  const guard = mix(0.36, 0.1, smooth((distance - 2100) / 1800));
  const delta = Math.max(arc, along(yaw, margin * guard));
  return delta > 0 ? { ...cam, target: [x, y, z + delta] } : cam;
}

export function defaults(m, w, h, view = "resort") {
  const [s, , b] = m.stations.map((p) => p.at);
  let yaw = Math.atan2(s[0] - b[0], s[1] - b[1]) / rad;
  const offset = {
    cannon: 32,
    stowe: -24,
    wildcat: -23,
    mcintyre: 23,
    sugarloaf: 23,
    killington: 24,
    loon: 30,
    washington: 12,
  };
  const tall = w / h < 0.93;
  const portraits = {
    cannon: -3,
    stowe: 15,
    wildcat: 9,
    sugarloaf: -21,
    mcintyre: -12,
    loon: -17,
    killington: -9,
    washington: -6,
  };
  const chosen = (tall ? portraits : offset)[m.key];
  const bearing = yaw;
  yaw += chosen ?? 24;
  const tilt = view === "topo" ? 79 : view === "summit" ? 10 : view === "range" ? 16 : 15;
  if (view === "topo") yaw = 0;
  let target = m.center.slice();
  if (view === "summit") {
    target = s.slice();
    yaw -= 46;
  }
  if (view === "range") {
    const other = m.near[0]?.at;
    if (other) {
      const bearing = Math.atan2(other[0] - s[0], other[1] - s[1]) / rad;
      yaw = bearing - (tall ? 33 : 61);
      target = s.map((v, i) => mix(v, other[i], 0.49));
      target[2] -= Math.min(280, (target[2] - m.range.lo) * 0.36);
    } else target[2] = mix(m.range.lo, m.detail.hi, 0.53);
  }
  const cfg = { target, tilt, yaw, distance: 0 };
  if (view === "range")
    return {
      ...cfg,
      distance: Math.min(
        m.range.span * 0.334,
        Math.max(m.detail.span * 0.98, (m.near[0]?.d || 0) * 1.37, 5400),
      ),
    };
  if (view === "summit") return { ...cfg, distance: Math.max(280, m.extent * 0.49) };
  // Small portrait phones have only a narrow band between the two tool
  // rows and the tilt lock. Shorter landscape layouts hide some controls.
  const compact = w >= 300 && w < 500 && h >= 290 && h < 360 && view === "resort";
  const fit = (azimuth, pitch) => {
    const pose = { ...cfg, yaw: azimuth, tilt: pitch };
    const v = camera(pose, w, h);
    let far = 220;
    // Fit the full trail and lift network without allocating an array per point.
    const ny = (fraction) => Math.max(h * 0.191, Math.min(h * fraction, h * 0.5 - (h < 330 ? 60 : 78)));
    const top = compact ? Math.max(38, v.off - 114) : ny(0.319),
      bottom = compact ? h - v.off - 90 : ny(0.326);
    const left = compact ? w / 2 - 48 : tall ? 0.415 * w : 0.435 * w;
    const right = compact ? w / 2 - 80 : tall ? 0.415 * w : w / 2 - (w < 620 ? 50 : 90);
    for (const p of m.network) {
      const dx = p[0] - target[0],
        dy = p[1] - target[1],
        dz = p[2] - target[2];
      const x = dx * v.right[0] + dy * v.right[1];
      const y = dx * v.up[0] + dy * v.up[1] + dz * v.up[2];
      const z = dx * v.forward[0] + dy * v.forward[1] + dz * v.forward[2];
      const nx = x < 0 ? left : right;
      far = Math.max(far, v.f * Math.max(Math.abs(x) / nx, Math.abs(y) / (y > 0 ? top : bottom)) - z);
    }
    pose.distance = clamp(far, m.extent * (tall ? 1.12 : 1.18), m.range.span * 0.34);
    return pose;
  };
  let best = fit(yaw, tilt);
  if (view !== "resort" || w < 300 || h < 290) return best;
  // Face the ski area from the valley. Where a ridge or the fixed controls
  // would hide a forecast station, try a few nearby bearings on first fit.
  // Never move a station, exaggerate relief or change tilt during exploration.
  const penalty = (pose) => {
    const v = camera(keepClear(pose, m), w, h);
    let cost = 0;
    for (const station of m.stations) {
      const [x, y, z] = v.project(station.at);
      if (
        z <= 10 ||
        x < 10 ||
        y < 108 ||
        x > w - 10 ||
        y > h - 24 ||
        (x > w - 64 && y > h - 222) ||
        (x < 128 && y > h - 86) ||
        !visible(v, station.at, m)
      )
        cost++;
      else if (compact && (x < 62 || x > w - 102 || y > h - 74)) cost += 0.1;
    }
    return cost;
  };
  let score = penalty(best);
  if (score && chosen != null && !compact) {
    // Retain hand-composed bearings on short phones with a little extra space for labels.
    const wider = { ...best, distance: Math.min(m.range.span * 0.34, best.distance * 1.12) };
    return penalty(wider) < score ? wider : best;
  }
  if (score) {
    for (const [angle, pitch] of [
      [-20, tilt],
      [10, tilt],
      [-7, tilt],
      [34, tilt],
      [-34, tilt],
      [9, 22],
      [-15, 22],
      [58, 20],
      [-58, 20],
      [42, 24],
      [-42, 24],
    ]) {
      const option = fit(bearing + angle, pitch);
      const loss = penalty(option);
      if (loss < score) {
        best = option;
        score = loss;
        if (!score) break;
      }
    }
  }
  if (score) {
    const wider = { ...best, distance: Math.min(m.range.span * 0.34, best.distance * 1.28) };
    if (penalty(wider) < score) return wider;
  }
  return best;
}
export function blendCam(a, b, t, easeOut = false) {
  const v = easeOut ? 1 - (1 - t) ** 3 : smooth(t);
  return {
    yaw: a.yaw + turn(a.yaw, b.yaw) * v,
    tilt: mix(a.tilt, b.tilt, v),
    target: a.target.map((x, i) => mix(x, b.target[i], v)),
    distance: mix(a.distance, b.distance, v),
  };
}
export function indexTerrain(m) {
  const points = m.stations.map((s) => s.at),
    network = points.slice();
  const runs = new Map();
  for (const [label, grade, line] of m.runs) {
    if (label && !runs.has(label)) runs.set(label, { label, grade, lines: [] });
    if (label) runs.get(label).lines.push(line);
  }
  for (const rows of [m.runs, m.lifts])
    for (const row of rows) {
      const a = row.at(-1);
      for (let j = 0; j < a.length; j += 2) network.push([a[j], a[j + 1], m.height(a[j], a[j + 1])]);
    }
  const lows = [Infinity, Infinity, Infinity],
    highs = [-Infinity, -Infinity, -Infinity];
  for (const p of network)
    for (let i = 0; i < 3; i++) {
      lows[i] = Math.min(lows[i], p[i]);
      highs[i] = Math.max(highs[i], p[i]);
    }
  const center = lows.map((t, i) => mix(t, highs[i], 0.5));
  let extent = Math.max(highs[0] - lows[0], highs[1] - lows[1]);
  if (network.length <= 3) {
    extent = Math.max(extent, m.detail.span * 0.4);
    network.push(
      [center[0] + extent / 2, center[1], center[2]],
      [center[0] - extent / 2, center[1], center[2]],
    );
  }
  for (const p of m.near) p.at = [p.x, p.y, m.height(p.x, p.y)];
  return Object.assign(m, { network, extent, center, tracks: runs });
}
