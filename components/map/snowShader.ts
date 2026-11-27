/**
 * Snow mode in the terrain fragment shader (F-A; docs/snow-contracts.md C2, C3, C12 and docs/snow-design.md 5.2-5.4 are binding).
 *
 * - `snowUniforms`: the C12 uniform block (luma module "snow", fragment stage only, one field per line: luma.gl's uniform-block
 *   reflection parses the block line by line).
 * - `SNOW_FS_DECL`: the five C12 samplers and the GLSL helpers. `snowEval` is the shader mirror of `encode.eval_levels` /
 *   `lib/snow.ts evalSnow` (C3 paint path, per-node levels, F1): for each of the 4 surrounding nodes one `texelFetch` of its
 *   zlo/zhi from `snowGeom`, its bracketing levels, both codes decoded to inches, interpolated in height; the node values are
 *   blended bilinearly and steps A/B by `mixT`. Step B is skipped when `mixT` is 0 and step A when it is 1 (F2); the node's
 *   geometry fetch is shared by both steps.
 * - `SNOW_FS_APPLY`: the paint, inserted in the terrain `FS_FILTER` right after the cel/smooth shading and before the contours
 *   (lakes still paint over snow). The default look is the prototype's k-3d-midnight-ramp (stepped cmocean `ice` on dark land,
 *   `dense` on light land, `rampAlpha` 0.85, relief factor `mix(1, 0.62 + 0.55 * lam, 0.85)`, light band lines); look 1 is the
 *   prototype's white cover. Then the snow-level line and the orographic-lift hatch (DESIGN 5.4).
 *
 * Derivative trap: every branch is on a uniform (`snow.on`, `snow.look`, `snow.lineOn`, `snow.liftOn`, `snow.mixT`,
 * `snow.groundOn`), never on a texture value, so `fwidth` stays defined; data gaps multiply the alpha (`has`) instead.
 * With `snow.on` = 0 the block is skipped and the terrain renders exactly as without snow mode.
 *
 * The ramp, cover, shade and line functions are ported 1:1 from workers/.scratch/snow-research/proto/snow_glsl.js (only renamed
 * with a `snow` prefix and with the stepped ramp fixed on, as the chosen panel uses it).
 */

/** C12 uniform names, in block order (tests check the block against this list). */
export const SNOW_UNIFORM_FIELDS = [
  ["on", "float"], ["look", "float"], ["mixT", "float"], ["codeMax", "float"], ["slStep", "float"], ["rateMax", "float"],
  ["liftMax", "float"], ["lineOn", "float"], ["liftOn", "float"], ["groundOn", "float"], ["dark", "float"], ["rampAlpha", "float"],
  ["bounds", "vec4"], ["size", "vec4"], ["liftBounds", "vec4"], ["liftSize", "vec4"],
] as const;
export type SnowUniformName = (typeof SNOW_UNIFORM_FIELDS)[number][0];
/** The five C12 samplers: always bound (1 x 1 placeholders when absent). */
export const SNOW_SAMPLERS = ["snowA", "snowB", "snowGround", "snowGeom", "snowLift"] as const;
export type SnowSamplerName = (typeof SNOW_SAMPLERS)[number];

/** The C12 uniform block, verbatim (one field per line). */
export const SNOW_UNIFORMS_GLSL = `layout(std140) uniform snowUniforms {
  float on;
  float look;
  float mixT;
  float codeMax;
  float slStep;
  float rateMax;
  float liftMax;
  float lineOn;
  float liftOn;
  float groundOn;
  float dark;
  float rampAlpha;
  vec4 bounds;
  vec4 size;
  vec4 liftBounds;
  vec4 liftSize;
} snow;
`;

const wgslType = { float: "f32", vec4: "vec4<f32>" } as const;
/** luma shader module for the block (fragment stage only). */
export const snowUniforms = {
  name: "snow",
  fs: SNOW_UNIFORMS_GLSL,
  uniformTypes: Object.fromEntries(SNOW_UNIFORM_FIELDS.map(([n, t]) => [n, wgslType[t]])) as Record<SnowUniformName, "f32" | "vec4<f32>">,
} as const;

