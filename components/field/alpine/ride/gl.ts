import type { Survey, XYZ } from "./course";
export type GL = WebGL2RenderingContext;
export type View = {
  eye: XYZ;
  right: XYZ;
  forward: XYZ;
  up: XYZ;
  w: number;
  h: number;
  off: number;
  f: number;
};
export type Uniforms = Record<string, number | number[] | Float32Array>;
export type Apply = (u: Uniforms) => void;
export type Lease = {
  surface: {
    g: GL;
    max: number;
    params: Uniforms;
    branches: () => WebGLTexture | null;
    paint: (v: View, u: Uniforms, paint: Apply) => void;
    scenery: (
      u: Uniforms,
      moving: boolean,
      shadows: boolean,
      departure?: import("./unload").Departure,
    ) => void;
    restore: () => void;
  };
  onScenery: (notify: () => void) => void;
  decorate: () => boolean;
  model: Survey;
  selected: string | null;
  part: number;
  release: () => void;
};
export const add = (a: XYZ, b: XYZ, s = 1): XYZ => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
export const sub = (a: XYZ, b: XYZ): XYZ => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const cross = (a: XYZ, b: XYZ): XYZ => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export function unit(a: XYZ): XYZ {
  const s = Math.hypot(...a) || 1;
  return [a[0] / s, a[1] / s, a[2] / s];
}
export const color = (code: string): XYZ => {
  const n = parseInt(code.replace("#", ""), 16);
  return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
};

