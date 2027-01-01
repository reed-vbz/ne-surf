import { clamp, mix } from "./geo.mjs";
import { objectLight, modelColor } from "./shade.mjs";

// Only a separately verified pair of aerial lift terminals can produce a
// model. Cable sag, support spacing and moving carriers are illustrative.
// Keep the mapped XY polyline, including bends and intermediate stations.
const steel = [0.205, 0.257, 0.293],
  silver = [0.56, 0.604, 0.635],
  dark = [0.063, 0.091, 0.119],
  amber = [0.97, 0.391, 0.123],
  glass = [0.126, 0.281, 0.36],
  ice = [0.83, 0.914, 0.951];

function span(a, b) {
  return Math.hypot(b[0] - a[0], b[1] - a[1]);
}

export function ropeway(m, info) {
  const [index, kind, seconds, seats] = info;
  const raw = m.lifts[index]?.[1];
  if (!raw || raw.length < 4 || !["chair_lift", "gondola", "cable_car"].includes(kind)) return;
  const path = [];
  for (let i = 0; i < raw.length; i += 2) {
    const p = raw.slice(i, i + 2);
    if (path.length === 0 || span(p, path.at(-1)) > 0.25) path.push(p);
  }
  if (path.length < 2) return;
  if (m.height(...path[0]) > m.height(...path.at(-1))) path.reverse();
  const cabin = kind !== "chair_lift";
  const width = cabin ? 2.39 : clamp((seats || 4) * 0.475, 1.07, 3.6);
  const gap = cabin ? 2.34 : 0.88 + width * 0.47;
  // Split spans where a long chord could cut through a ridge. Never alter
  // the elevation grid to raise the cable or to form a station platform.
  const nodes = [];
  let length = 0;
  const support = (x, y, terminal) => {
    const z = m.height(x, y);
    const h = terminal ? (cabin ? 4.6 : 3.65) : cabin ? 14.5 : 10.6;
    const old = nodes.at(-1);
    if (old) length += Math.hypot(x - old.x, y - old.y);
    nodes.push({ x, y, foot: z, z: z + h, s: length, terminal });
  };
  support(...path[0], true);
  for (let j = 1; j < path.length; j++) {
    const a = path[j - 1],
      b = path[j],
      n = Math.max(1, Math.ceil(span(a, b) / 128));
    for (let i = 1; i <= n; i++)
      support(mix(a[0], b[0], i / n), mix(a[1], b[1], i / n), j === path.length - 1 && i === n);
  }
  if (length < 55 || length > 12000 || nodes.length > 450) return;
  const legs = [];
  for (let j = 1; j < nodes.length; j++) {
    const a = nodes[j - 1],
      b = nodes[j],
      d = b.s - a.s;
    const dx = (b.x - a.x) / d,
      dy = (b.y - a.y) / d,
      sag = Math.min(d * 0.017, 2.9);
    // Check both cables and the central spine at roughly a metre. A
    // narrower sampling interval than the DEM also catches short banks.
    const steps = Math.max(24, Math.ceil(d));
    for (let n = 0; n <= steps; n++) {
      const f = n / steps;
      const x = mix(a.x, b.x, f),
        y = mix(a.y, b.y, f);
      const z = Math.max(
        m.height(x, y),
        m.height(x + dy * gap, y - dx * gap),
        m.height(x - dy * gap, y + dx * gap),
      );
      const clearance = mix(a.z, b.z, f) - 4 * f * (1 - f) * sag - z;
      const required = (cabin ? 4.42 : 3.68) + 2.7 * Math.sin(Math.PI * f);
      if (clearance < required) {
        a.z += required - clearance;
        b.z += required - clearance;
      }
    }
    if (Math.max(b.z - b.foot, a.z - a.foot) > 52) return;
    const heading = Math.atan2(dy, dx);
    function at(t, side) {
      return [
        mix(a.x, b.x, t) + dy * side,
        mix(a.y, b.y, t) - dx * side,
        mix(a.z, b.z, t) - 4 * t * (1 - t) * sag,
      ];
    }
    legs.push({ a, b, dx, dy, gap, d, at, heading });
  }
  const speed = seconds > 0 ? clamp(length / seconds, 0.65, 7) : cabin ? 4.4 : 2.42;
  const count = kind === "cable_car" ? 1 : Math.max(1, Math.floor(length / (cabin ? 72 : 42)));
  return { index, nodes, legs, width, cabin, length, speed, count };
}

