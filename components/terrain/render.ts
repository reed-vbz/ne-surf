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
uniform bool showTrails;
out vec4 color;
float line(float v){
 float w=max(fwidth(v),.0001);
 return (1.-smoothstep(0.,w*.9,abs(fract(v+.5)-.5)))*(1.-smoothstep(.15,.48,w));
}
void main(){
 float h=point.z;
 vec3 N=normalize(vec3(n.xy*1.35,n.z));
 float sun=max(dot(N,normalize(vec3(-.88,.38,.45))),0.);
 float height=clamp((h-levels.z)/max(1.,levels.x-levels.z),0.,1.);
 float low=clamp((h-levels.z)/max(1.,levels.y-levels.z),0.,1.);
 float high=clamp((h-levels.y)/max(1.,levels.x-levels.y),0.,1.);
 float inches=mix(mix(snow.z,snow.y,low),snow.x,high);
 // Fade inside the forecast bounds, never imply coverage outside them.
 float feather=clamp((levels.x-levels.z)*.025,1.,18.);
 float available=levels.x>levels.y && levels.y>levels.z
   ? smoothstep(0.,feather,min(h-levels.z,levels.x-h)) : 0.;
 float cover=(1.-exp(-max(0.,inches)*.24))*available;
 vec3 rock=mix(vec3(.054,.114,.157),vec3(.24,.36,.44),height);
 vec3 ice=mix(vec3(.08,.38,.63),vec3(.78,.95,1.),sqrt(cover));
 vec3 surface=mix(rock,ice,sqrt(cover));
 surface*=.38+sun*.94;
 surface+=vec3(.055,.108,.14)*(1.-N.z);
 float interval=focus.y;
 float contours=line(h/interval)*.18+line(h/(5.*interval))*.31;
 surface=mix(surface,vec3(.67,.88,.97),contours);
 float grid=max(line(point.x*16.),line(point.y*16.));
 surface+=vec3(.045,.067,.078)*grid;
 float d=abs(h-focus.x)/max(1.5,fwidth(h));
 float band=exp(-abs(h-focus.x)/(.9*interval))*.15+.84*(1.-smoothstep(.12,1.15,d));
 surface=mix(surface,vec3(1.,.54,.28),band);
 float haze=smoothstep(.1,.6,depth)*.68;
 surface=mix(surface,vec3(.085,.15,.206),haze);
 if(showTrails){
   vec4 route=texture(routes,vec2(.5+point.x,.5-point.y));
   surface=surface*(1.-route.a)+route.rgb;
 }
 float edge=1.-smoothstep(.38,.5,max(abs(point.x),abs(point.y)));
 color=vec4(surface*edge,edge);
}`;
export type Camera = { angle: number; tilt: number; zoom: number };
export function trailView(id: string) {
  const v = (views as Record<string, number[]>)[id];
  return v && { center: v.slice(0, 2), angle: v[2], zoom: v[3], tilt: 0.62 };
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
  const showTrails = uniform("showTrails");
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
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
  const interval = levels[0] - levels[2] > 500 ? 50 : levels[0] - levels[2] > 150 ? 20 : 10;
  return {
    setTrails(layer: HTMLCanvasElement | null) {
      if (layer) {
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, layer);
        gl.generateMipmap(gl.TEXTURE_2D);
      }
      gl.uniform1i(showTrails, layer ? 1 : 0);
    },
    center(level: number) {
      if (skiCenter) return skiCenter;
      return mesh.pins[level].slice(0, 2).map((v) => v * 0.64);
    },
    draw(camera: Camera, values: Triple, level: number, offset: number[], contour: number) {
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