/** Uniform values, as luma `shaderInputs.setProps({ snow })` takes them. */
export type SnowUniformValues = { [K in SnowUniformName]: K extends "bounds" | "size" | "liftBounds" | "liftSize" ? [number, number, number, number] : number };

interface GridLike { west: number; south: number; east: number; north: number; nx: number; ny: number }
const gridVecs = (g: GridLike): { bounds: [number, number, number, number]; size: [number, number, number, number] } =>
  ({ bounds: [g.west, g.south, g.east, g.north], size: [g.nx, g.ny, 1 / g.nx, 1 / g.ny] });
/** C1 defaults: snow node grid N and lift grid E (CONTRACTS C1; `index.grid` / `index.lift.grid` override them). */
export const SNOW_GRID_N: GridLike = { west: -78, south: 35, east: -55, north: 50, nx: 1151, ny: 1001 };
export const SNOW_GRID_E: GridLike = { west: -78, south: 35, east: -55, north: 50, nx: 1841, ny: 1876 };
/** Ramp alpha of the chosen panel (proto index.html defaults). */
export const SNOW_RAMP_ALPHA = 0.85;

/** What the paint needs to know besides the textures (see `SnowGpuState` in snowGpu.ts). */
export interface SnowPaintState {
  /** rampOn false = neither fill (inches ramp nor white cover) draws; the snow-level line and lift still do (`SnowFrame.paintOn`) */
  paint: boolean; rampOn: boolean; look: 0 | 1; mixT: number; lineOn: boolean; liftOn: boolean; groundOn: boolean;
  code: { maxIn: number; snowLevelStepM: number; rateMaxMmH: number }; liftMax: number; grid: GridLike; liftGrid: GridLike;
}
/** The block's values for one draw: everything 0 (`on` = 0) when there is nothing to paint. */
export function snowUniformValues(s: SnowPaintState | null, dark: boolean): SnowUniformValues {
  const n = gridVecs(s?.grid ?? SNOW_GRID_N), e = gridVecs(s?.liftGrid ?? SNOW_GRID_E);
  const on = !!s && s.paint;
  return {
    on: on ? 1 : 0, look: on && s.rampOn ? s.look : 0, mixT: on ? Math.min(1, Math.max(0, s.mixT)) : 0,
    codeMax: s?.code.maxIn ?? 150, slStep: s?.code.snowLevelStepM ?? 20, rateMax: s?.code.rateMaxMmH ?? 25, liftMax: s?.liftMax ?? 20,
    lineOn: on && s.lineOn ? 1 : 0, liftOn: on && s.liftOn ? 1 : 0, groundOn: on && s.groundOn ? 1 : 0,
    dark: dark ? 1 : 0, rampAlpha: on && !s.rampOn ? 0 : SNOW_RAMP_ALPHA,   // look forced to the ramp with alpha 0: no fill, line only
    bounds: n.bounds, size: n.size, liftBounds: e.bounds, liftSize: e.size,
  };
}

/**
 * Fragment declarations: samplers + helpers. Goes into `fs:#decl` after the module blocks (so `snow.*` resolves).
 * GLSL ES 3.00 has no default precision for sampler2DArray, hence the explicit qualifier.
 */
