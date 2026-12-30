import { common } from "./shade.mjs";

// A light-catching snow material, never a groomed/open status. Place it
// only alongside existing open run lines. The normal at a shared vertex is
// continuous, keeping the grain registered through bends as the lens moves.
// Batches of nearby samples can be skipped entirely on the CPU.
export function swaths(paths) {
  const parts = [];
  let count = 0;
  for (const line of paths) {
    for (let i = 2; i < line.length; i += 2) {
      const d = Math.hypot(line[i] - line[i - 2], line[i + 1] - line[i - 1]);
      count += Math.ceil(d / 3);
    }
  }
  const data = new Float32Array(count * 8);
  let k = 0;
  for (const line of paths) {
    let first = k,
      lowX = Infinity,
      lowY = Infinity,
      highX = -Infinity,
      highY = -Infinity;
    function end() {
      if (k > first) parts.push({ first: first / 8, count: (k - first) / 8, lowX, lowY, highX, highY });
      first = k;
      lowX = lowY = Infinity;
      highX = highY = -Infinity;
    }
    for (let i = 2; i < line.length; i += 2) {
      const x = line[i - 2],
        y = line[i - 1],
        dx = line[i] - x,
        dy = line[i + 1] - y;
      const d = Math.hypot(dx, dy);
      if (!d) continue;
      const right = Math.min(line.length - 2, i + 2),
        left = Math.max(0, i - 4);
      const ax = line[i] - line[left],
        ay = line[i + 1] - line[left + 1];
      const bx = line[right] - x,
        by = line[right + 1] - y;
      const a = Math.max(0.001, Math.hypot(ax, ay)),
        b = Math.max(0.001, Math.hypot(bx, by));
      const n = Math.ceil(d / 3);
      for (let j = 0; j < n; j++) {
        for (let side = 0; side < 2; side++) {
          const t = (j + side) / n,
            u = x + t * dx,
            v = y + t * dy;
          lowX = Math.min(lowX, u);
          highX = Math.max(highX, u);
          lowY = Math.min(lowY, v);
          highY = Math.max(highY, v);
          data[k++] = u;
          data[k++] = v;
          data[k++] = (-ay / a) * (1 - t) - (by / b) * t;
          data[k++] = (ax / a) * (1 - t) + (bx / b) * t;
        }
        if (k - first >= 8 * 96) end();
      }
    }
    end();
  }
  return { data, parts };
}

const vertex =
  common +
  `
layout(location=0) in vec4 startCut;
layout(location=1) in vec4 endCut;
uniform sampler2D canopy;
uniform vec2 woodNear;
uniform sampler2D lanes;
uniform vec3 pathBox;
uniform float terrainDistance;
out vec3 snow;
void main(){
 float x=float(gl_VertexID/2-2)*3.7;
 vec4 cp=gl_VertexID%2==0?startCut:endCut;
 vec2 at=cp.xy+cp.zw*x;
 vec2 uv=chart(at,spans.x);
 float height=textureLod(canopy,uv*woodNear,0.).r*51.-6.;
 float openBank=textureLod(lanes,chart(at-pathBox.xy,pathBox.z),0.).b;
 float cover=1.-smoothstep(.75,3.7,height);
 cover*=smoothstep(-2.,0.,height);
 cover*=1.-smoothstep(.45,.49,rangeOf(uv-.5));
 float width=3.8+3.6*smoothstep(.7,.94,openBank);
 cover*=1.-smoothstep(width-2.6,width+.1,abs(x));
 vec3 p=vec3(at,ground(at))-eye;
 float z=dot(p,dir);
 float fade=(1.-smoothstep(135.,335.,z))*(1.-smoothstep(210.,410.,terrainDistance));
 gl_Position=vec4(dot(p,rightV)*fit.x,dot(p,upV)*fit.y+principal*z,1.00012*z-14.-14.*min(.14,.45/max(7.,z)),z);
 snow=vec3(x,cover*fade,dot(sun.xy,cp.zw));
}`;
const fragment = `#version 300 es
precision highp float;
in vec3 snow;
out vec4 color;
void main(){
 float x=snow.x;
 float px=fwidth(x);
 // Analytic anti-aliasing. The finest ridges vanish well before they
 // could turn into a moving grid, even at a low grazing angle.
 float inner=1.-smoothstep(.027,.073,px);
 float seam=1.-smoothstep(.12,.62,px);
 float crossLight=.32+.68*abs(snow.z);
 float rib=inner*(cos(x*38.)-.35*cos(x*76.));
 float roll=cos(x*2.035);
 float bank=smoothstep(.77,1.,roll)*seam;
 float lift=(.089*rib+.085*bank+.024*roll)*crossLight;
 float strength=(.75+smoothstep(.0,1.,abs(x))*.25)*snow.y;
 vec3 tint=lift<0.?vec3(.071,.18,.29):vec3(.98,.99,1.);
 color=vec4(tint,abs(lift)*strength);
}`;

// Only allocate the strip buffer when a close-up of a mapped piste is
// requested. One bounded draw for all visible chunks. Never allocate GL
// objects while moving, nor add a texture or a per-mountain download.
export function snowGrain(gl, link) {
  let vao,
    buffer,
    applySnow,
    parts = [],
    store,
    length = 0;
  function set(paths) {
    if (!paths.length) return;
    const { data, parts: groups } = swaths(paths);
    if (!data.length) return;
    applySnow = link(vertex, fragment);
    vao = gl.createVertexArray();
    buffer = gl.createBuffer();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    for (let i = 0; i < 2; i++) {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 32, i * 16);
      gl.vertexAttribDivisor(i, 1);
    }
    parts = groups;
    store = data;
    gl.bufferData(gl.ARRAY_BUFFER, Math.min(data.byteLength, nearby.byteLength), gl.DYNAMIC_DRAW);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }
  let oldX = -Infinity,
    oldY = -Infinity;
  const nearby = new Float32Array(8 * 4096);
  function draw(params) {
    if (!store) return;
    const [x, y] = params.eye;
    if (Math.abs(x - oldX) > 50 || Math.abs(y - oldY) > 50) {
      oldX = x;
      oldY = y;
      length = 0;
      for (const p of parts) {
        if (p.lowX > x + 410 || p.lowY > y + 410 || p.highX < x - 410 || p.highY < y - 410) continue;
        if (p.count + length > 4096) break;
        nearby.set(store.subarray(8 * p.first, 8 * (p.first + p.count)), 8 * length);
        length += p.count;
      }
      if (length) {
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, nearby, 0, 8 * length);
        gl.bindBuffer(gl.ARRAY_BUFFER, null);
      }
    }
    if (!length) return;
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    gl.bindVertexArray(vao);
    applySnow(params);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 10, length);
    gl.bindVertexArray(null);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
  }
  function dispose() {
    if (vao) gl.deleteVertexArray(vao);
    if (buffer) gl.deleteBuffer(buffer);
    store = vao = buffer = null;
  }
  return { set, draw, dispose };
}