// Resources are scoped to a single opening of the game. A shader compile
// failure or a quick dismissal releases precisely what was allocated.
export class Kit {
  private disposal: (() => void)[] = [];
  constructor(readonly g: GL) {}
  free() {
    for (const f of this.disposal.splice(0).reverse()) f();
  }
  program(vert: string, frag: string): Apply {
    const g = this.g,
      p = g.createProgram();
    if (!p) throw Error("GPU unavailable");
    this.disposal.push(() => g.deleteProgram(p));
    for (const [kind, src] of [
      [g.VERTEX_SHADER, vert],
      [g.FRAGMENT_SHADER, frag],
    ] as const) {
      const shader = g.createShader(kind);
      if (!shader) throw Error("Shader unavailable");
      try {
        g.shaderSource(shader, src);
        g.compileShader(shader);
        if (!g.getShaderParameter(shader, g.COMPILE_STATUS))
          throw Error(g.getShaderInfoLog(shader) || "Shader");
        g.attachShader(p, shader);
      } finally {
        g.deleteShader(shader);
      }
    }
    g.linkProgram(p);
    if (!g.getProgramParameter(p, g.LINK_STATUS)) throw Error(g.getProgramInfoLog(p) || "Link");
    const setters: ((u: Uniforms) => void)[] = [];
    for (let i = 0; i < g.getProgramParameter(p, g.ACTIVE_UNIFORMS); i++) {
      const { name, type } = g.getActiveUniform(p, i)!;
      const addr = g.getUniformLocation(p, name),
        key = name.replace(/\[0\]$/, "");
      switch (type) {
        case g.SAMPLER_2D:
        case g.INT:
        case g.BOOL:
          setters.push((u) => g.uniform1i(addr, u[key] as number));
          break;
        case g.FLOAT_VEC2:
          setters.push((u) => g.uniform2fv(addr, u[key] as number[]));
          break;
        case g.FLOAT_VEC3:
          setters.push((u) => g.uniform3fv(addr, u[key] as number[]));
          break;
        case g.FLOAT_VEC4:
          setters.push((u) => g.uniform4fv(addr, u[key] as number[]));
          break;
        case g.FLOAT_MAT4:
          setters.push((u) => g.uniformMatrix4fv(addr, false, u[key] as Float32Array));
          break;
        default:
          setters.push((u) => g.uniform1f(addr, u[key] as number));
      }
    }
    return (u) => {
      g.useProgram(p);
      for (const set of setters) set(u);
    };
  }
  texture(slot: number, repeat = false) {
    const g = this.g,
      t = g.createTexture();
    if (!t) throw Error("Texture unavailable");
    this.disposal.push(() => g.deleteTexture(t));
    const bind = () => {
      g.activeTexture(g.TEXTURE0 + slot);
      g.bindTexture(g.TEXTURE_2D, t);
    };
    bind();
    for (const dir of [g.TEXTURE_WRAP_S, g.TEXTURE_WRAP_T])
      g.texParameteri(g.TEXTURE_2D, dir, repeat ? g.REPEAT : g.CLAMP_TO_EDGE);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MIN_FILTER, g.LINEAR_MIPMAP_LINEAR);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MAG_FILTER, g.LINEAR);
    return (pixels: TexImageSource) => {
      bind();
      g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, g.RGBA, g.UNSIGNED_BYTE, pixels);
      g.generateMipmap(g.TEXTURE_2D);
    };
  }
  buffer(layout: number[], data: Float32Array, dynamic = false, subset?: Uint16Array) {
    const g = this.g,
      b = g.createBuffer(),
      vao = g.createVertexArray();
    this.disposal.push(() => {
      g.deleteBuffer(b);
      g.deleteVertexArray(vao);
    });
    if (!b || !vao) throw Error("Geometry unavailable");
    g.bindVertexArray(vao);
    g.bindBuffer(g.ARRAY_BUFFER, b);
    const stride = layout.reduce((a, b) => a + b, 0);
    g.bufferData(g.ARRAY_BUFFER, data, dynamic ? g.DYNAMIC_DRAW : g.STATIC_DRAW);
    let off = 0;
    layout.forEach((dim, i) => {
      g.enableVertexAttribArray(i);
      g.vertexAttribPointer(i, dim, g.FLOAT, false, stride * 4, off * 4);
      off += dim;
    });
    if (subset) {
      const indices = g.createBuffer();
      if (!indices) throw Error("Index buffer unavailable");
      this.disposal.push(() => g.deleteBuffer(indices));
      g.bindBuffer(g.ELEMENT_ARRAY_BUFFER, indices);
      g.bufferData(g.ELEMENT_ARRAY_BUFFER, subset, g.STATIC_DRAW);
    }
    g.bindVertexArray(null);
    g.bindBuffer(g.ARRAY_BUFFER, null);
    return {
      upload(count: number) {
        g.bindBuffer(g.ARRAY_BUFFER, b);
        g.bufferSubData(g.ARRAY_BUFFER, 0, data, 0, count * stride);
        g.bindBuffer(g.ARRAY_BUFFER, null);
      },
      draw(count = data.length / stride) {
        g.bindVertexArray(vao);
        g.drawArrays(g.TRIANGLES, 0, count);
        g.bindVertexArray(null);
      },
      instances(n: number) {
        if (!subset?.length) return;
        g.bindVertexArray(vao);
        g.drawElementsInstanced(g.TRIANGLES, subset.length, g.UNSIGNED_SHORT, 0, n);
        g.bindVertexArray(null);
      },
    };
  }
}
export const cameraUniforms = `
uniform vec3 eye,rightV,upV,dir,sun;
uniform vec2 fit;
uniform float principal;
`;
export const project = `
vec4 project(vec3 world){
 vec3 v=world-eye;
 float z=dot(v,dir);
 return vec4(dot(v,rightV)*fit.x,dot(v,upV)*fit.y+principal*z,1.000009*z-1.10,z);
}
`;
export const header = "#version 300 es\nprecision highp float;\nprecision highp int;\n";

// Same clip transform as project(), saved only for the short shutter of
// moving equipment and loose snow. Never copy or blend entire frames.
export function saveProjection(m: Float32Array, view: View) {
  const { right, up, forward, eye, w, h, off, f } = view;
  for (let i = 0; i < 3; i++) {
    m[4 * i] = (right[i] * 2 * f) / w;
    m[4 * i + 1] = (up[i] * 2 * f) / h + (1 - (2 * off) / h) * forward[i];
    m[4 * i + 2] = 1.000009 * forward[i];
    m[4 * i + 3] = forward[i];
  }
  for (let k = 0; k < 4; k++)
    m[12 + k] = (k === 2 ? -1.1 : 0) - eye[0] * m[k] - eye[1] * m[k + 4] - eye[2] * m[k + 8];
}
