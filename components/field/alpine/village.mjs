import { objectLight } from "./shade.mjs";

// Extrude the original roof polygons, including courtyards. Heights in the
// vector source are display estimates. Sit each wall just below grade and
// keep a level roof as the finer DEM arrives. Never flatten the survey.
export function structures(m, buildings, ranges) {
  const vertices = [];
  for (const [height, uv, holes, tris] of buildings) {
    const xy = [],
      levels = [];
    for (let i = 0; i < uv.length; i += 2) {
      const x = (uv[i] / 65535 - 0.5) * m.detail.span;
      const y = (0.5 - uv[i + 1] / 65535) * m.detail.span;
      xy.push([x, y]);
      levels.push(m.height(x, y));
    }
    const low = Math.min(...levels),
      high = Math.max(...levels);
    if (!Number.isFinite(low + high) || high - low > Math.max(height * 1.64, 14)) continue;
    if (ranges) {
      const east = xy.map(([x]) => x),
        north = xy.map(([, y]) => y);
      ranges.push({
        first: vertices.length / 8,
        x0: Math.min(...east),
        x1: Math.max(...east),
        y0: Math.min(...north),
        y1: Math.max(...north),
      });
    }
    const roof = Math.max(high + 1.65, levels.reduce((n, z) => n + z, 0) / levels.length + height);
    const tint = 0.5 + 0.5 * Math.sin(uv[0] * 7.13 + uv[1] * 9.59);
    // Only place a small ridge on single, nearly rectangular footprints.
    // Keep complex roof plans, offsets and inner courtyards intact.
    let pitched = false;
    if (xy.length === 4 && !holes.length) {
      const length = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
      const mid = (a, b) => [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5];
      const [a, b, c, d] = length(xy[0], xy[1]) > length(xy[1], xy[2]) ? xy : [xy[1], xy[2], xy[3], xy[0]];
      const width = length(b, c),
        len = length(a, b);
      if (
        width > 3 &&
        width < 24 &&
        len < 57 &&
        Math.abs(width - length(a, d)) < width * 0.08 &&
        Math.abs(len - length(c, d)) < width * 0.08 &&
        Math.abs(length(a, c) - length(b, d)) < width * 0.13
      ) {
        pitched = true;
        const left = mid(a, d),
          right = mid(b, c),
          rise = Math.min(width * 0.196, height * 0.41, 3.1);
        const vec = (p, q) => [(q[0] - p[0]) / length(p, q), (q[1] - p[1]) / length(p, q)];
        const s = (2 * rise) / width,
          k = 1 / Math.sqrt(1 + s * s);
        const face = (p, q, r, w) => {
          const [u, v] = vec(r, p);
          const normal = [u * s * k, v * s * k, k];
          for (const t of [p, q, w, w, r, p]) {
            const up = t === r || t === w;
            vertices.push(...t, roof + (up ? rise : 0), ...normal, tint, 0);
          }
        };
        face(a, b, left, right);
        face(d, c, left, right);
        const gable = (p, q, t, o) => {
          const [dx, dy] = vec(o, t);
          for (const vertex of [p, q, t]) {
            const dz = vertex === t ? rise : 0;
            vertices.push(...vertex, roof + dz, dx, dy, 0, tint, -dz);
          }
        };
        gable(a, d, left, right);
        gable(b, c, right, left);
      }
    }
    if (!pitched) for (const i of tris) vertices.push(...xy[i], roof, 0, 0, 1, tint, 0);
    const rings = [0, ...holes, xy.length];
    for (let r = 1; r < rings.length; r++) {
      const start = rings[r - 1],
        end = rings[r];
      const next = (i) => (i + 1 === end ? start : i + 1);
      let area = 0;
      for (let i = start; i < end; i++) {
        const [x, y] = xy[i],
          [u, v] = xy[next(i)];
        area += x * v - y * u;
      }
      const flip = (r === 1 ? 1 : -1) * Math.sign(area);
      for (let i = start; i < end; i++) {
        const a = xy[i],
          b = xy[next(i)];
        const dx = b[0] - a[0],
          dy = b[1] - a[1],
          d = Math.hypot(dx, dy);
        if (d < 0.025) continue;
        const point = (p, z) => vertices.push(...p, z, (flip * dy) / d, (-flip * dx) / d, 0, tint, roof - z);
        point(a, low - 1);
        point(a, roof);
        point(b, roof);
        point(a, low - 1);
        point(b, roof);
        point(b, low - 1);
      }
    }
  }
  return new Float32Array(vertices);
}

