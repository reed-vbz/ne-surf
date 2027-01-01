import { layers, rad, type Paint } from "./layers";
import type { Raster } from "./grids";
import type { Relief, Terrain } from "./assets";
import { screenVertex, regional, meshFrag, meshVertex, skyFrag } from "./shaders";
import type { Flat, Perspective } from "./view";

export type Slice = { elevations: number[]; totals: number[]; ice: number | null; line: number | null };
export function renderer(canvas: HTMLCanvasElement, redraw: () => void) {
  const ctx = canvas.getContext("webgl2", {
    alpha: false,
    preserveDrawingBuffer: false,
    // On Retina displays each CSS pixel already has several samples.
    // Avoid another multisample color/depth buffer on these devices.
    antialias: window.devicePixelRatio < 1.5,
    depth: true,
    powerPreference: "low-power",
  });
  if (!ctx || !ctx.getExtension("OES_texture_float_linear")) return null;
  const gl = ctx;
  const resources: Array<() => void> = [];
  function program(vertex: string, frag: string) {
    const p = gl.createProgram()!;
    resources.push(() => gl.deleteProgram(p));
    for (const [type, text] of [
      [gl.VERTEX_SHADER, vertex],
      [gl.FRAGMENT_SHADER, frag],
    ] as const) {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, text);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(s) ?? "Shader not available");
      gl.attachShader(p, s);
      gl.deleteShader(s);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(p) ?? "Map program unavailable");
    const refs: Record<string, WebGLUniformLocation | null> = {};
    const ref = (k: string) => (k in refs ? refs[k] : (refs[k] = gl.getUniformLocation(p, k)));
    return {
      use: () => gl.useProgram(p),
      int: (k: string, n: number | boolean) => gl.uniform1i(ref(k), +n),
      scalar: (k: string, n: number) => gl.uniform1f(ref(k), n),
      xy: (k: string, ...v: number[]) => gl.uniform2fv(ref(k), v),
      xyz: (k: string, ...v: number[]) => gl.uniform3fv(ref(k), v),
      rect: (k: string, ...v: number[]) => gl.uniform4fv(ref(k), v),
      colors: (paint: Paint) => {
        const { colors, stops, id } = layers[paint.layer];
        const rgb = Array.from({ length: 6 }, (_, i) => colors[i] ?? colors.at(-1)!).flatMap((hex) =>
          [0, 2, 4].map((d) => parseInt(hex.slice(d, d + 2), 16) / 255),
        );
        gl.uniform3fv(ref("palette[0]"), rgb);
        gl.uniform1fv(
          ref("breaks[0]"),
          Array.from({ length: 6 }, (_, i) => stops[i] ?? i),
        );
        gl.uniform1i(ref("channel"), id);
        gl.uniform1i(ref("lines"), +paint.lines);
        gl.uniform1f(ref("opacity"), paint.alpha);
        gl.uniform1f(ref("cut"), paint.threshold);
      },
    };
  }
  const textures: WebGLTexture[] = [];
  function texture(i: number, img: HTMLCanvasElement | Float32Array, w = 0, h = 0) {
    const path = img instanceof HTMLCanvasElement;
    gl.activeTexture(gl.TEXTURE0 + i);
    if (!textures[i]) textures[i] = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, textures[i]);
    const param = (k: number, v: number) => gl.texParameteri(gl.TEXTURE_2D, k, v);
    param(gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    param(gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    param(gl.TEXTURE_MIN_FILTER, path ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    param(gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    if (path) {
      gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
      gl.generateMipmap(gl.TEXTURE_2D);
      const ext = gl.getExtension("EXT_texture_filter_anisotropic");
      if (ext)
        gl.texParameterf(
          gl.TEXTURE_2D,
          ext.TEXTURE_MAX_ANISOTROPY_EXT,
          Math.min(4, gl.getParameter(ext.MAX_TEXTURE_MAX_ANISOTROPY_EXT)),
        );
    } else gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, w, h, 0, gl.RED, gl.FLOAT, img);
  }

  // One north-up light field shared by all regional layers. Only start it
  // after the full atlas is present. Decode asynchronously and keep a
  // single channel with mipmaps (~4.75 MiB), never a second height model.
  let shadeStarted = false;
  let shadeReady = false;
  let shadeImage: HTMLImageElement | null = null;
  function loadShade() {
    shadeStarted = true;
    const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
    if (connection?.saveData) return;
    const image = new Image();
    shadeImage = image;
    image.decoding = "async";
    image.fetchPriority = "low";
    image.src = "/atlas/field/relief.webp";
    image.decode().then(() => {
      if (shadeImage !== image || gl.isContextLost() || image.naturalWidth !== 2048 || image.naturalHeight !== 1824) return;
      const tex = gl.createTexture();
      if (!tex) return;
      gl.activeTexture(gl.TEXTURE5);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, gl.RED, gl.UNSIGNED_BYTE, image);
      gl.generateMipmap(gl.TEXTURE_2D);
      if (gl.getError() !== gl.NO_ERROR) {
        gl.deleteTexture(tex);
        return;
      }
      textures[5] = tex;
      shadeReady = true;
      redraw();
    }).catch(() => { /* The base DEM always supplies independent relief. */ })
      .finally(() => { shadeImage = null; });
  }

  function topology(n: number) {
    const v = new Float32Array((n + 1) * (n + 1) * 2),
      ixs = new Uint32Array((2 * (n + 1) + 1) * n);
    let idx = 0,
      k = 0;
    for (let y = 0; y <= n; y++) {
      for (let x = 0; x <= n; x++) {
        v[k++] = x / n;
        v[k++] = y / n;
        if (y < n) {
          ixs[idx++] = y * (n + 1) + x;
          ixs[idx++] = (y + 1) * (n + 1) + x;
        }
      }
      if (y < n) ixs[idx++] = 0xffffffff;
    }
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const vertices = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vertices);
    gl.bufferData(gl.ARRAY_BUFFER, v, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    const indices = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indices);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, ixs, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    resources.push(() => {
      gl.deleteBuffer(vertices);
      gl.deleteBuffer(indices);
      gl.deleteVertexArray(vao);
    });
    return () => {
      gl.bindVertexArray(vao);
      gl.drawElements(gl.TRIANGLE_STRIP, ixs.length, gl.UNSIGNED_INT, 0);
    };
  }

  let mapPass: ReturnType<typeof program> | undefined, sky: typeof mapPass, mesh: typeof mapPass;
  let geo: ReturnType<typeof topology>[] = [];
  let lastLand: Relief | undefined, lastDetail: Relief | null | undefined, lastFrame: Raster | null | undefined;
  let terrainKey: Terrain | undefined, activeRun: string | undefined;
  let movingPaths: WebGLSampler | null = null;
  function begin() {
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
  }
  function flat(view: Flat, paint: Paint, land: Relief, detail: Relief | null, raster: Raster | null) {
    begin();
    const u = (mapPass ??= program(screenVertex, regional));
    if (!shadeStarted && land.w >= 1440) loadShade();
    if (lastLand !== land) {
      texture(0, land.values, land.w, land.h);
      lastLand = land;
    }
    if (lastFrame !== raster) {
      if (raster) texture(1, raster.values, raster.w, raster.h);
      else texture(1, new Float32Array([-10000]), 1, 1);
      lastFrame = raster;
    }
    if (lastDetail !== detail) {
      if (detail) texture(4, detail.values, detail.w, detail.h);
      else texture(4, new Float32Array([0]), 1, 1);
      lastDetail = detail;
    }
    u.use();
    u.colors(paint);
    u.int("dem", 0);
    u.int("levels", 1);
    u.int("detail", 4);
    u.int("lightField", shadeReady ? 5 : 0);
    u.int("hasLight", shadeReady);
    u.int("details", !!detail);
    const [w, n, e, s] = detail?.bounds ?? land.bounds;
    u.rect("detailRect", w, n, e - w, s - n);
    u.rect("bounds", ...land.bounds);
    u.xy("pixel", 1 / land.w, 1 / land.h);
    u.rect("viewport", view.x, view.y, view.w / view.scale, view.h / view.scale);
    if (raster) u.rect("geoRect", raster.west, raster.north, raster.east - raster.west, raster.south - raster.north);
    else u.rect("geoRect", 0, 0, 1, 1);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  function terrain(view: Perspective, paint: Paint, m: Terrain, slice: Slice, rough: boolean, reduced: boolean) {
    if (!mesh) {
      mesh = program(meshVertex, meshFrag);
      sky = program(screenVertex, skyFrag);
      geo = [topology(112), topology(view.w < 800 ? 256 : 360), topology(2), topology(68)];
      // Avoid anisotropic filtering of the trail atlas while rotating.
      // Reuse the same mipmaps without touching the full-detail texture.
      movingPaths = gl.createSampler();
      if (movingPaths) {
        gl.samplerParameteri(movingPaths, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.samplerParameteri(movingPaths, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.samplerParameteri(movingPaths, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_NEAREST);
      }
    }
    begin();
    sky!.use();
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (terrainKey !== m) texture(2, m.heights, m.size, m.size);
    if (terrainKey !== m || activeRun !== paint.selectedTrail) {
      const size = m.lifts.length || m.runs.length ? (view.w < 640 ? 1280 : 2048) : 1;
      const img = routes(m, size, paint.selectedTrail);
      texture(3, img);
      img.width = 1;
      img.height = 1;
      activeRun = paint.selectedTrail;
    }
    terrainKey = m;
    const u = mesh;
    u.use();
    u.colors(paint);
    u.int("dem", 2);
    gl.bindSampler(3, rough ? movingPaths : null);
    u.int("paths", 3);
    u.xy("pixel", 1 / m.size, 1 / m.size);
    u.scalar("span", m.span);
    u.scalar("spacing", m.span / m.size);
    u.int("coast", !!m.water);
    u.int("moving", rough);
    u.scalar("exaggeration", paint.lift);
    u.xy("fit", (2 * view.scale) / view.w, (2 * view.scale) / view.h);
    u.rect("angles", ...view.trig);
    u.xy("center", ...view.center);
    u.xyz("relief", view.centerH, view.factor, view.perspective);
    u.xyz("anchors", ...(m.water ? [0, 0, 0] : slice.elevations));
    u.xyz("snow", ...slice.totals);
    u.int("showRuns", paint.trails && !!m.runs.length);
    u.int("showLifts", paint.lifts && !!m.lifts.length);
    u.int("section", false);
    const pins = m.skiPins ?? m.at;
    const base = pins.at(-1)!;
    const sun = Math.atan2(pins[0][0] - base[0], base[1] - pins[0][1]) + 41 * rad;
    u.xyz("light", -0.76 * Math.cos(sun) + 0.42 * Math.sin(sun), -0.76 * Math.sin(sun) - 0.42 * Math.cos(sun), 0.49);
    const height = paint.plane === "ice" ? slice.ice : slice.line;
    const sliceOn = !m.water && paint.plane !== "off" && height != null && height >= m.min && height <= m.max;
    u.xyz("waterColor", ...(paint.plane === "ice" ? [0.59, 0.887, 1] : [1, 0.7, 0.34]));
    u.scalar("altitude", height ?? 0);
    u.int("intersection", sliceOn);
    u.int("plane", false);
    gl.enable(gl.DEPTH_TEST);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    geo[rough ? (reduced ? 3 : 0) : 1]();
    if (sliceOn) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      u.int("plane", true);
      geo[2]();
    }
    gl.bindVertexArray(null);
  }
  return {
    flat,
    terrain,
    destroy() {
      shadeImage = null;
      if (movingPaths) gl.deleteSampler(movingPaths);
      for (const t of textures) if (t) gl.deleteTexture(t);
      for (const release of resources) release();
    },
  };
}
function routes(local: Terrain, size: number, selected: string) {
  const img = document.createElement("canvas");
  img.width = size;
  img.height = size;
  const c = img.getContext("2d", { alpha: false })!;
  const paint = (items: [string, number[]][], color: string, width: number, kind?: string) => {
    c.lineCap = "round";
    c.lineJoin = "round";
    c.strokeStyle = color;
    c.lineWidth = width;
    c.beginPath();
    for (const item of items) {
      const path = item[1];
      for (let i = 0; i < path.length; i += 2) {
        const x = (path[i] / 65535) * size,
          y = (path[i + 1] / 65535) * size;
        if (i === 0) c.moveTo(x, y);
        else c.lineTo(x, y);
      }
    }
    c.stroke();
    if (kind === "lifts") {
      c.fillStyle = color;
      for (const [, q] of items) {
        for (const i of [0, q.length - 2]) {
          c.beginPath();
          c.arc((q[i] / 65535) * size, (q[i + 1] / 65535) * size, 3.8, 0, Math.PI * 2);
          c.fill();
        }
      }
    }
  };
  c.globalCompositeOperation = "lighter";
  const paths = local.runs.map(([name, , q]): [string, number[]] => [name, q]);
  const highlight = paths.filter(([name]) => name === selected);
  paint(paths, "#ff0000", size * 0.00255);
  paint(paths, selected ? "#006900" : "#00ff00", size * 0.00102);
  if (selected) paint(highlight, "#00ff00", size * 0.0033);
  paint(local.lifts, "#0000ff", size * 0.0018, "lifts");
  return img;
}
