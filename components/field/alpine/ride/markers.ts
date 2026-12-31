import { type Course, type Sample, type XYZ, clamp } from "./course";
import { type Kit, project, header, cameraUniforms, add, color, type Uniforms } from "./gl";
import type { Downhill } from "./physics";

const vs =
  header +
  cameraUniforms +
  project +
  `
layout(location=0)in vec3 p;
layout(location=1)in vec4 cloth;
layout(location=2)in float mark;
uniform float clock, progress;
out vec4 tint;
void main(){
 vec3 at=p;
 if(abs(mark)>.01)at.xy+=vec2(.034,.052)*mark*sin(clock*3.+at.z*4.+at.y);
 gl_Position=project(at);
 tint=vec4(mix(cloth.rgb,vec3(.68,.789,.872),smoothstep(32.,184.,gl_Position.w)),cloth.a);
}
`;
const fs =
  header +
  `
in vec4 tint;
out vec4 frag;
void main(){frag=tint;}
`;
type Body = (position: XYZ, start: number) => void;

// Gate poles, flexible pennants, route stakes, and a checked finish. All
// intervals are game distances, not real course markers at the ski area.
export function flags(kit: Kit) {
  const g = kit.g,
    draw = kit.program(vs, fs);
  const out = new Float32Array(8 * 12000);
  const mesh = kit.buffer([3, 4, 1], out, true);
  const orange = color("#ff5924"),
    blue = color("#107fd3"),
    white = color("#f5faff"),
    dark = color("#142d43");
  let num = 0;
  function append(p: XYZ, a: XYZ, alpha: number, f: number) {
    if (num >= out.length) return;
    out[num++] = p[0];
    out[num++] = p[1];
    out[num++] = p[2];
    out[num++] = a[0];
    out[num++] = a[1];
    out[num++] = a[2];
    out[num++] = alpha;
    out[num++] = f;
  }
  function at(point: Sample) {
    const { x, y, z, dx, dy } = point;
    const pt = (a: number, b: number, c = 0): XYZ => [x + dy * a + dx * c, y - dx * a + dy * c, z + b];
    function rect(x: number, y: number, w: number, h: number, dye: XYZ, depth = 0, wave = 0, opacity = 1) {
      const a = pt(x, y, depth),
        b = pt(x + w, y, depth),
        c = pt(x + w, y + h, depth),
        d = pt(x, y + h, depth);
      append(a, dye, opacity, 0);
      append(b, dye, opacity, wave);
      append(c, dye, opacity, wave);
      append(a, dye, opacity, 0);
      append(c, dye, opacity, wave);
      append(d, dye, opacity, 0);
    }
    return { pt, rect };
  }
  function post(c: Course, d: number, offset: number, fabric: XYZ, tall = 2.4, s = Math.sign(offset) || 1) {
    const { rect } = at(c.sample(d, offset));
    rect(-0.048, -0.18, 0.096, tall + 0.22, dark);
    rect(-0.031, 0.07, 0.062, tall - 0.1, fabric, -0.006);
    rect(-0.042, 0.3, 0.084, 0.13, white, -0.009);
    if (tall < 1.8) {
      rect(-0.058, 0.81, 0.116, 0.225, orange, -0.01);
      return;
    }
    rect(0, tall * 0.51, 0.54 * s, tall * 0.48, fabric, -0.01, 1);
    rect(0, tall * 0.52, 0.54 * s, 0.055, white, -0.023, 1);
    rect(0, tall * 0.951, 0.54 * s, 0.055, white, -0.023, 1);
    rect(0, tall * 0.641, 0.54 * s, 0.043, white, -0.03, 1);
  }
  function finish(c: Course) {
    const d = c.line.length,
      a = c.sample(d, -4.7),
      b = c.sample(d, 4.7);
    const h = Math.max(a.z, b.z) + 3.85;
    const left = at(a),
      right = at(b);
    for (const [pole, q] of [
      [left, a],
      [right, b],
    ] as const) {
      pole.rect(-0.107, -0.2, 0.214, h - q.z + 0.9, dark);
      pole.rect(-0.093, 0, 0.186, 1.65, orange, -0.012);
      pole.rect(-0.069, 1.7, 0.138, h - q.z - 1.68, white, -0.014);
    }
    left.rect(0, h - a.z, 9.4, 0.72, dark);
    for (let i = 0; i < 32; i++)
      for (let j = 0; j < 2; j++) {
        if ((i + j) % 2 === 0)
          left.rect((i * 9.4) / 32, h - a.z + 0.07 + j * 0.29, 9.4 / 32, 0.29, white, -0.012);
      }
    left.rect(0, h - a.z + 0.65, 9.4, 0.07, orange, -0.014);
  }
  function markers(c: Course, run: Downhill) {
    const from = Math.max(0, run.s - 15),
      to = Math.min(c.line.length, run.s + 148);
    // Edge stakes provide parallax even on a wide glade.
    for (let d = Math.ceil(from / 24) * 24; d < to; d += 24)
      for (const sign of [-1, 1]) {
        post(c, d, sign * (c.width + 0.65), dark, 1.24);
      }
    if (run.mode === "gates")
      for (let i = Math.max(0, run.gate - 1); i < c.gates.length; i++) {
        const gate = c.gates[i];
        if (gate.at > to) break;
        if (gate.at < from) continue;
        const fabric = i % 2 ? blue : orange;
        post(c, gate.at, gate.offset - gate.radius, fabric, 2.4, -1);
        post(c, gate.at, gate.offset + gate.radius, fabric, 2.4, 1);
        const a = c.sample(gate.at, gate.offset - gate.radius),
          b = c.sample(gate.at, gate.offset + gate.radius);
        const s = 0.06;
        const make: Body = (p, side) =>
          append(add(p, [gate.point.dx, gate.point.dy, 0], 0.25 * side), fabric, 0.63, 0);
        const left: XYZ = [a.x, a.y, a.z + s],
          right: XYZ = [b.x, b.y, b.z + s];
        make(left, 1);
        make(left, -1);
        make(right, 1);
        make(right, 1);
        make(left, -1);
        make(right, -1);
      }
    if (to >= c.line.length) finish(c);
  }
  const track: Array<{ p: Sample; at: number; size: number }> = [];
  let last = 0;
  function tracks(c: Course, run: Downhill, p: Sample) {
    if (run.s === 0 || run.s < last) {
      track.length = 0;
      last = 0;
    }
    if (run.s - last > 0.43) {
      track.push({ p, at: run.s, size: run.jump > 0.1 ? 0 : 1 });
      last = run.s;
      if (track.length > 58) track.shift();
    }
    for (let j = 1; j < track.length; j++) {
      const a = track[j - 1],
        b = track[j];
      if (!a.size || !b.size) continue;
      for (const q of run.sport === "ski" ? [-0.157, 0.157] : [0]) {
        const half = q ? 0.048 : 0.125;
        const appendPoint = (v: Sample, offset: number, s: number) => {
          const x = q + offset * half;
          append(
            [v.x + x * v.dy, v.y - x * v.dx, v.z + 0.033],
            dark,
            0.27 * clamp(1 - (run.s - s) / 25, 0, 1),
            0,
          );
        };
        appendPoint(a.p, 1, a.at);
        appendPoint(b.p, 1, b.at);
        appendPoint(b.p, -1, b.at);
        appendPoint(b.p, -1, b.at);
        appendPoint(a.p, -1, a.at);
        appendPoint(a.p, 1, a.at);
      }
    }
  }
  return (params: Uniforms, run: Downhill, p: Sample) => {
    num = 0;
    markers(run.course, run);
    tracks(run.course, run, p);
    mesh.upload(num / 8);
    g.enable(g.BLEND);
    g.blendFunc(g.SRC_ALPHA, g.ONE_MINUS_SRC_ALPHA);
    draw(params);
    mesh.draw(num / 8);
    g.disable(g.BLEND);
  };
}