const vertex =
  objectLight +
  `
layout(location=0) in vec3 position;
layout(location=1) in vec3 normal;
layout(location=2) in float tint;
layout(location=3) in float below;
out vec4 facade;
void main(){
 float sky=1.-textureLod(shadeNear,chart(position.xy,spans.x),0.).r;
 vec3 snow=mix(vec3(.737,.819,.892),vec3(.97,.982,.993),tint);
 vec3 wood=mix(vec3(.196,.239,.272),vec3(.46,.302,.204),tint);
 float side=dot(normal,sun);
 vec3 material=normal.z>.5?snow:wood;
 vec2 uv=normal.z>.5?position.xy:vec2(dot(position.xy,vec2(-normal.y,normal.x)),below);
 facade=vec4(uv,normal.z,tint);
 vec3 sunColor=mix(vec3(1.,.977,.948),vec3(1.16,.885,.683),warmth);
 vec3 light=vec3(.401,.57,.727)*(.90+.119*normal.z);
 light+=sky*(.085+.70*max(0.,side))*sunColor;
 projectModel(position,light*material+vec3(.018,.024,.033));
}`;

// Timber cladding, recessed windows and snow-capped eaves. Metric
// coordinates keep the finish still while orbiting. Fade each frequency
// before it gets smaller than a screen pixel to prevent moiré.
const finish = `#version 300 es
precision highp float;
in vec4 pigment;
in vec4 facade;
uniform bool casting;
uniform float warmth;
out vec4 color;
float band(float x,float width,float aa){
 return 1.-smoothstep(width-aa,width+aa,abs(x));
}
void main(){
 if(casting){color=pigment;return;}
 vec3 c=pigment.rgb;
 vec2 uv=facade.xy;
 vec2 edge=max(fwidth(uv),vec2(.006));
 float footprint=max(edge.x,edge.y);
 if(facade.z>.5){
  float panels=band(fract(uv.x*1.82)-.5,.083,edge.x*1.75)*(1.-smoothstep(.04,.38,edge.x));
  float dust=.013*sin(uv.x*1.7+sin(uv.y))+.018*sin(uv.x*.78+uv.y*.593);
  c*=1.-panels*.085+dust*(1.-smoothstep(.2,2.,footprint));
 }else{
  float spacing=2.37+facade.w*.81;
  vec2 pitch=vec2(spacing,3.32);
  vec2 cell=(uv+vec2(0.,-.42))/pitch;
  vec2 xy=(fract(cell)-.5)*pitch;
  float fade=1.-smoothstep(.46,2.04,footprint);
  float seam=band(fract(uv.x*4.2)-.5,.062,edge.x*4.2);
  c*=1.-.20*seam*(1.-smoothstep(.06,.21,edge.x));
  c*=1.-.38*band(xy.y-1.48,.115,edge.y)*fade;
  c*=.56+.44*smoothstep(.04,.93,abs(uv.y));
  float win=band(xy.x,.856,edge.x)*band(xy.y,.82,edge.y)*smoothstep(.25,.98,uv.y)*fade;
  float glass=band(xy.x,.752,edge.x)*band(xy.y,.70,edge.y);
  glass*=1.-band(xy.x,.057,edge.x)*fade;
  float pane=fract(sin(dot(floor(cell), vec2(13.323,25.831)))*1607.);
  vec3 sky=mix(vec3(.257,.367,.451),vec3(.065,.144,.214),smoothstep(-.61,.53,xy.y));
  vec3 window=mix(sky,vec3(.968,.693,.392),step(.68,pane)*(.38+.50*warmth));
  c=mix(c,mix(vec3(.036,.058,.078),window,glass),win);
  c=mix(c,vec3(.742,.848,.909),band(uv.y,.142,edge.y)*fade);
 }
 color=vec4(c,1.);
}`;

