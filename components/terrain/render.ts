import type { TrailLayer } from "./trails";
import views from "@/data/terrain-trails.json";
import type { Frame, Mesh } from "./mesh";
import type { Triple } from "../mountains/mountainData";
const vertex = `#version 300 es
layout(location=0) in vec3 pos;
layout(location=1) in vec3 normal;
uniform vec4 rotation;
uniform vec4 view;
uniform float centerZ;
uniform vec2 offset;
out vec3 n;
out vec3 point;
out float depth;
void main(){
 vec2 p=vec2(dot(pos.xy-offset, rotation.xy),dot(pos.xy-offset,vec2(-rotation.y,rotation.x)));
 float z=(pos.z-centerZ)*view.z;
 float h=p.y*rotation.z+z*rotation.w;
 depth=p.y*rotation.w-z*rotation.z;
 float w=1.+depth*.62;
 gl_Position=vec4(p.x*view.x,h*view.y+view.w*w,depth,w);
 point=pos;
 n=normal;
}`;
const fragment = `#version 300 es
precision highp float;
in vec3 point;
in vec3 n;
in float depth;
uniform vec3 levels;
uniform vec3 snow;
uniform vec2 focus;
uniform sampler2D routes;
uniform vec3 trailBounds;
uniform bool showTrails;
uniform bool namedRun;
uniform bool topo;
out vec4 color;
float line(float v){
 float w=max(fwidth(v),.0001);
 return (1.-smoothstep(0.,w*.9,abs(fract(v+.5)-.5)))*(1.-smoothstep(.15,.48,w));
}
void main(){
 float h=point.z;
 // Reconstruct the normal from the two measured slopes. Keep the light
 // fixed in world space so a spur stays legible during orbit.
 vec3 N=normalize(vec3(n.xy*1.52,1.));
 float sun=dot(N,normalize(vec3(-.82,.46,.46)));
 float ridge=clamp(n.z*3.1,-.52,.52);
 float height=clamp((h-levels.z)/max(1.,levels.x-levels.z),0.,1.);
 float low=clamp((h-levels.z)/max(1.,levels.y-levels.z),0.,1.);
 float high=clamp((h-levels.y)/max(1.,levels.x-levels.y),0.,1.);
 float inches=mix(mix(snow.z,snow.y,low),snow.x,high);
 // Fade inside the forecast bounds, never imply coverage outside them.
 float feather=clamp((levels.x-levels.z)*.12,2.,110.);
 float available=levels.x>levels.y && levels.y>levels.z
   ? smoothstep(0.,feather,min(h-levels.z,levels.x-h)) : 0.;
 // A linear, bounded color ramp leaves headroom for hillshade, even
 // in heavy snow. Snow and elevation keys use the same stops as these ramps.
 vec3 rock=mix(vec3(.063,.092,.12),vec3(.25,.32,.37),height);
 vec3 frost=mix(vec3(.115,.17,.22),vec3(.155,.28,.41),clamp(inches/3.,0.,1.));
 frost=mix(frost,vec3(.28,.46,.59),clamp((inches-3.)/3.,0.,1.));
 frost=mix(frost,vec3(.79,.87,.92),clamp((inches-6.)/4.,0.,1.));
 vec3 surface=mix(rock,frost,available);
 if(topo) {
   surface=mix(vec3(.07,.105,.13),vec3(.21,.36,.37),smoothstep(0.,.42,height));
   surface=mix(surface,vec3(.55,.50,.40),smoothstep(.38,.77,height));
   surface=mix(surface,vec3(.81,.84,.86),smoothstep(.75,1.,height));
 }
 float light=clamp(.42+.53*sun+ridge*.67+.24*height,.26,1.12);
 surface=surface*light+vec3(.024,.033,.042)*(1.-light);
 surface+=vec3(.26,.28,.29)*max(ridge,0.);
 surface=min(surface,vec3(.86,.9,.94));
 float interval=focus.y;
 float minor=line(h/interval);
 float major=line(h/(4.*interval));
 float intensity=dot(surface,vec3(.21,.72,.07));
 vec3 ink=mix(vec3(.71,.84,.92),vec3(.02,.055,.075),smoothstep(.39,.55,intensity));
 surface=mix(surface,ink,(minor*.23+major*.32)*(showTrails ? .79 : 1.));
 float grid=max(line(point.x*12.),line(point.y*12.));
 surface+=vec3(.021,.03,.035)*grid;
 float d=abs(h-focus.x)/max(1.5,fwidth(h));
 float band=exp(-abs(h-focus.x)/(.9*interval))*.15+.84*(1.-smoothstep(.12,1.15,d));
 // Keep amber exclusive to the selected route when tracing a run.
 surface=mix(surface,namedRun ? vec3(.78,.91,1.) : vec3(1.,.54,.28),band*(namedRun ? .4 : 1.));
 float haze=smoothstep(.15,.58,depth)*.58;
 surface=mix(surface,vec3(.067,.091,.113),haze);
 if(showTrails){
   vec2 uv=(vec2(.5+point.x,.5-point.y)-trailBounds.xy)*trailBounds.z;
   vec4 route=texture(routes,uv,-.25);
   surface=surface*(1.-route.a)+route.rgb;
 }
 float edge=1.-smoothstep(.38,.5,max(abs(point.x),abs(point.y)));
 color=vec4(surface*edge,edge);
}`;
export type Camera = { angle: number; tilt: number; zoom: number };
export function trailView(id: string) {
  const v = (views as Record<string, number[]>)[id];
  return v && { center: v.slice(0, 2), angle: v[2] + 0.16, zoom: Math.min(1.88, v[3] * 1.08), tilt: 0.68 };
}
export function renderer(canvas: HTMLCanvasElement, mesh: Mesh, frame: Frame, levels: Triple, skiCenter?: number[]) {
  const gl = canvas.getContext("webgl2", {
    antialias: false,
    alpha: true,
    powerPreference: "low-power",
    preserveDrawingBuffer: false,
  });
  if (!gl) throw Error("WebGL unavailable");
  const program = gl.createProgram()!;
  for (const [type, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS))
    throw Error(gl.getProgramInfoLog(program) ?? "Shader unavailable");
  gl.useProgram(program);
  const vertices = gl.createBuffer(),
    indices = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, vertices);
  gl.bufferData(gl.ARRAY_BUFFER, mesh.v, gl.STATIC_DRAW);
  for (let i = 0; i < 2; i++) {
    gl.enableVertexAttribArray(i);
    gl.vertexAttribPointer(i, 3, gl.FLOAT, false, 24, i * 12);
  }
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indices);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.indices, gl.STATIC_DRAW);
  gl.enable(gl.DEPTH_TEST);
  const uniform = (s: string) => gl.getUniformLocation(program, s);
  const showTrails = uniform("showTrails"), topo = uniform("topo");
  const bounds = uniform("trailBounds");
  const namedRun = uniform("namedRun");
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  // Keep downhill strokes readable when viewed at a grazing angle.
  const filter = gl.getExtension("EXT_texture_filter_anisotropic");
  if (filter) gl.texParameterf(gl.TEXTURE_2D, filter.TEXTURE_MAX_ANISOTROPY_EXT,
    Math.min(4, gl.getParameter(filter.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  const centerXY = uniform("offset");
  const rotation = uniform("rotation"),
    view = uniform("view"),
    focus = uniform("focus"),
    snow = uniform("snow");
  const center = (levels[0] + levels[2]) * 0.5;
  gl.uniform1f(uniform("centerZ"), center);
  gl.uniform3fv(uniform("levels"), levels);
  const interval = levels[0] - levels[2] > 500 ? 20 : levels[0] - levels[2] > 150 ? 10 : 5;
  return {
    setTrails(layer: TrailLayer | null) {
      if (layer) {
        gl.uniform3fv(bounds, layer.bounds);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, layer.canvas);
        gl.generateMipmap(gl.TEXTURE_2D);
      }
      gl.uniform1i(namedRun, layer?.selected ? 1 : 0);
      gl.uniform1i(showTrails, layer ? 1 : 0);
    },
    center(level: number) {
      if (skiCenter) return skiCenter;
      return mesh.pins[level].slice(0, 2).map((v) => v * 0.64);
    },
    draw(camera: Camera, values: Triple, level: number, offset: number[], contour: number, elevationMode: boolean) {
      gl.uniform1i(topo, elevationMode ? 1 : 0);
      gl.uniform2fv(centerXY, offset);
      const { width: w, height: h } = canvas;
      const cos = Math.cos(camera.angle),
        sin = Math.sin(camera.angle),
        pitch = Math.sin(camera.tilt),
        rise = Math.cos(camera.tilt);
      const s = Math.min(w * 1.7, h * 1.89) * camera.zoom;
      const sx = (2 * s) / w,
        sy = (2 * s) / h,
        sz = 1 / frame.span;
      gl.viewport(0, 0, w, h);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.uniform4f(rotation, cos, sin, pitch, rise);
      gl.uniform4f(view, sx, sy, sz, 0);
      gl.uniform3fv(snow, values);
      gl.uniform2f(focus, contour, interval);
      gl.drawElements(gl.TRIANGLES, mesh.indices.length, gl.UNSIGNED_SHORT, 0);
      const [px, py, e] = mesh.pins[level],
        x = px - offset[0],
        y = py - offset[1];
      const forward = -sin * x + cos * y,
        z = (e - center) * sz;
      const scale = 1 + 0.62 * (forward * rise - z * pitch);
      return {
        x: 0.5 + (0.5 * sx * (x * cos + y * sin)) / scale,
        y: 0.5 - (0.5 * sy * (forward * pitch + z * rise)) / scale,
      };
    },
    destroy() {
      gl.deleteTexture(texture);
      gl.deleteBuffer(vertices);
      gl.deleteBuffer(indices);
      gl.deleteProgram(program);
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}