const vertex =
  objectLight +
  `
layout(location=0) in vec3 a;
layout(location=1) in vec3 b;
layout(location=2) in vec3 dimensions;
layout(location=3) in vec3 coat;
uniform float pixel;
void main(){
  vec3 z=normalize(b-a);
  vec3 x=abs(z.z)>.99 ? vec3(cos(dimensions.z),sin(dimensions.z),0.) : normalize(vec3(z.y,-z.x,0.));
  vec3 y=cross(z,x);
  int face=gl_VertexID/6;
  int index=gl_VertexID%6;
  float signZ=(face%2==0)?-1.:1.;
  float u=index==1||index>3?1.:-1.;
  float v=index==2||index==3||index==5?1.:-1.;
  vec3 corner=face<2 ? vec3(signZ,u,v) : (face<4?vec3(u,signZ,v):vec3(u,v,signZ));
  vec3 n=signZ*(face<2?x:(face<4?y:z));
  float depth=dot(.5*(a+b)-eye,dir);
  float visible=clamp(depth*pixel*.82,.0,.31);
  vec3 p=mix(a,b,corner.z*.5+.5)+x*corner.x*max(dimensions.x,visible)*.5
       +y*corner.y*max(dimensions.y,visible)*.5;
  if (casting && (depth>395.||dimensions.x<.065)){gl_Position=vec4(-3.,-3.,0.,1.);return;}
  float sunlit=1.-textureLod(shadeNear,chart(p.xy,spans.x),0.).r;
  vec3 direct=mix(vec3(1.,.984,.931),vec3(1.2,.901,.65),warmth);
  vec3 ambient=vec3(.57,.72,.85)*(.9+.22*n.z);
  vec3 tint=coat*(ambient+direct*(.18+max(0.,dot(n,sun))*.41)*sunlit)+vec3(.016,.028,.044);
  projectModel(p,tint);
}`;

// Free steering or a filmed drop-in can pass directly through a tower.
// Keep the line of sight clear only in the game, including helmet view.
export function blocksRider({ eye, rider, clearRider }, x, y) {
  if (!clearRider) return false;
  const rx = x - rider[0],
    ry = y - rider[1];
  if (Math.abs(rx) > 16 || Math.abs(ry) > 16) return false;
  const dx = eye[0] - rider[0],
    dy = eye[1] - rider[1];
  const t = clamp((rx * dx + ry * dy) / Math.max(0.001, dx * dx + dy * dy), 0, 1);
  return (rx - t * dx) ** 2 + (ry - t * dy) ** 2 < 1.35 ** 2;
}

