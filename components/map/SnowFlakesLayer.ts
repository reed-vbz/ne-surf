/**
 * Falling snow (F-E; docs/snow-design.md 5.5 "Flakes" and 6.2 "F-E", docs/snow-contracts.md C2, C3, C12 are binding).
 *
 * 30,000 stateless point sprites in a camera-attached volume, the prototype's design (workers/.scratch/snow-research/proto/
 * index.html VS_FLAKES): one static seed buffer, every position computed in the vertex shader from (seed, time) only, so no buffer
 * changes per frame. A flake is kept where it snows at the displayed time, read from the same step textures as the paint
 * (`getSnowTextures()`, C12; never layer props, F10):
 * - its ground point is where the sight line from the eye through the flake meets sea level (so a flake falls in front of the place it
 *   appears over; capped a few camera distances out for sight lines that reach the horizon), mapped to lon/lat in the shader;
 * - at the nearest snow node (C1): decoded aux G rate > 0.1 mm/h and the snow fraction `smoothstep(SL - 200, SL + 100, zmid)` > 0.5,
 *   SL = decoded aux R (m), zmid = (zlo + zhi) / 2 from the geometry texture (C3 "Flake snow fraction"); aux values are decoded and
 *   blended A -> B with the paint's `mixT`, and the node needs a source flag > 0;
 * - display-only thinning: light snow keeps about a third of the flakes, heavy snow (>= 2.5 mm/h liquid, about 1 in/h) all of them.
 *
 * Only in 3D, snow mode on, `!prefers-reduced-motion` (`snowFlakesVisible`); the owner ticks `time` at 30 fps only while visible.
 * The snow textures are only read: this layer destroys its own model and seed buffer, never a snow texture (F-A owns them).
 * The three samplers it declares are bound on every draw (1 x 1 placeholders via `snowBindings` when absent), and the layer draws
 * nothing until the textures are resident.
 *
 * deck 9.4 / luma 9.4.2 APIs used (verified in node_modules): Layer lifecycle `initializeState`/`draw({renderPass,
 * shaderModuleProps})`/`finalizeState`/`getShaders` (@deck.gl/core/dist/lib/layer.d.ts), `Viewport.viewMatrixInverse`,
 * `.projectionMatrix`, `.cameraPosition`, `.height`, `.scale` (viewports/viewport.d.ts), luma `Model` props `topology: "point-list"`,
 * `bufferLayout`, `attributes`, `vertexCount`, `setBindings`, `shaderInputs.setProps` (@luma.gl/engine/dist/model/model.d.ts),
 * `device.createBuffer` (@luma.gl/core/dist/adapter/device.d.ts), uniform types "mat4x4<f32>"/"vec4<f32>" (as deck's project module).
 */
import { Layer, type DefaultProps, type LayerProps, type UpdateParameters } from "@deck.gl/core";
import { Model } from "@luma.gl/engine";
import type { Buffer } from "@luma.gl/core";
import { getSnowTextures, snowBindings } from "./snowGpu";

/** Flake count (DESIGN 5.5). */
export const FLAKE_COUNT = 30000;
/** The owner's animation rate while flakes are visible. */
export const FLAKE_FPS = 30;
/** C3 flake gate: rate (mm/h) above this ... */
export const FLAKE_MIN_RATE_MM_H = 0.1;
/** ... and snow fraction above this. */
export const FLAKE_MIN_FRACTION = 0.5;

// ---------------------------------------------------------------------------------------------------------------- pure helpers

/** Flakes are drawn only in 3D, in snow mode, without reduced motion (DESIGN 5.5). */
export function snowFlakesVisible(o: { snowOn: boolean; tilted: boolean; reducedMotion: boolean }): boolean {
  return o.snowOn && o.tilted && !o.reducedMotion;
}

const smoothstep = (e0: number, e1: number, x: number) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };

/** C3 flake snow fraction at a node: smoothstep(SL - 200, SL + 100, (zlo + zhi) / 2), all in metres. */
export function flakeSnowFraction(snowLevelM: number, zloM: number, zhiM: number): number {
  return smoothstep(snowLevelM - 200, snowLevelM + 100, (zloM + zhiM) / 2);
}

/** C3 flake gate at a node: falling snow (rate > 0.1 mm/h), mostly snow (fraction > 0.5) and a forecast there (flag > 0). */
export function flakeFalls(rateMmH: number, snowLevelM: number, zloM: number, zhiM: number, flag = 255): boolean {
  return flag > 0 && rateMmH > FLAKE_MIN_RATE_MM_H && flakeSnowFraction(snowLevelM, zloM, zhiM) > FLAKE_MIN_FRACTION;
}

