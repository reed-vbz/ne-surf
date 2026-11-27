// GLSL readback of the snow paint path against the C13 golden vectors (docs/snow-contracts.md C3, C13).
//   node scripts/snow-shader-check.mjs [golden.json]
// Bundles components/map/snowShader.ts with esbuild, compiles its C12 uniform block + SNOW_FS_DECL in a headless WebGL2 page
// (same chromium as scripts/pixel-diff.mjs), uploads the golden 4 x 4 crop into full-size textures (geometry RGBA8, step A/B as
// 4-layer RGBA8 arrays, texelFetch like the app), evaluates `snowEval` for every sample into an RGBA32F target and compares:
//   inches within one code step at that value (C3 "GLSL readback vs Python paint path"), has / snow level / rate within float noise.
// Exits 1 on any mismatch.
import fs from "node:fs";
import path from "node:path";
import { build } from "esbuild";
import { chromium } from "playwright-core";

const goldenPath = path.resolve(process.argv[2] ?? "workers/tests/fixtures/snow/golden_eval.json");
const exe = process.env.CHROME_PATH ?? "/Users/vbz/Library/Caches/ms-playwright/chromium-1234/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing";
const golden = JSON.parse(fs.readFileSync(goldenPath, "utf8"));

const out = await build({
  entryPoints: [path.resolve("components/map/snowShader.ts")], bundle: true, write: false, format: "iife", globalName: "SnowShader",
  platform: "browser", logLevel: "silent",
});
const bundle = out.outputFiles[0].text;