// One dynamically filled buffer for all visible supports,
// cables and empty carriers. The clock only advances during interaction.
export function lifts(g, link) {
  const bindProgram = link(vertex, modelColor);
  const vao = g.createVertexArray();
  const buffer = g.createBuffer();
  const data = new Float32Array(12 * 12288);
  g.bindVertexArray(vao);
  g.bindBuffer(g.ARRAY_BUFFER, buffer);
  g.bufferData(g.ARRAY_BUFFER, data.byteLength, g.DYNAMIC_DRAW);
  for (let i = 0; i < 4; i++) {
    g.enableVertexAttribArray(i);
    g.vertexAttribPointer(i, 3, g.FLOAT, false, 48, i * 12);
    g.vertexAttribDivisor(i, 1);
  }
  g.bindBuffer(g.ARRAY_BUFFER, null);
  g.bindVertexArray(null);
  let pos = 0,
    clock = 0,
    last = 0;
  function bar(a, b, w, h, paint, angle = 0) {
    if (pos >= data.length) return;
    data.set(a, pos);
    data.set(b, pos + 3);
    data[pos + 6] = w;
    data[pos + 7] = h;
    data[pos + 8] = angle;
    data.set(paint, pos + 9);
    pos += 12;
  }
  function carrier(leg, line, t, side) {
    const [x, y, z] = leg.at(t, leg.gap * side);
    const w = line.width * 0.5,
      dx = leg.dx * side,
      dy = leg.dy * side;
    const p = (a, b, c) => [x + dx * a + dy * b, y + dy * a - dx * b, z + c];
    const pole = (a, b, c, end, r, color) => bar(p(a, b, c), p(a, b, end), r, r, color, leg.heading);
    bar(p(-0.33, 0, 0.025), p(0.33, 0, 0.025), 0.18, 0.18, dark);
    if (line.cabin) {
      pole(0, 0, 0, -0.94, 0.116, steel);
      bar(p(0, 0, -0.91), p(0, 0, -1.15), 1.94, w * 2, ice, leg.heading);
      bar(p(0, 0, -1.15), p(0, 0, -2.46), 1.88, w * 1.96, glass, leg.heading);
      for (const a of [-0.9, 0.9]) for (const b of [-0.94, 0.94]) pole(a, w * b, -1.14, -2.47, 0.079, dark);
      bar(p(0, 0, -2.45), p(0, 0, -2.95), 1.95, w * 2, amber, leg.heading);
      bar(p(0, 0, -2.95), p(0, 0, -3.16), 1.81, w * 1.9, dark, leg.heading);
    } else {
      bar(p(0, 0, 0), p(-0.36, 0, -1.02), 0.082, 0.086, silver);
      bar(p(-0.36, -w, -1.02), p(-0.36, w, -1.02), 0.068, 0.07, silver);
      for (const b of [-w, w]) {
        pole(-0.36, b, -1.02, -2.45, 0.076, steel);
        bar(p(-0.36, b, -2.21), p(0.39, b, -2.21), 0.054, 0.053, silver);
      }
      bar(p(-0.36, -w, -2.24), p(-0.36, w, -2.24), 0.103, 0.46, dark);
      bar(p(-0.36, -w, -2.05), p(-0.36, w, -2.05), 0.116, 0.07, amber);
      bar(p(0, -w, -2.53), p(0, w, -2.53), 0.75, 0.15, dark);
    }
  }
  // Detailed carrier only for the selected terminal, in the same instanced
  // pass as the distant chairs. The seat and athlete share one paused clock.
  function occupied({ station, cable, liftBar, p: feet }, line) {
    const { dx, dy, side, gap, cabin } = station;
    // A cabin waits at the platform while the rider clears its open door.
    if (cabin) cable = Math.min(0, cable);
    const wheel = clamp((cable - 0.43) / gap, 0, Math.PI);
    const c = Math.cos(wheel),
      s = Math.sin(wheel);
    const along = Math.min(cable - 0.43, 0) + gap * s - Math.max(0, cable - 0.43 - Math.PI * gap);
    const across = side * gap * c;
    const x = station.x + dx * along + dy * across;
    const y = station.y + dy * along - dx * across;
    const z = cable < 0 ? feet.z : station.platform;
    const u = dx * c - dy * side * s,
      v = dy * c + dx * side * s;
    const at = (f, r, h) => [x + u * f + v * r, y + v * f - u * r, z + h];
    const cross = (a, b, w, h, color) => bar(at(...a), at(...b), w, h, color, Math.atan2(v, u));
    const beam = (f, h, r, depth, height, color) => cross([f, -r, h], [f, r, h], depth, height, color);
    // Follow the real last span including its sag and terminal headroom.
    // The grip runs up the cable, around the wheel and down the other side.
    const span = line?.legs.at(-1);
    const cableZ = span?.at(clamp(1 + Math.min(0, along) / span.d, 0, 1), 0)[2];
    const rail = Math.max(2.48, (cableZ ?? station.z + (cabin ? 4.6 : 3.65)) - z);
    const mount = ((span?.gap ?? gap) - gap) * side;
    cross([-0.31, mount, rail], [0.31, mount, rail], 0.16, 0.17, dark);
    if (span) {
      const wheelAt = (angle) =>
        span
          .at(1, span.gap * Math.cos(angle))
          .map((val, i) => (i === 2 ? val : val + (i ? dy : dx) * span.gap * Math.sin(angle)));
      let last = wheelAt(0);
      for (let step = 1; step <= 14; step++) {
        const next = wheelAt((step * Math.PI) / 14);
        bar(last, next, 0.115, 0.115, dark);
        last = next;
      }
    }
    if (cabin) {
      // Open upper-station doors. Keep the central opening and skis clear.
      const { ramp } = station;
      for (let i = 1; i < ramp.length; i++) {
        const [a, b, h] = ramp[i - 1],
          [e, f, k] = ramp[i];
        const length = Math.hypot(e - a, f - b);
        if (length < 0.001) continue;
        // Overlap the planks on the outside of each turn, including the
        // approach to a tight switchback on a sidehill.
        const right = (f - b) / length,
          north = (a - e) / length;
        const point = (t, w, down) => [
          mix(a, e, t) + right * w,
          mix(b, f, t) + north * w,
          mix(h, k, t) - down,
        ];
        const lap = Math.min(0.85, 0.17 / length);
        const head = i === 1 ? 0 : -lap,
          tail = i + 1 === ramp.length ? 1 : 1 + lap;
        bar(point(head, 0, 0.096), point(tail, 0, 0.096), 2.16, 0.17, silver);
        for (const edge of [-1.08, 1.08]) {
          bar(point(head, edge, 0.16), point(tail, edge, 0.16), 0.095, 0.31, steel);
          bar(point(head, edge, 0.014), point(tail, edge, 0.014), 0.082, 0.035, amber);
          if (i % 5 === 1) bar(point(0, edge, 0.21), point(0, edge, 3.6), 0.115, 0.115, steel);
        }
      }
      cross([0, mount, rail], [0, 0, 2.21], 0.12, 0.12, steel);
      beam(0, 2.23, 1.24, 2.24, 0.16, ice);
      beam(0, -0.08, 1.22, 2.16, 0.16, steel);
      beam(-1, 0.31, 1.16, 0.125, 0.62, amber);
      beam(-1, 0.79, 1.16, 0.085, 0.36, glass);
      beam(-0.78, 0.4, 1.08, 0.37, 0.13, dark);
      beam(-0.92, 0.72, 1.08, 0.105, 0.44, dark);
      beam(-1, 0.98, 1.16, 0.076, 0.066, silver);
      beam(-1, 1.99, 1.16, 0.084, 0.31, glass);
      for (const r of [-0.43, 0.43]) cross([-1, r, 0.94], [-1, r, 2.14], 0.052, 0.052, steel);
      for (const f of [0.82, 0.92, 1.02]) beam(f, 0.004, 1.11, 0.045, 0.012, silver);
      for (const r of [-1.16, 1.16]) {
        cross([-1, r, 0.31], [0.79, r, 0.31], 0.09, 0.62, amber);
        cross([-1, r, 0.76], [0.79, r, 0.76], 0.075, 0.28, glass);
        cross([-1, r, 0.91], [0.79, r, 0.91], 0.085, 0.056, silver);
        cross([-1, r, 2], [0.79, r, 2], 0.075, 0.32, dark);
        for (const f of [-1, -0.26, 0.79]) cross([f, r, 0], [f, r, 2.18], 0.08, 0.08, silver);
      }
      return;
    }
    cross([0.03, mount, rail], [-0.28, 0, 2.13], 0.082, 0.09, silver);
    beam(-0.28, 2.13, 0.996, 0.078, 0.076, silver);
    beam(-0.04, 0.364, 1, 0.55, 0.095, steel);
    beam(-0.29, 0.747, 0.993, 0.105, 0.59, steel);
    beam(-0.281, 1.03, 1, 0.119, 0.039, amber);
    // Padded seat sections, backrests, side rails and pivoting safety bar.
    for (const r of [-0.663, 0, 0.663]) {
      cross([-0.025, r - 0.318, 0.449], [-0.025, r + 0.318, 0.449], 0.54, 0.106, dark);
      cross([-0.218, r - 0.319, 0.775], [-0.218, r + 0.319, 0.775], 0.091, 0.397, dark);
    }
    const theta = -0.16 + 1.93 * liftBar;
    const a = -0.28 + 0.94 * Math.cos(theta),
      h = 1.071 + 0.94 * Math.sin(theta);
    for (const r of [-0.982, 0.982]) {
      cross([-0.28, r, 0.34], [-0.28, r, 2.15], 0.057, 0.06, silver);
      cross([-0.28, r, 1.071], [a, r, h], 0.048, 0.05, steel);
      cross([-0.28, r, 0.36], [0.21, r, 0.36], 0.069, 0.059, silver);
      cross([-0.28, r, 1.01], [-0.28, r, 1.13], 0.098, 0.096, dark);
    }
    beam(a, h, 1.01, 0.053, 0.059, amber);
    for (const r of [-0.67, 0, 0.67]) cross([a, r - 0.186, h], [a, r + 0.186, h], 0.07, 0.075, dark);
  }
  function draw(lines, params, now, moving, shadows, departure) {
    if (moving && last) clock += Math.min(80, Math.max(0, now - last)) / 1000;
    last = moving ? now : 0;
    pos = 0;
    if (departure)
      occupied(
        departure,
        lines.find((line) => line.index === departure.station.index),
      );
    const [ex, ey] = params.eye;
    for (const line of lines) {
      const interval = line.length / line.count;
      const shift = (clock * line.speed + interval * 0.37) % interval;
      for (const leg of line.legs) {
        const { a, b, d, at, gap } = leg;
        if (Math.hypot(a.x - ex, a.y - ey) > d + 1100) continue;
        const support = (n, t) => {
          const [x, y, z] = at(t, 0);
          if (!blocksRider(params, x, y)) {
            bar([x, y, n.foot - 1.6], [x, y, z - 0.3], 0.52, 0.52, steel);
            bar([x, y, z - 2], [x, y, z - 1.73], 0.57, 0.57, amber);
          }
          bar(at(t, -gap - 0.36), at(t, gap + 0.36), 0.39, 0.34, steel);
          for (const s of [-1, 1]) {
            const [u, v] = at(t, s * gap);
            bar(
              [u - leg.dx * 0.97, v - leg.dy * 0.97, z],
              [u + leg.dx * 0.97, v + leg.dy * 0.97, z],
              0.28,
              0.32,
              dark,
            );
          }
          if (n.terminal) {
            bar([x, y, z + 0.14], [x, y, z + 0.8], 7.35, 2 * gap + 1.25, steel, leg.heading);
            bar([x, y, z + 0.8], [x, y, z + 0.98], 7.45, 2 * gap + 1.37, ice, leg.heading);
          }
        };
        support(a, 0);
        if (b.terminal) support(b, 1);
        for (const side of [-1, 1]) {
          let v = at(0, side * gap);
          const steps = Math.max(2, Math.ceil(d / 13));
          for (let j = 1; j <= steps; j++) {
            const u = at(j / steps, side * gap);
            bar(v, u, 0.052, 0.052, dark);
            v = u;
          }
          const offset = side === 1 ? shift : interval - shift;
          for (let s = Math.ceil((a.s - offset) / interval) * interval + offset; s < b.s; s += interval) {
            if (s < 2 || s > line.length - 2) continue;
            if (departure && line.index === departure.station.index && s > line.length - 15) continue;
            carrier(leg, line, (s - a.s) / d, side);
          }
        }
      }
    }
    if (!pos) return;
    g.bindVertexArray(vao);
    g.bindBuffer(g.ARRAY_BUFFER, buffer);
    g.bufferSubData(g.ARRAY_BUFFER, 0, data, 0, pos);
    const uniforms = { ...params, pixel: 2 / (params.viewport[1] * params.fit[1]), casting: false };
    if (shadows) {
      g.enable(g.BLEND);
      g.blendFunc(g.SRC_ALPHA, g.ONE_MINUS_SRC_ALPHA);
      g.depthMask(false);
      bindProgram({ ...uniforms, casting: true });
      g.drawArraysInstanced(g.TRIANGLES, 0, 36, pos / 12);
      g.depthMask(true);
      g.disable(g.BLEND);
    }
    bindProgram(uniforms);
    g.drawArraysInstanced(g.TRIANGLES, 0, 36, pos / 12);
    g.bindBuffer(g.ARRAY_BUFFER, null);
    g.bindVertexArray(null);
  }
  function dispose() {
    g.deleteVertexArray(vao);
    g.deleteBuffer(buffer);
  }
  return { draw, dispose };
}