export const SNOW_FS_DECL = /* glsl */ `
precision highp sampler2DArray;
uniform sampler2DArray snowA;      // step A (levels + aux)
uniform sampler2DArray snowB;      // step B
uniform sampler2DArray snowGround; // ground (same layout)
uniform sampler2D snowGeom;        // geometry RGBA8
uniform sampler2D snowLift;        // lift, NEAREST

float snowMercY(float latDeg) { return log(tan(0.7853981634 + radians(latDeg) * 0.5)); }
// a stored byte (0..255) from a unorm texel value
float snowByte(float x) { return floor(x * 255.0 + 0.5); }
// channel c (0 = R, 1 = G, 2 = B) of a texel, without dynamic vector indexing
float snowChan(vec4 t, int c) { return dot(t.rgb, vec3(equal(ivec3(c), ivec3(0, 1, 2)))); }
// C2 snow code -> inches: maxIn * (b / 255)^2
float snowDecode(float x) { float b = snowByte(x) / 255.0; return snow.codeMax * b * b; }

// One node of one step (C3): (w-free) contribution vec4(v * on, on, snow level m, rate mm/h). k = lower level, f = height
// fraction between levels k and k + 1. Levels k and k + 1 sit in different layers when k mod 3 = 2.
vec4 snowTap(sampler2DArray s, ivec2 n, int k, float f) {
  vec4 aux = texelFetch(s, ivec3(n, 3), 0);
  float on = step(0.5, snowByte(aux.b));                 // source flag 0 = no forecast at this node
  int l0 = k / 3, l1 = (k + 1) / 3;
  vec4 t0 = texelFetch(s, ivec3(n, l0), 0);
  vec4 t1 = t0;
  if (l1 != l0) t1 = texelFetch(s, ivec3(n, l1), 0);
  float v = (1.0 - f) * snowDecode(snowChan(t0, k - 3 * l0)) + f * snowDecode(snowChan(t1, k + 1 - 3 * l1));
  float g = snowByte(aux.g) / 255.0;
  return vec4(v * on, on, snow.slStep * snowByte(aux.r), snow.rateMax * g * g);
}

// C3 at a point (lon, lat in degrees; h = true terrain height in m): x = inches (sum of w * v over nodes with a source flag,
// not divided by has), y = has (0..1), z = snow level (m, bilinear of aux R), w = liquid rate (mm/h, bilinear of aux G); every
// component blended in time with mixT (or read from snowGround when groundOn). Zero outside the grid.
vec4 snowEval(vec2 lonlat, float h) {
  float nx = snow.size.x, ny = snow.size.y;
  float gx = (lonlat.x - snow.bounds.x) * ((nx - 1.0) / (snow.bounds.z - snow.bounds.x));
  float gy = (snow.bounds.w - lonlat.y) * ((ny - 1.0) / (snow.bounds.w - snow.bounds.y));
  float inGrid = step(0.0, gx) * step(0.0, gy) * step(gx, nx - 1.0) * step(gy, ny - 1.0);
  float i0 = clamp(min(floor(gx), nx - 2.0), 0.0, nx - 2.0), j0 = clamp(min(floor(gy), ny - 2.0), 0.0, ny - 2.0);
  float fx = clamp(gx - i0, 0.0, 1.0), fy = clamp(gy - j0, 0.0, 1.0);
  float hp = max(h, 0.0);
  vec4 acc = vec4(0.0);
  for (int q = 0; q < 4; q++) {
    int di = q - 2 * (q / 2), dj = q / 2;
    float w = (di == 0 ? 1.0 - fx : fx) * (dj == 0 ? 1.0 - fy : fy);
    ivec2 n = ivec2(int(i0) + di, int(j0) + dj);
    vec4 gm = texelFetch(snowGeom, n, 0);
    float zlo = 10.0 * snowByte(gm.r), zhi = 10.0 * snowByte(gm.g);
    float t = clamp((hp - zlo) / max(zhi - zlo, 1.0), 0.0, 1.0) * 8.0;
    int k = min(int(floor(t)), 7);
    float f = t - float(k);
    if (snow.groundOn > 0.5) {
      acc += w * snowTap(snowGround, n, k, f);
    } else {
      if (snow.mixT < 1.0) acc += (1.0 - snow.mixT) * w * snowTap(snowA, n, k, f);
      if (snow.mixT > 0.0) acc += snow.mixT * w * snowTap(snowB, n, k, f);
    }
  }
  return acc * inGrid;
}

// ---- k-3d-midnight-ramp (proto IDEA 2): stepped isobands in inches, cmocean 'ice' (dark land) / 'dense' (light land), MIT
const float SNOW_RS[8] = float[8](0.1, 1.0, 2.0, 4.0, 6.0, 9.0, 12.0, 18.0);
vec3 snowRampColor(float inch, float dark) {
  vec3 D[8] = vec3[8](vec3(0x3f, 0x57, 0xa3), vec3(0x42, 0x7b, 0xb7), vec3(0x57, 0x9c, 0xc3), vec3(0x79, 0xbe, 0xd0),
                      vec3(0xaf, 0xdd, 0xe1), vec3(0xea, 0xfd, 0xfd), vec3(0xe9, 0xdc, 0xff), vec3(0xff, 0xc8, 0xee));
  vec3 Lc[8] = vec3[8](vec3(0xb1, 0xd6, 0xe3), vec3(0x86, 0xb9, 0xe3), vec3(0x73, 0x97, 0xe4), vec3(0x78, 0x71, 0xd5),
                       vec3(0x78, 0x4e, 0xb3), vec3(0x6f, 0x2e, 0x85), vec3(0x5a, 0x18, 0x51), vec3(0x36, 0x0e, 0x24));
  float fw = max(fwidth(inch), 1e-4);
  vec3 c = mix(Lc[0], D[0], dark);
  for (int k = 1; k < 8; k++) c = mix(c, mix(Lc[k], D[k], dark), smoothstep(-0.75, 0.75, (inch - SNOW_RS[k]) / fw));
  return c / 255.0;
}
// thin isolines at the band edges (same fwidth trick as the contours)
float snowRampLines(float inch, float px) {
  float m = 0.0, fw = max(fwidth(inch), 1e-4) * px;
  for (int k = 1; k < 8; k++) m = max(m, 1.0 - smoothstep(0.3, 1.1, abs(inch - SNOW_RS[k]) / fw));
  return m;
}

// ---- white cover (proto IDEA 1): world-anchored value noise (metres in, 0..1 out)
float snowHash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float snowNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p), u = f * f * (3.0 - 2.0 * f);
  return mix(mix(snowHash(i), snowHash(i + vec2(1, 0)), u.x), mix(snowHash(i + vec2(0, 1)), snowHash(i + vec2(1, 1)), u.x), u.y);
}
float snowPatch(vec2 m) { return 0.55 * snowNoise(m / 420.0) + 0.30 * snowNoise(m / 160.0) + 0.15 * snowNoise(m / 60.0); }
// cm = forecast depth here; nTrue = the unexaggerated surface normal (x east, y north, z up). Steep faces shed, north faces hold.
float snowCover(float cm, vec3 nTrue, float patchiness) {
  float slopeDeg = degrees(acos(clamp(nTrue.z, 0.0, 1.0)));
  float shed = 1.0 - smoothstep(32.0, 50.0, slopeDeg);
  float hold = 1.0 + 0.8 * nTrue.y;
  float eff = cm * hold * mix(0.55, 1.45, patchiness);
  return smoothstep(0.4, 3.5, eff) * shed;
}
// snow lit with the land's own three cel tones; shadows go blue, not grey
vec3 snowShade(float lam, float shadow, float light, float dark) {
  vec3 lit   = mix(vec3(0.975, 0.985, 1.0), vec3(0.80, 0.86, 0.94), dark);
  vec3 shade = mix(vec3(0.70, 0.77, 0.92), vec3(0.34, 0.42, 0.63), dark);
  vec3 s = mix(lit, shade, shadow) + light * 0.10;
  return mix(s, lit * (0.70 + 0.30 * clamp(lam, 0.0, 1.0)), 0.30);
}

// ---- snow-level line (proto IDEA g): where the ground crosses the forecast snow level
float snowLevelLine(float e, float sl, float px) {
  float d = e - sl, fw = max(fwidth(d), 1e-3) * px;
  return 1.0 - smoothstep(0.6, 1.6, abs(d) / fw);
}

// ---- orographic lift: antialiased diagonal stripes, phase in stripes (continuous across tiles of one zoom)
float snowStripe(float phase) {
  float fw = max(fwidth(phase), 1e-4);
  float d = abs(fract(phase + 0.5) - 0.5);              // 0 on a stripe's centre line
  return 1.0 - smoothstep(0.17 - 0.75 * fw, 0.17 + 0.75 * fw, d);
}
`;

