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
  function draw(lines, params, now, moving, shadows) {
    if (moving && last) clock += Math.min(80, Math.max(0, now - last)) / 1000;
    last = moving ? now : 0;
    pos = 0;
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