const browser = await chromium.launch({ executablePath: exe, args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
let rows;
try {
  const page = await browser.newPage();
  await page.setContent("<!doctype html><canvas id=c width=1 height=1></canvas>");
  await page.addScriptTag({ content: bundle });
  rows = await page.evaluate(runInPage, golden);
} finally {
  await browser.close();
}
if (typeof rows === "string") { console.error(`snow-shader-check: ${rows}`); process.exit(1); }

const { maxIn } = golden.code;
// one code step at value v (C2: v = maxIn * (b / 255)^2)
const codeStep = (v) => { const b = 255 * Math.sqrt(Math.max(v, 0) / maxIn); return maxIn * ((b + 1) ** 2 - b ** 2) / 65025; };
let bad = 0, worst = 0;
golden.samples.forEach((s, i) => {
  const [inch, has, sl, rate] = rows[i];
  const tolIn = codeStep(s.paint_in) + 1e-4;
  const errs = [];
  if (Math.abs(inch - s.paint_in) > tolIn) errs.push(`inches ${inch.toFixed(5)} vs ${s.paint_in.toFixed(5)} (tol ${tolIn.toFixed(5)})`);
  // float32 lon/lat on the GPU: gx carries ~4e-4 of a cell of rounding, so the bilinear weights (has) do too
  if (Math.abs(has - s.has) > 1e-3) errs.push(`has ${has.toFixed(5)} vs ${s.has.toFixed(5)}`);
  if (Math.abs(sl - s.snowlevel_m) > 0.05) errs.push(`snow level ${sl.toFixed(3)} vs ${s.snowlevel_m.toFixed(3)}`);
  if (Math.abs(rate - s.rate_mm_h) > 1e-3) errs.push(`rate ${rate.toFixed(5)} vs ${s.rate_mm_h.toFixed(5)}`);
  worst = Math.max(worst, Math.abs(inch - s.paint_in) / tolIn);
  if (errs.length) { bad++; console.error(`#${i} ${s.kind ?? ""} lon ${s.lon} lat ${s.lat} h ${s.h} mixT ${s.mixT}: ${errs.join("; ")}`); }
});
console.log(`snow-shader-check: ${golden.samples.length - bad}/${golden.samples.length} samples match (worst inches error ${worst.toFixed(3)} of tolerance)`);
process.exit(bad ? 1 : 0);

// Runs inside the page (serialised by playwright): returns [[inches, has, snowLevelM, rateMmH], ...] or an error string.
function runInPage(g) {
  const S = window.SnowShader;
  const gl = document.getElementById("c").getContext("webgl2");
  if (!gl) return "no WebGL2";
  if (!gl.getExtension("EXT_color_buffer_float")) return "no EXT_color_buffer_float";
  const N = g.samples.length, NX = 1151, NY = 1001;
  const vs = `#version 300 es
in vec2 p; void main() { gl_Position = vec4(p, 0.0, 1.0); }`;
  const fs = `#version 300 es
precision highp float;
precision highp int;
${S.SNOW_UNIFORMS_GLSL}
${S.SNOW_FS_DECL}
uniform highp sampler2D samples;  // row 0: lon, lat, h, mixT per sample
out vec4 fragColor;
void main() {
  vec4 s = texelFetch(samples, ivec2(int(gl_FragCoord.x), 0), 0);
  fragColor = snowEval(s.xy, s.z);
}`;
  const sh = (type, src) => {
    const o = gl.createShader(type); gl.shaderSource(o, src); gl.compileShader(o);
    if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(o));
    return o;
  };
  let prog;
  try {
    prog = gl.createProgram();
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return `link: ${gl.getProgramInfoLog(prog)}`;
  } catch (e) { return `compile: ${e.message}`; }
  gl.useProgram(prog);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  // ---- textures: full-size, the golden crop written at (i0, j0); row 0 of the crop = northmost row (C1)
  const { i0, j0, nx: cx, ny: cy } = g.crop;
  const bytes = (nodes) => Uint8Array.from(nodes.flat());
  const unit = (u, target, tex) => { gl.activeTexture(gl.TEXTURE0 + u); gl.bindTexture(target, tex); };
  const nearest = (target) => {
    gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(target, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(target, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  };
  const geom = gl.createTexture(); unit(3, gl.TEXTURE_2D, geom); nearest(gl.TEXTURE_2D);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, NX, NY);
  gl.texSubImage2D(gl.TEXTURE_2D, 0, i0, j0, cx, cy, gl.RGBA, gl.UNSIGNED_BYTE, bytes(g.geometry_rgba));
  const arr = (u, layers) => {
    const t = gl.createTexture(); unit(u, gl.TEXTURE_2D_ARRAY, t); nearest(gl.TEXTURE_2D_ARRAY);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA8, NX, NY, 4);
    if (layers) layers.forEach((nodes, l) =>
      gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, i0, j0, l, cx, cy, 1, gl.RGBA, gl.UNSIGNED_BYTE, bytes(nodes)));
    return t;
  };
  arr(0, g.stepA_rgba); arr(1, g.stepB_rgba); arr(2, null);
  const lift = gl.createTexture(); unit(4, gl.TEXTURE_2D, lift); nearest(gl.TEXTURE_2D);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
  const smp = gl.createTexture(); unit(5, gl.TEXTURE_2D, smp); nearest(gl.TEXTURE_2D);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, N, 1, 0, gl.RGBA, gl.FLOAT, Float32Array.from(g.samples.flatMap((s) => [s.lon, s.lat, s.h, 0])));
  ["snowA", "snowB", "snowGround", "snowGeom", "snowLift", "samples"].forEach((n, u) => gl.uniform1i(gl.getUniformLocation(prog, n), u));
  // ---- the C12 block, filled from snowUniformValues at std140 offsets the driver reports
  const bi = gl.getUniformBlockIndex(prog, "snowUniforms");
  if (bi === gl.INVALID_INDEX) return "no snowUniforms block";
  gl.uniformBlockBinding(prog, bi, 0);
  const ubo = gl.createBuffer(); gl.bindBuffer(gl.UNIFORM_BUFFER, ubo);
  const size = gl.getActiveUniformBlockParameter(prog, bi, gl.UNIFORM_BLOCK_DATA_SIZE);
  const names = S.SNOW_UNIFORM_FIELDS.map(([n]) => n);
  const idx = gl.getUniformIndices(prog, names.map((n) => `snowUniforms.${n}`));
  if (idx.some((i) => i === gl.INVALID_INDEX)) return `block fields not found: ${names.filter((_, k) => idx[k] === gl.INVALID_INDEX)}`;
  const offs = gl.getActiveUniforms(prog, idx, gl.UNIFORM_OFFSET);
  // a full-screen triangle, N pixels wide
  const vb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, vb);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, "p"); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  // the target gets its own unit (binding it on unit 5 would replace the sample texture)
  const rt = gl.createTexture(); unit(6, gl.TEXTURE_2D, rt); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, N, 1);
  const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, rt, 0);
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) return "float framebuffer incomplete";
  gl.viewport(0, 0, N, 1);
  const rows = new Array(N);
  for (const m of [...new Set(g.samples.map((s) => s.mixT))]) {
    const v = S.snowUniformValues({ paint: true, look: 0, mixT: m, lineOn: false, liftOn: false, groundOn: false, code: g.code,
      liftMax: 20, grid: S.SNOW_GRID_N, liftGrid: S.SNOW_GRID_E }, true);
    const buf = new Float32Array(size / 4);
    names.forEach((n, k) => { const x = v[n]; if (Array.isArray(x)) buf.set(x, offs[k] / 4); else buf[offs[k] / 4] = x; });
    gl.bufferData(gl.UNIFORM_BUFFER, buf, gl.DYNAMIC_DRAW);
    gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, ubo);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    const px = new Float32Array(N * 4);
    gl.readPixels(0, 0, N, 1, gl.RGBA, gl.FLOAT, px);
    g.samples.forEach((s, i) => { if (s.mixT === m) rows[i] = Array.from(px.subarray(4 * i, 4 * i + 4)); });
  }
  const err = gl.getError();
  return err ? `GL error ${err}` : rows;
}