// A mapped lift terminal can itself be a building. Its roof and walls
// would enclose the camera. Keep the original building on the map and
// in flyovers. In game, omit just the structures on the unload or sight
// line, including their shadows, without rebuilding the village mesh.
export function blocksExit(b, x, y, u, v, pad) {
  return (
    Math.max(x, u) >= b.x0 - pad &&
    Math.min(x, u) <= b.x1 + pad &&
    Math.max(y, v) >= b.y0 - pad &&
    Math.min(y, v) <= b.y1 + pad
  );
}

export function blocksLanding(b, pad) {
  if (blocksExit(b, pad[0], pad[1], pad[0], pad[1], pad[2])) return true;
  if (!blocksExit(b, pad[0], pad[1], pad[0], pad[1], 60)) return false;
  for (let j = 4; j < pad.length; j += 4) {
    const x = pad[j],
      y = pad[j + 1];
    if (blocksExit(b, x, y, x + pad[j + 2], y + pad[j + 3], pad[3])) return true;
  }
  return false;
}

export function lodges(g, link) {
  const ranges = [];
  const visible = [];
  const bindProgram = link(vertex, finish);
  const vao = g.createVertexArray();
  const buffer = g.createBuffer();
  let count = 0;
  g.bindVertexArray(vao);
  g.bindBuffer(g.ARRAY_BUFFER, buffer);
  for (let i = 0; i < 4; i++) {
    g.enableVertexAttribArray(i);
    g.vertexAttribPointer(i, i >= 2 ? 1 : 3, g.FLOAT, false, 32, [0, 12, 24, 28][i]);
  }
  g.bindBuffer(g.ARRAY_BUFFER, null);
  g.bindVertexArray(null);
  return {
    place(m, buildings) {
      ranges.length = 0;
      const data = structures(m, buildings, ranges);
      count = data.length / 8;
      g.bindBuffer(g.ARRAY_BUFFER, buffer);
      g.bufferData(g.ARRAY_BUFFER, data, g.STATIC_DRAW);
      g.bindBuffer(g.ARRAY_BUFFER, null);
    },
    draw(params, shadows) {
      if (!count) return;
      visible.length = 0;
      let from = 0;
      if (params.clearRider) {
        const { rider, eye, stationExit: pad } = params;
        for (let i = 0; i < ranges.length; i++) {
          const b = ranges[i];
          if (!blocksExit(b, rider[0], rider[1], eye[0], eye[1], 2.2) && !blocksLanding(b, pad)) continue;
          if (b.first > from) visible.push(from, b.first - from);
          from = ranges[i + 1]?.first ?? count;
        }
      }
      if (from < count) visible.push(from, count - from);
      if (!visible.length) return;
      function paint() {
        for (let j = 0; j < visible.length; j += 2) g.drawArrays(g.TRIANGLES, visible[j], visible[j + 1]);
      }
      g.bindVertexArray(vao);
      if (shadows) {
        g.depthMask(false);
        g.enable(g.BLEND);
        g.blendFunc(g.SRC_ALPHA, g.ONE_MINUS_SRC_ALPHA);
        bindProgram({ ...params, casting: true });
        paint();
        g.depthMask(true);
        g.disable(g.BLEND);
      }
      bindProgram({ ...params, casting: false });
      paint();
      g.bindVertexArray(null);
    },
    dispose() {
      g.deleteVertexArray(vao);
      g.deleteBuffer(buffer);
    },
  };
}