/** Share of the flakes kept at a rate (display only): a third at 0.1 mm/h rising to all at 2.5 mm/h. Mirrors the shader. */
export function flakeDensity(rateMmH: number): number {
  return 0.35 + 0.65 * smoothstep(FLAKE_MIN_RATE_MM_H, 2.5, rateMmH);
}

export interface FlakeVolume {
  /** tan of the half field of view, horizontal and vertical. */
  tanX: number; tanY: number;
  /** Clip planes and eye-to-target distance (deck view units = viewport heights). */
  near: number; far: number; dist: number;
  /** The flake volume's depth range in front of the eye (view units). */
  zNear: number; zFar: number;
}

/**
 * The camera-attached volume from a perspective projection matrix (column-major, as deck's `viewport.projectionMatrix`): the
 * prototype's box (1.2 to 9 km in front of an eye 38 km from the target = 0.032 to 0.237 of the eye distance), kept inside the clip
 * planes. Null for a non-perspective matrix.
 */
export function flakeVolume(p: ArrayLike<number>): FlakeVolume | null {
  const p0 = p[0], p5 = p[5], p10 = p[10], p14 = p[14];
  if (!(p5 > 0) || !(p0 > 0) || p[11] !== -1) return null;
  const tanY = 1 / p5, tanX = 1 / p0;
  const near = p14 / (p10 - 1), far = p14 / (p10 + 1);
  const dist = p5 / 2;                                       // deck: altitude = projectionMatrix[5] / 2 (eye-to-target, view units)
  const zNear = Math.max(near * 1.5, 0.032 * dist);
  const zFar = Math.max(zNear * 2, Math.min(0.24 * dist, far * 0.9));
  if (!(near > 0) || !(far > near) || !Number.isFinite(zNear) || !Number.isFinite(zFar)) return null;
  return { tanX, tanY, near, far, dist, zNear, zFar };
}

/** deck common space (512 world units, y north) -> [lon, lat] degrees; the shader's `flakeLngLat`. */
export function commonToLngLat(x: number, y: number): [number, number] {
  const lon = (x / 512) * 360 - 180;
  const lat = (2 * Math.atan(Math.exp((y / 512) * 2 * Math.PI - Math.PI)) - Math.PI / 2) * (180 / Math.PI);
  return [lon, lat];
}