/**
 * The paint, inserted after `vec3 rgb = mix(cel, smoothShade, 0.35);` in the terrain FS_FILTER. Uses the filter's `h` (true
 * metres), `guv` (true slope in uv), `lam`, `shadow`, `light`, `geometry.uv`, `relief.tileBounds` and `terrain.*`.
 */
export const SNOW_FS_APPLY = /* glsl */ `
  if (snow.on > 0.5) {
    // this pixel on the ground (same maths as the vertex stage's VS_SIZE)
    vec4 stb = relief.tileBounds;
    vec2 sll = vec2(mix(stb.x, stb.z, geometry.uv.x),
                    degrees(2.0 * atan(exp(mix(snowMercY(stb.w), snowMercY(stb.y), geometry.uv.y))) - 1.5707963268));
    vec4 sv = snowEval(sll, h);
    float inch = sv.x, has = sv.y;
    float spx = terrain.pxScale;
    if (snow.look < 0.5) {
      // k-3d-midnight-ramp: the inch ramp draped on the relief, which still reads through
      float a = smoothstep(0.05, 0.6, inch) * snow.rampAlpha * has;
      vec3 rc = snowRampColor(inch, snow.dark) * mix(1.0, 0.62 + 0.55 * clamp(lam, 0.0, 1.0), 0.85);
      rgb = mix(rgb, rc, a);
      rgb = mix(rgb, mix(vec3(0.16, 0.12, 0.28), vec3(0.95, 0.98, 1.0), snow.dark), snowRampLines(inch, spx) * a * 0.55);
    } else {
      // white cover: steep faces shed, north faces hold, patchy edge, lit with the land's cel tones
      vec2 metres = vec2(sll.x * 111320.0 * cos(radians(sll.y)), sll.y * 110540.0);
      vec3 nTrue = normalize(vec3(-vec2(guv.x, -guv.y) / terrain.tileM, 1.0));
      float cover = snowCover(inch * 2.54, nTrue, snowPatch(metres)) * has;
      rgb = mix(rgb, snowShade(lam, shadow, light, snow.dark), cover);
    }
    if (snow.lineOn > 0.5) {
      // snow level: rain below this height, snow above; only where precipitation is falling (aux rate)
      float falling = smoothstep(0.02, 0.1, sv.w);
      float ln = snowLevelLine(h, sv.z, spx * 1.6), casing = snowLevelLine(h, sv.z, spx * 3.2);
      rgb = mix(rgb, mix(vec3(1.0), vec3(0.03, 0.07, 0.11), snow.dark), casing * falling * 0.6);
      rgb = mix(rgb, mix(vec3(0.10, 0.25, 0.75), vec3(0.86, 0.93, 1.0), snow.dark), ln * falling * mix(1.0, 0.8, snow.dark));
    }
    if (snow.liftOn > 0.5) {
      // nearest lift node (grid E), code L: 0 not estimated, 128 no lift, else signed sqrt code (C2)
      float lx = (sll.x - snow.liftBounds.x) * ((snow.liftSize.x - 1.0) / (snow.liftBounds.z - snow.liftBounds.x));
      float ly = (snow.liftBounds.w - sll.y) * ((snow.liftSize.y - 1.0) / (snow.liftBounds.w - snow.liftBounds.y));
      float inLift = step(-0.5, lx) * step(-0.5, ly) * step(lx, snow.liftSize.x - 0.5) * step(ly, snow.liftSize.y - 0.5);
      ivec2 ln0 = clamp(ivec2(floor(vec2(lx, ly) + 0.5)), ivec2(0), ivec2(snow.liftSize.xy) - 1);
      float L = snowByte(texelFetch(snowLift, ln0, 0).r);
      float est = step(0.5, L);
      float code = clamp((L - 128.0) / 127.0, -1.0, 1.0);   // S = sign(code) * liftMax * code^2
      // world-anchored hatch, quantised per tile zoom (an integer number of stripes per tile keeps it seamless)
      float nStripes = floor(40.0 / spx + 0.5);
      float up = snowStripe((geometry.uv.x + geometry.uv.y) * nStripes);
      float down = snowStripe((geometry.uv.x - geometry.uv.y) * nStripes);
      rgb = mix(rgb, vec3(0.5, 0.5, 0.52), inLift * (1.0 - est) * 0.25);                          // not estimated here
      rgb = mix(rgb, vec3(1.0, 0.70, 0.26), up * inLift * est * max(code, 0.0) * 0.85);           // rising (windward)
      rgb = mix(rgb, vec3(0.66, 0.60, 0.80), down * inLift * est * max(-code, 0.0) * 0.75);       // sinking, drying (lee)
    }
  }
`;