/** Deterministic seeds (the prototype's LCG): xyz = position in the unit volume, w = size/phase. */
export function makeFlakeSeeds(n = FLAKE_COUNT, seed = 12345): Float32Array {
  const out = new Float32Array(n * 4);
  let s = seed >>> 0;
  for (let i = 0; i < out.length; i++) { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; out[i] = s / 4294967296; }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------- shaders

/** Uniform block (vertex stage; one field per line: luma's uniform-block reflection parses the block line by line). */
const FLAKES_UNIFORMS_GLSL = `layout(std140) uniform flakesUniforms {
  mat4 proj;
  mat4 viewInv;
  vec4 eye;
  vec4 frustum;
  vec4 bounds;
  vec4 size;
  vec4 code;
  vec4 motion;
} flakes;
`;

const flakesModule = {
  name: "flakes",
  vs: FLAKES_UNIFORMS_GLSL,
  uniformTypes: {
    proj: "mat4x4<f32>", viewInv: "mat4x4<f32>", eye: "vec4<f32>", frustum: "vec4<f32>", bounds: "vec4<f32>", size: "vec4<f32>",
    code: "vec4<f32>", motion: "vec4<f32>",
  },
} as const;

type FlakesUniforms = {
  proj: number[]; viewInv: number[];
  /** xyz = eye in common space, w = how far out (common units) a ground point may lie. */
  eye: [number, number, number, number];
  /** x/y = tan of the half field of view, z/w = the volume's near/far depth (view units). */
  frustum: [number, number, number, number];
  /** C1 grid N: (west, south, east, north) and (nx, ny, 1/nx, 1/ny). */
  bounds: [number, number, number, number]; size: [number, number, number, number];
  /** x = snow-level step (m), y = rate max (mm/h), z = mixT, w = 1 when textures are resident. */
  code: [number, number, number, number];
  /** x = time (s), y = fall speed (view heights per second for the nearest flakes), z = size (device px), w = opacity. */
  motion: [number, number, number, number];
};

const VS = /* glsl */ `#version 300 es
#define SHADER_NAME snow-flakes-vertex-shader
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler2DArray;
in vec4 seed;
uniform sampler2DArray snowA;
uniform sampler2DArray snowB;
uniform sampler2D snowGeom;
out float vA;

const float PI = 3.141592653589793;
float flakeByte(float x) { return floor(x * 255.0 + 0.5); }
float flakeSmooth(float e0, float e1, float x) { float t = clamp((x - e0) / (e1 - e0), 0.0, 1.0); return t * t * (3.0 - 2.0 * t); }
vec2 flakeLngLat(vec2 c) {
  return vec2(c.x / 512.0 * 360.0 - 180.0, degrees(2.0 * atan(exp(c.y / 512.0 * 2.0 * PI - PI)) - PI / 2.0));
}

void main() {
  float t = flakes.motion.x;
  float zNear = flakes.frustum.z, zFar = flakes.frustum.w;
  // depth: log-uniform between the volume's near and far ends (as many flakes per depth octave), screen position wraps
  float d = zNear * pow(zFar / zNear, seed.z);
  float par = zNear / d;                                         // parallax: near flakes fall faster across the screen
  float y = fract(seed.y - t * flakes.motion.y * par);
  float x = fract(seed.x + 0.015 * par * sin(t * (1.1 + seed.w) + seed.w * 40.0));
  vec2 ndc = vec2(x, y) * 2.0 - 1.0;
  vec3 v = vec3(ndc.x * d * flakes.frustum.x, ndc.y * d * flakes.frustum.y, -d);   // view space: the eye looks down -z
  gl_Position = flakes.proj * vec4(v, 1.0);

  // ground point: the sight line from the eye through the flake meets sea level (common space, z up), capped at flakes.eye.w
  vec3 c = (flakes.viewInv * vec4(v, 1.0)).xyz;
  vec3 dir = c - flakes.eye.xyz;
  float horiz = length(dir.xy);
  float reach = dir.z < -1e-12 ? min(flakes.eye.z / -dir.z * horiz, flakes.eye.w) : flakes.eye.w;
  vec2 g = flakes.eye.xy + (horiz > 0.0 ? dir.xy / horiz * reach : vec2(0.0));
  vec2 ll = flakeLngLat(g);

  // nearest snow node (C1; row 0 = north)
  float nx = flakes.size.x, ny = flakes.size.y;
  float gx = (ll.x - flakes.bounds.x) * ((nx - 1.0) / (flakes.bounds.z - flakes.bounds.x));
  float gy = (flakes.bounds.w - ll.y) * ((ny - 1.0) / (flakes.bounds.w - flakes.bounds.y));
  float inGrid = step(-0.5, gx) * step(-0.5, gy) * step(gx, nx - 0.5) * step(gy, ny - 0.5);
  ivec2 n = ivec2(clamp(floor(gx + 0.5), 0.0, nx - 1.0), clamp(floor(gy + 0.5), 0.0, ny - 1.0));
  vec4 auxA = texelFetch(snowA, ivec3(n, 3), 0);
  vec4 auxB = texelFetch(snowB, ivec3(n, 3), 0);
  vec4 geo = texelFetch(snowGeom, n, 0);
  float m = flakes.code.z;
  float rateMax = flakes.code.y;
  float sl = mix(flakeByte(auxA.r), flakeByte(auxB.r), m) * flakes.code.x;
  float rA = flakeByte(auxA.g) / 255.0, rB = flakeByte(auxB.g) / 255.0;
  float rate = mix(rateMax * rA * rA, rateMax * rB * rB, m);
  float on = step(0.5, mix(step(0.5, flakeByte(auxA.b)), step(0.5, flakeByte(auxB.b)), m));
  float zmid = 5.0 * (flakeByte(geo.r) + flakeByte(geo.g));     // (zlo + zhi) / 2, zlo = 10 R, zhi = 10 G (C2)
  float frac = flakeSmooth(sl - 200.0, sl + 100.0, zmid);
  float density = 0.35 + 0.65 * flakeSmooth(0.1, 2.5, rate);
  // C3 gate: rate > 0.1 mm/h and frac > 0.5 (strict, as flakeFalls), then the display thinning
  float keep = flakes.code.w * inGrid * on * (1.0 - step(rate, 0.1)) * (1.0 - step(frac, 0.5))
             * step(fract(seed.w * 13.0 + seed.x * 7.0), density);

  float jitter = mix(0.6, 1.4, fract(seed.w * 7.0));
  gl_PointSize = keep * clamp(flakes.motion.z * jitter * (zFar / d), 1.0, 4.5 * flakes.motion.z);   // proto: 1..9 px at size 2
  float depthFade = smoothstep(0.0, 0.15, seed.z) * smoothstep(1.0, 0.8, seed.z);
  vA = keep * depthFade * flakes.motion.w;
  if (keep < 0.5) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);       // outside the clip volume: dropped
}
`;

const FS = /* glsl */ `#version 300 es
#define SHADER_NAME snow-flakes-fragment-shader
precision highp float;
in float vA;
out vec4 fragColor;
void main() {
  float r = length(gl_PointCoord - 0.5) * 2.0;
  float a = vA * (1.0 - smoothstep(0.15, 1.0, r)) * 0.55;
  fragColor = vec4(vec3(0.95, 0.97, 1.0) * a, a);               // premultiplied (as the map's other blended layers)
}
`;

// ---------------------------------------------------------------------------------------------------------------- layer

export interface SnowFlakesLayerProps {
  /** Seconds; the owner ticks it at 30 fps while the flakes are visible. */
  time?: number;
  /** Size of a far flake, CSS px (near flakes are larger). */
  sizePx?: number;
  /** Fall speed of the nearest flakes, viewport heights per second. */
  fallSpeed?: number;
  /** Seed count (default 30,000). */
  count?: number;
}

type FlakesState = { model: Model | null; seeds: Buffer | null };

const defaultProps: DefaultProps<SnowFlakesLayerProps> = {
  time: 0,
  sizePx: 2,
  fallSpeed: 0.12,
  count: FLAKE_COUNT,
};

/** The flakes layer (draws nothing until the snow textures are resident). */
export default class SnowFlakesLayer extends Layer<Required<SnowFlakesLayerProps> & LayerProps> {
  static layerName = "SnowFlakesLayer";
  static defaultProps = {
    ...defaultProps,
    pickable: false,
    // premultiplied alpha, no depth writes; the volume lies in front of the ground, so no depth test either
    parameters: {
      blend: true, blendColorOperation: "add", blendColorSrcFactor: "one", blendColorDstFactor: "one-minus-src-alpha",
      blendAlphaOperation: "add", blendAlphaSrcFactor: "one", blendAlphaDstFactor: "one-minus-src-alpha",
      depthWriteEnabled: false, depthCompare: "always",
    },
  } as unknown as DefaultProps<Required<SnowFlakesLayerProps> & LayerProps>;

  declare state: FlakesState;

  getShaders() {
    return super.getShaders({ vs: VS, fs: FS, modules: [flakesModule] });
  }

  initializeState() {
    this.setState({ model: null, seeds: null });
    this.buildModel();
  }

  updateState(params: UpdateParameters<this>) {
    super.updateState(params);
    if (params.props.count !== params.oldProps.count || params.changeFlags.extensionsChanged) this.buildModel();
  }

  private buildModel() {
    const device = this.context.device;
    this.state.model?.destroy();
    this.state.seeds?.destroy();
    const n = Math.max(1, Math.floor(this.props.count ?? FLAKE_COUNT));
    const seeds = device.createBuffer({ data: makeFlakeSeeds(n) });
    const model = new Model(device, {
      ...this.getShaders(),
      id: `${this.props.id}-flakes`,
      topology: "point-list",
      bufferLayout: [{ name: "seed", format: "float32x4" }],
      attributes: { seed: seeds },
      vertexCount: n,
    });
    this.setState({ model, seeds });
  }

  getModels(): Model[] {
    return this.state.model ? [this.state.model] : [];
  }

  draw(opts: { renderPass: Parameters<Model["draw"]>[0]; shaderModuleProps?: { project?: { devicePixelRatio?: number } } }) {
    const { model } = this.state;
    const snow = getSnowTextures();
    const viewport = this.context.viewport;
    const vol = flakeVolume(viewport.projectionMatrix);
    if (!model || !snow || !vol) return;   // a/b always hold steps (paint = false only gates the terrain ground view)
    const dpr = opts.shaderModuleProps?.project?.devicePixelRatio ?? 1;
    const cam = viewport.cameraPosition;
    const commonPerView = viewport.height / viewport.scale;      // deck view space = common * scale / height
    const g = snow.grid;
    const u: FlakesUniforms = {
      proj: Array.from(viewport.projectionMatrix), viewInv: Array.from(viewport.viewMatrixInverse),
      eye: [cam[0], cam[1], cam[2], 4 * vol.dist * commonPerView],
      frustum: [vol.tanX, vol.tanY, vol.zNear, vol.zFar],
      bounds: [g.west, g.south, g.east, g.north], size: [g.nx, g.ny, 1 / g.nx, 1 / g.ny],
      code: [snow.code.snowLevelStepM, snow.code.rateMaxMmH, Math.min(1, Math.max(0, snow.mixT)), 1],
      motion: [this.props.time ?? 0, this.props.fallSpeed ?? 0.12, (this.props.sizePx ?? 2) * dpr, this.props.opacity ?? 1],
    };
    model.shaderInputs.setProps({ flakes: u });
    const b = snowBindings(this.context.device, snow);
    model.setBindings({ snowA: b.snowA, snowB: b.snowB, snowGeom: b.snowGeom });
    model.draw(opts.renderPass);
  }

  finalizeState(context: Parameters<Layer["finalizeState"]>[0]) {
    // only this layer's own resources: the snow textures belong to snowGpu (F-A) and are never destroyed here
    this.state.model?.destroy();
    this.state.seeds?.destroy();
    this.setState({ model: null, seeds: null });
    super.finalizeState(context);
  }
}
