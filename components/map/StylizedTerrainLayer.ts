/**
 * Stylized land: high-definition terrain with a slightly illustrated (cel-shaded) look, drawn on the GPU from open
 * elevation tiles (AWS Terrain Tiles, Terrarium encoding, zoom ≤ 15 ≈ 5 m/px; sources USGS 3DEP, SRTM, GMTED).
 *
 * Per pixel, from the decoded elevation e (m) and its screen-space gradient:
 *   · stepped pastel elevation bands (hypsometric tint with crisp, antialiased band edges)
 *   · relief light from the NW in three tones (shadow / mid / highlight) blended with a little smooth shading, with a
 *     zoom-dependent vertical exaggeration so New England's modest hills still read at the overview
 *   · contour lines every `interval` m (index line every 5th, bolder), antialiased with fwidth: crisp at any zoom,
 *     never pixel stairs, faded where they would crowd closer than ~2 px
 * Screen-space derivatives keep tiles seamless (no per-tile gradient edges). Land only: the caller's land mask clips it.
 *
 * Each tile is a 64×64 mesh (plus skirts that hide cracks between neighbouring tiles). Top-down it lies flat; as the
 * map tilts the vertices rise by their own elevation × `reliefExaggeration`, so in the 3D view the mountains stand up.
 *
 * Snow mode (`stylizedTerrain(..., snow = true)`; snowShader.ts / snowGpu.ts): the forecast snow is painted in this same
 * fragment shader, after the cel shading and before the contours. Nothing about snow is a TileLayer prop except that on/off
 * switch: each tile's draw() reads the textures and uniforms from the snowGpu singleton, so a Play frame redraws without
 * re-running renderSubLayers for every tile. With snow off the snow block is skipped on a uniform and the land renders
 * exactly as before (all five snow samplers still get 1×1 placeholders).
 */
import { film } from "@/components/field/optics.mjs";
import { SimpleMeshLayer } from "@deck.gl/mesh-layers";
import { TileLayer, _Tileset2D as Tileset2D } from "@deck.gl/geo-layers";
import { capZoom, coarsenSmallTiles, parentsFirst, type TileIndex } from "@/lib/terrainTiles";
import { MaskExtension } from "@deck.gl/extensions";
import type { LakeLabel, TerrainRequest, TerrainResponse } from "./terrainTile.worker";
import type { Texture } from "@luma.gl/core";
import type { FeatureCollection } from "geojson";
import { SNOW_FS_APPLY, SNOW_FS_DECL, snowUniforms, snowUniformValues } from "./snowShader";
import { attachSnowDevice, getSnowTextures, snowBindings, subscribeSnow, type SnowGpuState } from "./snowGpu";

// The same public bucket through its two S3 addresses (byte-identical tiles, CORS *): S3 speaks HTTP/1.1, so the browser
// opens 6 connections per host; two hosts double the tiles in flight. deck picks the host by a hash of the tile id, so a
// tile always comes from the same URL and stays in the browser cache.
export const TERRAIN_TILES = ["https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png", "https://elevation-tiles-prod.s3.amazonaws.com/terrarium/{z}/{x}/{y}.png"];
export const TERRAIN_CREDIT_DEM = "Terrain Tiles (AWS Open Data: USGS 3DEP, SRTM, GMTED)";

/**
 * Land palettes: 10 elevation bands (0/15/40/80/150/300/500/800/1200/1500 m), contour ink, shadow tint and highlight.
 * All stay quieter than the ocean colour so the swell reads first. `dark` swaps town-label ink/halo.
 */
export interface LandPalette {
  label: string; bands: string[]; ink: string; shadow: string; light: string; dark?: boolean;
  /** inland water (lakes, rivers): fill, shoreline, label ink */
  water: string; waterEdge: string; waterText: string;
}
export const LAND_PALETTES = {
  sage: { label: "Sage topo", bands: ["#d9ebc4", "#c9e3b0", "#badba1", "#b3d491", "#ccd996", "#e0d496", "#ddbf8f", "#c9a687", "#b59c96", "#f2f0f5"], ink: "#6e5942", shadow: "#dbe6ff", light: "#0f0c05", water: "#9fcfe0", waterEdge: "#5e9fb8", waterText: "#2f6f8a" },
  sageVivid: { label: "Sage vivid", bands: ["#d2f3ab", "#c1f093", "#afea83", "#ace671", "#d4eb75", "#ecda7b", "#ebbd73", "#da9e68", "#ba8f84", "#f2f0f5"], ink: "#664f36", shadow: "#d8e2ff", light: "#0f0c05", water: "#9fcfe0", waterEdge: "#5e9fb8", waterText: "#2f6f8a" },
  sageBold: { label: "Sage bold", bands: ["#bde58e", "#ace07b", "#9cdc6b", "#9ad85b", "#c3da62", "#dbc866", "#daab5f", "#d58c4c", "#b97463", "#f4f2f7"], ink: "#5a432c", shadow: "#d4dcff", light: "#120e06", water: "#98cbe0", waterEdge: "#5898b3", waterText: "#2b6680" },
  stone: { label: "Sand & stone", bands: ["#efebe3", "#e9e4d8", "#e2dccd", "#d9d1bf", "#cfc5b0", "#c2b59e", "#b3a48d", "#a0917e", "#8e8279", "#f4f2ef"], ink: "#8c7b66", shadow: "#dde3f0", light: "#0d0b08", water: "#b7d3dd", waterEdge: "#7fa6b5", waterText: "#3f6d80" },
  mono: { label: "Slate ink", bands: ["#e7eeee", "#dbe6e6", "#cfdddf", "#c2d4d7", "#b4c9cd", "#a4bcc2", "#93adb5", "#8199a4", "#6f8795", "#eef3f5"], ink: "#3f5e6b", shadow: "#d6e2f5", light: "#0a0d0f", water: "#b3cdd6", waterEdge: "#6f97a6", waterText: "#2f5a6b" },
  riso: { label: "Riso pastel", bands: ["#ddf3e8", "#cdeedd", "#bfe7d2", "#f6e3c9", "#f8d5be", "#f4c4b7", "#e9b7c9", "#d4aed8", "#bda9e0", "#f7f3ff"], ink: "#6d5a8c", shadow: "#e6d9ff", light: "#100c10", water: "#bfe3ef", waterEdge: "#86b9cc", waterText: "#4a7f94" },
  terracotta: { label: "Terracotta", bands: ["#f3e6d3", "#f0dcc4", "#ebcfb1", "#e6c09c", "#e0ae87", "#d69a75", "#c98767", "#b4745e", "#9c6559", "#f7efe8"], ink: "#7a4b3a", shadow: "#e0dcf2", light: "#120a05", water: "#b3d2dc", waterEdge: "#7aa3b3", waterText: "#3c6b7e" },
  toon: { label: "Toon forest", bands: ["#cfe8b8", "#b7dd9c", "#9fd281", "#86c56b", "#74b45f", "#7aa35c", "#8e9660", "#9a8468", "#a28a85", "#ffffff"], ink: "#3e5a34", shadow: "#cfdcff", light: "#12100a", water: "#8fd0ea", waterEdge: "#4c9ec0", waterText: "#1f6788" },
  // dark bands barely show multiplied shading, so Midnight leans on the additive highlight (moonlit ridges), a deep
  // blue shadow tint, wide teal→moss→bronze band steps and bright mint contour ink
  graphite: { label: "Graphite", bands: ["#131f28", "#162630", "#192d36", "#1c343b", "#243b42", "#2b4149", "#354f5d", "#466074", "#728e9e", "#9cb4c3"], ink: "#b0d3e0", shadow: "#7594ac", light: "#9bc4da", dark: true, water: "#0c2739", waterEdge: "#5e95af", waterText: "#b6ddf3" },
  midnight: { label: "Midnight", bands: ["#1f3137", "#274245", "#2f514b", "#375d4a", "#3f6943", "#5a7647", "#7e874f", "#988857", "#a2876d", "#c7cbd1"], ink: "#9ff0d6", shadow: "#8595cc", light: "#4e5a5e", dark: true, water: "#17506a", waterEdge: "#4fb2d6", waterText: "#a6dcf0" },
} satisfies Record<string, LandPalette>;
export type LandPaletteId = keyof typeof LAND_PALETTES;
const hex = (h: string): [number, number, number, number] => [parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255, 1];
export const hexRgb = (h: string): [number, number, number] => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];

/**
 * The map overlay's pixel density: the screen's own, up to 2× (MarineMap's MapboxOverlay useDevicePixels). A 3× phone at 3×
 * shaded 2.25 times the pixels of 2× in this fragment shader, 30 times a second, for a difference the eye cannot find at
 * arm's length; the lines below keep their on-screen width either way.
 */
export const overlayPixelRatio = () => (typeof window === "undefined" ? 1 : Math.min(window.devicePixelRatio || 1, 2));
/** Line widths in the terrain shader were tuned on a 1.5× overlay: scale them so lines keep that on-screen width. */
const linePxScale = () => Math.max(1, overlayPixelRatio() / 1.5);

const terrainUniforms = {
  name: "terrain",
  // one field per line: luma.gl's uniform-block reflection parses the block line by line
  fs: `layout(std140) uniform terrainUniforms {
  float interval;
  float tileM;
  float exag;
  float lineAlpha;
  float isoAlpha;
  float pxScale;
  vec4 c0;
  vec4 c1;
  vec4 c2;
  vec4 c3;
  vec4 c4;
  vec4 c5;
  vec4 c6;
  vec4 c7;
  vec4 c8;
  vec4 c9;
  vec4 ink;
  vec4 shadowTint;
  vec4 highlight;
  vec4 water;
  vec4 depthXform;
} terrain;
`,
  uniformTypes: { interval: "f32", tileM: "f32", exag: "f32", lineAlpha: "f32", isoAlpha: "f32", pxScale: "f32", c0: "vec4<f32>", c1: "vec4<f32>", c2: "vec4<f32>", c3: "vec4<f32>", c4: "vec4<f32>", c5: "vec4<f32>", c6: "vec4<f32>", c7: "vec4<f32>", c8: "vec4<f32>", c9: "vec4<f32>", ink: "vec4<f32>", shadowTint: "vec4<f32>", highlight: "vec4<f32>", water: "vec4<f32>", depthXform: "vec4<f32>" },
} as const;

const FS_FILTER = /* glsl */ `{
  // elevation in metres and its exact slope, decoded per texel and interpolated in full precision (see ELEV_GLSL)
  vec3 eg = terrainHeightGrad(elevTex, geometry.uv);
  float e = eg.x;
  float h = max(e, 0.0);

  // ground slope. uv: u east, v south across the tile; tileM = ground metres across the tile (Mercator tiles are locally
  // square). Where a pixel covers under a texel (every flat view) the slope is the elevation surface's own, per pixel:
  // screen-space derivatives are shared by each 2×2 pixel block, which drew the relief as small squares on phones.
  // Where a pixel spans several texels (far off in the tilted view) the screen-space slope, solved against the uv
  // derivatives, averages over the pixel's footprint and so does not shimmer.
  vec2 du = dFdx(geometry.uv), dv = dFdy(geometry.uv);
  float ex = dFdx(e), ey = dFdy(e), det = du.x * dv.y - du.y * dv.x;
  vec2 guvScreen = abs(det) > 1e-12 ? vec2(ex * dv.y - ey * du.y, ey * du.x - ex * dv.x) / det : vec2(0.0);
  vec2 texels = fwidth(geometry.uv) * vec2(textureSize(elevTex, 0));
  vec2 guv = mix(eg.yz, guvScreen, smoothstep(1.0, 2.0, max(texels.x, texels.y)));
  vec2 g = vec2(guv.x, -guv.y) / terrain.tileM * terrain.exag;
  vec3 nrm = normalize(vec3(-g, 1.0));
  vec3 sun = normalize(vec3(-0.6, 0.65, 0.9));
  float lam = dot(nrm, sun);

  // Interpolate the hypsometric tint between real elevation stops. A shelf of
  // nearly level ground must not acquire a false cliff at a palette boundary.
  const int NB = 10;
  float stops[10] = float[10](0.0, 15.0, 40.0, 80.0, 150.0, 300.0, 500.0, 800.0, 1200.0, 1500.0);
  vec3 cols[10] = vec3[10](terrain.c0.rgb, terrain.c1.rgb, terrain.c2.rgb, terrain.c3.rgb, terrain.c4.rgb,
                           terrain.c5.rgb, terrain.c6.rgb, terrain.c7.rgb, terrain.c8.rgb, terrain.c9.rgb);
  vec3 base = cols[0];
  for (int k = 1; k < NB; k++) {
    float f = clamp((h - stops[k-1]) / (stops[k] - stops[k-1]), 0.0, 1.0);
    base += (cols[k] - cols[k-1]) * f;
  }

  // A broad NW key with a softer NE fill reveals both sides of a spur.
  // A second, wider slope sample distinguishes shoulders from gullies.
  // Screen derivatives already filter distant ground. Fade the wide sample
  // near tile edges, where neighbours are unknown, rather than invent data.
  float spread = max(texels.x, texels.y);
  float shadow = 1.0 - smoothstep(-0.28, 0.73, lam);
  float light = smoothstep(0.70, 1.0, lam);
  float fillLight = clamp(dot(nrm, vec3(0.74,0.32,0.59)),0.0,1.0);
  float rim = clamp(1.0 - nrm.z, 0.0, 1.0);
  ivec2 dim = textureSize(elevTex, 0);
  ivec2 at = ivec2(geometry.uv * vec2(dim));
  vec2 edge = min(geometry.uv, 1.0 - geometry.uv) * vec2(dim);
  float wide = smoothstep(5.0, 12.0, min(edge.x,edge.y)) * (1.0 - smoothstep(1.2, 3.5, spread));
  float shoulder = 0.0;
  if (wide > 0.0) {
    ivec2 mx = dim - 1;
    float west = terrainTexel(elevTex, at - ivec2(5,0), mx);
    float east = terrainTexel(elevTex, at + ivec2(5,0), mx);
    float north = terrainTexel(elevTex, at - ivec2(0,5), mx);
    float south = terrainTexel(elevTex, at + ivec2(0,5), mx);
    float rise = terrainTexel(elevTex, at, mx) - (east+west+north+south)*0.25;
    shoulder = wide * clamp(rise * float(dim.x) / terrain.tileM, -0.45, 0.45);
  }
  vec3 shade = mix(terrain.shadowTint.rgb, vec3(1.0), 1.0 - shadow * 0.52);
  float gain = 0.59 + 0.47 * clamp(lam, -0.2, 1.0) + 0.15 * fillLight;
  vec3 rgb = base * shade * (gain + 0.38 * shoulder)
           + terrain.highlight.rgb * (light * 0.205 + rim * fillLight * 0.065 + max(0.0, shoulder) * 0.12);

  // Apply the shared display curve before the snow field and contour ink.
  rgb = printLight(rgb, 0.22);

  // snow mode (snowShader.ts): skipped on the uniform snow.on when off; lakes below still paint over snow
${SNOW_FS_APPLY}

  // contour lines (antialiased); index every 5th; fade where lines would crowd. Widths are in pixels × pxScale, so a line
  // is as wide on a 3× phone as on a laptop. No 0 m line: the land mask already draws the shore, and a contour there only
  // traced it again in specks along every low, ragged coast.
  float px = terrain.pxScale;
  float v = h / terrain.interval, fv = max(fwidth(v), 1e-5) * px;
  float dMinor = abs(fract(v - 0.5) - 0.5) / fv;
  float minor = 1.0 - smoothstep(0.10, 0.90, dMinor);
  float v5 = v / 5.0, fv5 = max(fwidth(v5), 1e-5) * px;
  float major = 1.0 - smoothstep(0.36, 1.17, abs(fract(v5 - 0.5) - 0.5) / fv5);
  // Keep index contours when the smaller interval is too dense to resolve.
  minor *= 1.0 - smoothstep(0.11, 0.28, fv);
  major *= 1.0 - smoothstep(0.12, 0.29, fv5);
  float line = max(minor * 0.45, major) * step(0.5, v) * terrain.lineAlpha;
  float litGround = smoothstep(0.48, 0.69, dot(rgb, vec3(0.21,0.72,0.07)));
  vec3 ink = mix(terrain.ink.rgb, vec3(0.085,0.15,0.22), litGround);
  rgb = mix(rgb, ink, line * 0.34);

  // inland water (exact OpenStreetMap shorelines rasterised per tile, antialiased edge): covers relief and contours.
  // Where a survey measured the lake bed, it is shaded like the ocean near the NH coast (same depth ramp, bed relief and
  // isobath levels/colours); elsewhere it stays the flat surface colour: depth not surveyed, never estimated.
  float wet = texture(waterTex, geometry.uv).r;
  vec3 waterRgb = terrain.water.rgb;
  vec3 lake = lakeDepthAt(geometry.uv);
  // derivatives outside any branch (their value is undefined in non-uniform control flow)
  float d = lake.x, ddx = dFdx(d), ddy = dFdy(d), fd = max(fwidth(d), 1e-4);
  // isobaths at the ocean's levels (majors 10/20/50/100/150 m). A stepped survey has no values between its bands, so its
  // line is drawn where the band crosses the level (the step() flips between neighbouring pixels).
  float iso = 0.0;
  for (int k = 0; k < 11; k++) {
    float lv = ISO[k];
    float onSmooth = 1.0 - smoothstep(0.3, 1.1, abs(d - lv) / (fd * px));
    float onBand = step(0.5, fwidth(step(lv, d)));
    bool major = lv == 10.0 || lv == 20.0 || lv == 50.0 || lv == 100.0 || lv == 150.0;
    iso = max(iso, mix(onSmooth, onBand, lake.z) * (major ? 0.80 : 0.59));
  }
  if (lake.y > 0.5) {
    vec3 wc = lakeRamp(d);
    vec2 gb = det != 0.0 ? -vec2(ddx * dv.y - ddy * du.y, ddy * du.x - ddx * dv.x) / det : vec2(0.0);
    gb = vec2(gb.x, -gb.y) / terrain.tileM * 14.0;
    float bl = (0.46 * gb.x - 0.46 * gb.y + 0.76) / sqrt(1.0 + dot(gb, gb));
    wc *= clamp(1.0 + (bl - 0.76) * 1.4, 0.65, 1.3);
    vec3 isoRgb = mix(vec3(93.0, 151.0, 173.0), vec3(126.0, 179.0, 192.0), step(0.7, iso)) / 255.0;
    waterRgb = mix(wc, isoRgb, iso * terrain.isoAlpha);
  }
  rgb = mix(rgb, waterRgb, wet);

  color = vec4(rgb, color.a);
}`;

// tile bounds and the lift (vertical exaggeration × tilt, 0 when top-down). Declared in both stages (one block, like
// deck's own layer uniforms): the fragment stage needs the tile bounds to place each pixel on the snow grid.
const RELIEF_BLOCK = `layout(std140) uniform reliefUniforms {
  vec4 tileBounds;
  float lift;
} relief;
`;
const reliefUniforms = {
  name: "relief",
  vs: RELIEF_BLOCK,
  fs: RELIEF_BLOCK,
  uniformTypes: { tileBounds: "vec4<f32>", lift: "f32" },
} as const;

// Terrarium packs e = (R·256 + G + B/256) − 32768 m into three bytes. The GPU's hardware filter blends those bytes at low
// precision before they are decoded, which is 1-2 m of noise; magnified (a coarser parent tile standing in while zooming,
// or overzoom past 15) the shading and contours amplify it into zebra stripes, checkerboards and blocks. So decode each
// texel exactly and interpolate the metres here with Catmull-Rom (smooth slope, passes through the samples). Taps past
// the tile edge are point-reflected (2·edge − inside) so the slope carries on and tile seams do not flatten.
const ELEV_GLSL = /* glsl */ `
uniform sampler2D elevTex;
uniform sampler2D waterTex;
float terrainTexel(sampler2D t, ivec2 p, ivec2 mx) {
  ivec2 q = clamp(p, ivec2(0), mx);
  vec3 c = texelFetch(t, q, 0).rgb * 255.0;
  float e = c.r * 256.0 + c.g + c.b / 256.0 - 32768.0;
  if (q == p) return e;
  vec3 r = texelFetch(t, clamp(2 * q - p, ivec2(0), mx), 0).rgb * 255.0;
  return 2.0 * e - (r.r * 256.0 + r.g + r.b / 256.0 - 32768.0);
}
vec4 terrainCR(float t) {
  float t2 = t * t, t3 = t2 * t;
  return vec4(-0.5 * t3 + t2 - 0.5 * t, 1.5 * t3 - 2.5 * t2 + 1.0, -1.5 * t3 + 2.0 * t2 + 0.5 * t, 0.5 * t3 - 0.5 * t2);
}
float terrainHeight(sampler2D t, vec2 uv) {
  ivec2 sz = textureSize(t, 0), mx = sz - 1;
  vec2 p = uv * vec2(sz) - 0.5, f = fract(p);
  ivec2 i0 = ivec2(floor(p));
  vec4 wx = terrainCR(f.x), wy = terrainCR(f.y);
  float e = 0.0;
  for (int y = 0; y < 4; y++) {
    float row = 0.0;
    for (int x = 0; x < 4; x++) row += wx[x] * terrainTexel(t, i0 + ivec2(x - 1, y - 1), mx);
    e += wy[y] * row;
  }
  return e;
}
// derivative of terrainCR's weights in t
vec4 terrainCRd(float t) {
  float t2 = t * t;
  return vec4(-1.5 * t2 + 2.0 * t - 0.5, 4.5 * t2 - 5.0 * t, -4.5 * t2 + 4.0 * t + 0.5, 1.5 * t2 - t);
}
/** (elevation, d elevation / du, d elevation / dv) from the same Catmull-Rom surface as terrainHeight, in one pass. */
vec3 terrainHeightGrad(sampler2D t, vec2 uv) {
  ivec2 sz = textureSize(t, 0), mx = sz - 1;
  vec2 p = uv * vec2(sz) - 0.5, f = fract(p);
  ivec2 i0 = ivec2(floor(p));
  vec4 wx = terrainCR(f.x), wy = terrainCR(f.y), dx = terrainCRd(f.x), dy = terrainCRd(f.y);
  vec3 r = vec3(0.0);
  for (int y = 0; y < 4; y++) {
    float row = 0.0, rowD = 0.0;
    for (int x = 0; x < 4; x++) { float s = terrainTexel(t, i0 + ivec2(x - 1, y - 1), mx); row += wx[x] * s; rowD += dx[x] * s; }
    r += vec3(wy[y] * row, wy[y] * rowD, dy[y] * row);
  }
  return vec3(r.x, r.yz * vec2(sz));
}
`;
// Measured lake depth (decimetres in R*256+G, B = source, A = 255 continuous grid / 100 + band interval in ft for stepped
// contour or point surveys / 0 not surveyed). A pixel is never filled from a neighbour: unsurveyed stays unsurveyed.
// Between four measured texels of the same survey the depth is interpolated; a stepped survey is then put back on its
// band (to the nearer band floor, so edges run midway between texels instead of as texel staircases).
// Colours: the ocean's CRM depth ramp (workers/nesurf/offshore.py stops, what the NH coast shows from zoom 9).
const LAKE_GLSL = /* glsl */ `
uniform sampler2D depthTex;
const float ISO[11] = float[11](2.0, 5.0, 10.0, 15.0, 20.0, 30.0, 40.0, 50.0, 75.0, 100.0, 150.0);
float lakeDm(vec4 c) { return (c.r * 65280.0 + c.g * 255.0) * 0.1; }
float lakeStep(vec4 c) { float a = c.a * 255.0; return a > 250.0 ? 0.0 : (a - 100.0) * 0.3048; }   // band interval m, 0 = continuous
// (depth m, surveyed 0/1, stepped 0/1)
vec3 lakeDepthAt(vec2 uv0) {
  vec2 uv = uv0 * terrain.depthXform.z + terrain.depthXform.xy;   // into the (ancestor) depth tile
  ivec2 sz = textureSize(depthTex, 0), mx = sz - 1;
  vec4 cn = texelFetch(depthTex, clamp(ivec2(floor(uv * vec2(sz))), ivec2(0), mx), 0);
  if (cn.a < 0.25) return vec3(0.0);   // not surveyed here
  float st = lakeStep(cn);
  // bilinear over the four surrounding texels, counting only texels of the same survey (renormalised)
  vec2 p = uv * vec2(sz) - 0.5, f = fract(p); ivec2 i0 = ivec2(floor(p));
  float acc = 0.0, ws = 0.0;
  for (int j = 0; j < 2; j++) for (int i = 0; i < 2; i++) {
    vec4 c = texelFetch(depthTex, clamp(i0 + ivec2(i, j), ivec2(0), mx), 0);
    float w = (i == 0 ? 1.0 - f.x : f.x) * (j == 0 ? 1.0 - f.y : f.y) * float(c.a > 0.25 && c.b == cn.b && c.a == cn.a);
    acc += w * lakeDm(c); ws += w;
  }
  float z = ws > 1e-4 ? acc / ws : lakeDm(cn);
  if (st > 0.0) z = floor((z + 0.5 * st) / st) * st;   // back onto the survey's band
  return vec3(z, 1.0, st > 0.0 ? 1.0 : 0.0);
}
vec3 lakeRamp(float d) {
  const float S[8] = float[8](0.0, 2.0, 5.0, 10.0, 20.0, 40.0, 80.0, 150.0);
  const vec3 C[8] = vec3[8](vec3(56.0, 116.0, 119.0), vec3(46.0, 102.0, 111.0), vec3(35.0, 86.0, 101.0), vec3(26.0, 70.0, 89.0),
                            vec3(19.0, 56.0, 76.0), vec3(16.0, 44.0, 64.0), vec3(13.0, 34.0, 52.0), vec3(9.0, 23.0, 37.0));
  vec3 c = C[0];
  for (int k = 1; k < 8; k++) c = mix(c, C[k], clamp((d - S[k - 1]) / (S[k] - S[k - 1]), 0.0, 1.0));
  return c / 255.0;
}
`;
const VS_DECL = ELEV_GLSL + /* glsl */ `
float reliefMercY(float latDeg) { return log(tan(0.7853981634 + radians(latDeg) * 0.5)); }
`;
const VS_SIZE = /* glsl */ `{
  // unit mesh: size = (u, v, skirt), u east and v south across the tile. Put each vertex on the tile's Mercator rows (the
  // texture is linear in Mercator y, not latitude) and lift it by the decoded elevation; skirt vertices hang to sea level
  // so a crack between neighbouring tiles shows a wall of the same colour instead of the ocean behind it.
  vec4 tb = relief.tileBounds;
  float u = size.x, v = size.y, skirt = size.z;
  float lat = degrees(2.0 * atan(exp(mix(reliefMercY(tb.w), reliefMercY(tb.y), v))) - 1.5707963268);
  // top-down nothing is lifted: skip the 16-tap height read for every vertex (a uniform, so every vertex takes one branch)
  float h = relief.lift > 0.0 ? max(terrainHeight(elevTex, vec2(u, v)), 0.0) : 0.0;
  // +1 m keeps sea-level land just above the flat layers it is drawn over, so the two never z-fight when tilted
  size = vec3(u * (tb.z - tb.x), lat - tb.y, skirt > 0.5 ? 0.0 : (h + 1.0) * relief.lift);
}`;

/** Unit grid mesh (n × n quads) with skirts on all four edges; positions = (u, v, skirt flag), texCoords = (u, v). */
let MESH: ReturnType<typeof buildReliefMesh> | null = null;
function buildReliefMesh(n: number) {
  const m = n + 1, pos: number[] = [], uv: number[] = [], idx: number[] = [];
  const add = (u: number, v: number, skirt: number) => { pos.push(u, v, skirt); uv.push(u, v); return pos.length / 3 - 1; };
  for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) add(i / n, j / n, 0);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const a = j * m + i, b = a + 1, c = a + m, d = c + 1; idx.push(a, b, d, a, d, c); }
  const edges = [Array.from({ length: m }, (_, i) => i), Array.from({ length: m }, (_, i) => n * m + i), Array.from({ length: m }, (_, j) => j * m), Array.from({ length: m }, (_, j) => j * m + n)];
  for (const e of edges) {
    const sk = e.map((k) => add(pos[k * 3], pos[k * 3 + 1], 1));
    for (let k = 0; k < e.length - 1; k++) idx.push(e[k], e[k + 1], sk[k + 1], e[k], sk[k + 1], sk[k]);
  }
  return { attributes: { positions: { size: 3, value: new Float32Array(pos) }, texCoords: { size: 2, value: new Float32Array(uv) } }, indices: { size: 1, value: new Uint32Array(idx) } };
}
const reliefMesh = () => (MESH ??= buildReliefMesh(64 * SPLIT));   // 64 cells per 256 source texels, as before the tiles were merged
// the mesh layer lights its colour after the stylized shader; ambient 1 (deck's default ambient light is white at
// intensity 1) with no diffuse or specular passes the stylized colour through unchanged
const PASS_THROUGH = { ambient: 1, diffuse: 0, shininess: 1, specularColor: [0, 0, 0] as [number, number, number] };
const FULL_TILT = 55;   // the app's 3D pitch: full lift there, none top-down

const paletteCache = new WeakMap<LandPalette, Record<string, [number, number, number, number]>>();
/** A palette's shader colours, parsed once. */
function paletteUniforms(pal: LandPalette) {
  let u = paletteCache.get(pal);
  if (!u) { u = { ...Object.fromEntries(pal.bands.map((c, k) => [`c${k}`, hex(c)])), ink: hex(pal.ink), shadowTint: hex(pal.shadow), highlight: hex(pal.light), water: hex(pal.water) }; paletteCache.set(pal, u); }
  return u;
}

/** One elevation tile rendered through the stylized shader, lifted by its own elevation as the map tilts. */
type TileProps = { elevation?: ImageBitmap | null; water?: Uint8Array | null; waterSize?: number; depth?: Uint8Array | null; depthSize?: number; depthXform?: [number, number, number]; tileM?: number; lineAlpha?: number; palette?: LandPalette; tileBounds?: [number, number, number, number]; maxLift?: number; snow?: boolean };
/** Per-tile state shared by every instance deck matches to this tile (deck moves `state` to the new instance). */
type TileState = { model?: { shaderInputs: { setProps: (p: Record<string, unknown>) => void }; setBindings: (b: Record<string, unknown>) => void; terrainKey?: string; snowKey?: string };
  elevTex?: Texture | null; waterTex?: Texture | null; depthTex?: Texture | null; texModel?: unknown;
  /** the current layer instance (redraw target of the snow subscription) and that subscription */
  snowLayer?: { setNeedsRedraw: () => void }; snowUnsub?: (() => void) | null };
export class StylizedTerrainTile extends SimpleMeshLayer<unknown, TileProps> {
  static layerName = "StylizedTerrainTile";
  static defaultProps = { ...SimpleMeshLayer.defaultProps, elevation: null, water: null, waterSize: 0, depth: null, depthSize: 0, depthXform: [0, 0, 1], tileM: 1e5, lineAlpha: 1, palette: LAND_PALETTES.sage, tileBounds: [0, 0, 1, 1], maxLift: Infinity, snow: false } as unknown as typeof SimpleMeshLayer.defaultProps;
  getShaders() {
    const s = super.getShaders();
    return { ...s, modules: [...s.modules, terrainUniforms, reliefUniforms, snowUniforms], inject: { ...(s.inject ?? {}), "vs:#decl": VS_DECL, "vs:DECKGL_FILTER_SIZE": VS_SIZE, "fs:#decl": film + ELEV_GLSL + LAKE_GLSL + SNOW_FS_DECL, "fs:DECKGL_FILTER_COLOR": FS_FILTER } };
  }
  // The elevation texture is made here, not through the mesh layer's `texture` prop: deck builds a full mip chain for every
  // image texture (9 levels per tile, on the main thread as tiles stream in while panning), and elevation is only ever
  // read at level 0 (mipmaps of Terrarium's split channels would also decode to wrong heights).
  updateState(params: Parameters<SimpleMeshLayer["updateState"]>[0]) {
    super.updateState(params as never);
    const { props, oldProps } = params as unknown as { props: TileProps; oldProps: TileProps };
    const st = this.state as unknown as { model?: unknown; elevTex?: Texture | null; waterTex?: Texture | null; depthTex?: Texture | null; texModel?: unknown };
    if (props.depth !== oldProps.depth || !st.depthTex) {
      st.depthTex?.destroy();
      const d = props.depth, n = props.depthSize ?? 0;   // nearest: the bytes encode depth, the shader decodes then interpolates
      st.depthTex = this.context.device.createTexture({ data: d && n ? d : new Uint8Array(4), width: d && n ? n : 1, height: d && n ? n : 1, format: "rgba8unorm", mipLevels: 1,
        sampler: { minFilter: "nearest", magFilter: "nearest", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge" } });
    }
    if (props.water !== oldProps.water || !st.waterTex) {
      st.waterTex?.destroy();
      const w = props.water, n = props.waterSize ?? 0;
      // one byte per pixel (water coverage); linear filtering keeps the rasterised shoreline antialiased
      st.waterTex = this.context.device.createTexture({ data: w && n ? w : new Uint8Array([0]), width: w && n ? n : 1, height: w && n ? n : 1, format: "r8unorm", mipLevels: 1,
        sampler: { minFilter: "linear", magFilter: "linear", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge" } });
    }
    if (props.elevation !== oldProps.elevation) {
      st.elevTex?.destroy();
      const img = props.elevation;
      st.elevTex = img ? this.context.device.createTexture({ data: img, width: img.width, height: img.height, mipLevels: 1,
        sampler: { minFilter: "nearest", magFilter: "nearest", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge" } }) : null;
      st.texModel = null;
    }
    // bind it as the mesh layer's own sampler (setTexture is private in the typings; this is what it does)
    if (st.elevTex && st.model && st.texModel !== st.model) {
      (st.model as { shaderInputs: { setProps: (p: Record<string, unknown>) => void } }).shaderInputs.setProps({ simpleMesh: { sampler: st.elevTex, hasTexture: true } });
      st.texModel = st.model;
    }
    // snow: a snowGpu change (upload landed, Play frame, look switch) must redraw deck itself (the overlay draws on its own
    // canvas, so map.triggerRepaint alone does not); the subscription lives as long as the tile shows snow
    const ts = this.state as unknown as TileState;
    ts.snowLayer = this;
    if (props.snow && !ts.snowUnsub) ts.snowUnsub = subscribeSnow(() => ts.snowLayer?.setNeedsRedraw());
    else if (!props.snow && ts.snowUnsub) { ts.snowUnsub(); ts.snowUnsub = null; }
  }
  finalizeState(context: Parameters<SimpleMeshLayer["finalizeState"]>[0]) {
    const st = this.state as unknown as TileState;
    st.elevTex?.destroy(); st.waterTex?.destroy(); st.depthTex?.destroy();
    // the snow textures belong to the snowGpu singleton (shared by every tile): never destroyed here
    st.snowUnsub?.(); st.snowUnsub = null; st.snowLayer = undefined;
    super.finalizeState(context);
  }
  draw(opts: Parameters<SimpleMeshLayer["draw"]>[0]) {
    const st = this.state as unknown as TileState, model = st.model;
    const p = this.props as TileProps, pal: LandPalette = p.palette ?? LAND_PALETTES.sage;
    // snow state comes from the snowGpu singleton, never from props (DESIGN F10); null when snow is off or not resident yet
    let snow: SnowGpuState | null = null;
    if (p.snow) { attachSnowDevice(this.context.device); snow = getSnowTextures(); }
    // White look: the palette's near-white top band takes the band below it, so high ground never reads as snow
    const white = !!snow && snow.paint && snow.look === 1;
    // Everything that follows the zoom or the pitch is read from the camera here, at draw time. As tile props they changed
    // on most frames of a zoom, and any change makes deck re-render the sub-layer of every cached tile (up to 256). The lift
    // follows the live pitch, so the relief rises and settles with the tilt animation without rebuilding layers.
    const vp = this.context.viewport as unknown as { pitch?: number; zoom: number }, zoom = vp.zoom;
    const tilt = Math.max(0, Math.min(1, (vp.pitch ?? 0) / FULL_TILT));
    const lift = Math.min(reliefExaggeration(zoom), p.maxLift ?? Infinity) * tilt, b = p.tileBounds ?? [0, 0, 1, 1];
    const interval = contourInterval(zoom), exag = Math.round(terrainExaggeration(zoom) * 100) / 100;
    const isoAlpha = Math.round(Math.max(0, Math.min(1, (zoom - 10) / 2)) * 20) / 20;   // lake isobaths fade in like the ocean's (zoom 10-12)
    // a tilted view draws ~80 of these every frame while the map moves: re-send the uniforms only when they change
    const dx = p.depthXform ?? [0, 0, 1];
    const pxScale = linePxScale();
    const key = `${interval}|${p.tileM}|${exag}|${p.lineAlpha}|${isoAlpha}|${pxScale}|${dx.join(",")}|${pal.label}|${b.join(",")}|${lift.toFixed(4)}|${white ? 1 : 0}`;
    if (model && model.terrainKey !== key) {
      model.terrainKey = key;
      const pu = paletteUniforms(pal);
      model.shaderInputs.setProps({
        terrain: { interval, tileM: p.tileM ?? 1e5, exag, lineAlpha: p.lineAlpha ?? 1, isoAlpha, pxScale, ...pu, ...(white ? { c9: pu.c8 } : {}), depthXform: [dx[0], dx[1], dx[2], 0] },
        relief: { tileBounds: b, lift },
      });
    }
    // C12 snowKey: on | look | mixT | step slots | line | lift | ground | palette (the gpu key carries all but on and palette)
    const snowKey = snow ? `1|${snow.key}|${pal.dark ? 1 : 0}` : "0";
    if (model && model.snowKey !== snowKey) {
      model.snowKey = snowKey;
      model.shaderInputs.setProps({ snow: snowUniformValues(snow, !!pal.dark) });
    }
    // every sampler is bound on every draw: the snow ones fall back to 1×1 placeholders
    if (model && st.elevTex && st.waterTex && st.depthTex) model.setBindings({ elevTex: st.elevTex, waterTex: st.waterTex, depthTex: st.depthTex, ...snowBindings(this.context.device, snow) });
    super.draw(opts);
  }
}

/** Contour spacing for a zoom: wide at the overview, 10 m at beach zoom. */
export const contourInterval = (zoom: number) => (zoom < 7 ? 200 : zoom < 8.5 ? 100 : zoom < 10 ? 50 : zoom < 11.5 ? 20 : 10);
/** Vertical exaggeration: New England's hills are modest; exaggerate at the overview, less up close. */
export const terrainExaggeration = (zoom: number) => 4.1 - 2.3 * Math.max(0, Math.min(1, (zoom - 6) / 6));
/**
 * Vertical exaggeration of the lifted relief in the 3D view: 6× at the overview, where New England's hills are otherwise a
 * few pixels tall (Mt Washington ≈ 28 px at zoom 7.4), easing to ~3× at zoom 9.6 and 1.6× at beach zoom.
 */
export const reliefExaggeration = (zoom: number) => 1.6 + 4.4 * Math.pow(Math.max(0, Math.min(1, (12 - zoom) / 5)), 1.5);

// ------------------------------------------------------------------------------------------ tile loading (worker)
export interface TerrainTileData { elev: ImageBitmap | null; water: Uint8Array | null; size: number; labels: LakeLabel[]; depth: Uint8Array | null; depthSize: number; depthXform: [number, number, number] }
const WATER_PX = 512;   // water mask resolution per 256-px source tile: one texel per device pixel at dpr 2
/**
 * Each land tile is SPLIT×SPLIT Terrarium tiles one level finer, stitched in the worker into one 512-px tile. Every land
 * tile is its own deck layer, and its draw costs ~0.25 ms of main-thread time whatever its size (uniforms, bindings,
 * mask): at 84 tiles (flat) to 193 (tilted) that was 20-50 ms a frame on a fast laptop, the whole frame budget twice
 * over, and the swell animation redraws the map 30 times a second. Same texels and mesh density, a quarter of the draws.
 */
const SPLIT = 2;
let pool: Worker[] | null = null, seq = 0;
const pending = new Map<number, { worker: Worker; resolve: (r: TerrainResponse) => void; reject: (err: Error) => void }>();
function workers() {
  if (!pool) {
    // a laptop overview asks for ~90 land tiles at once, each rasterising its lakes and rivers: more cores, sooner relief
    const n = Math.max(2, Math.min(4, Math.floor((navigator.hardwareConcurrency || 4) / 2)));
    pool = Array.from({ length: n }, () => {
      const w = new Worker(new URL("./terrainTile.worker.ts", import.meta.url), { type: "module" });
      w.onmessage = (e: MessageEvent<TerrainResponse>) => {
        const entry = pending.get(e.data.id);
        if (!entry) { e.data.elev?.close(); return; }
        pending.delete(e.data.id);
        entry.resolve(e.data);
      };
      w.onerror = (ev) => {
        const err = new Error(ev.message || "terrain tile worker error");
        for (const [id, entry] of pending) {
          if (entry.worker === w) { pending.delete(id); entry.reject(err); }
        }
      };
      return w;
    });
  }
  return pool;
}
/** deck's host choice: a stable hash of the tile id, so each tile always comes from the same URL (browser cache). */
const pickHost = (id: string) => { let h = 0; for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0; return TERRAIN_TILES[Math.abs(h) % TERRAIN_TILES.length]; };

// ---- open-ocean tiles are never fetched
// The land layer is clipped to the land mask, so a tile with no land in it draws nothing; at the overview more than half
// the view is sea. The land outline is rasterised once (Web Mercator, COVER_W px across the map extent, ~1 km/px) and a
// tile at zoom ≤ COVER_MAX_Z is skipped when its footprint, grown by a pixel, holds no land. Finer tiles always load (a
// small island can fall between raster pixels, and at those zooms the view holds few tiles anyway).
const COVER_BOUNDS = [-78, 35, -55, 50] as const, COVER_W = 2048, COVER_MAX_Z = 11;
let cover: { a: Uint8Array; w: number; h: number } | null = null;
const mercY = (lat: number) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
/** Give the loader the land outline (any detail level; the first one wins). */
export function setLandCoverage(fc: FeatureCollection) {
  if (cover || typeof OffscreenCanvas === "undefined") return;
  const [w0, s0, e0, n0] = COVER_BOUNDS, yN = mercY(n0), yS = mercY(s0);
  const kx = COVER_W / (e0 - w0), ky = COVER_W / (((e0 - w0) * Math.PI) / 180), h = Math.ceil((yN - yS) * ky);
  const ctx = new OffscreenCanvas(COVER_W, h).getContext("2d", { willReadFrequently: true });
  if (!ctx) return;
  const ring = (r: number[][]) => r.forEach(([lon, lat], i) => { const px = (lon - w0) * kx, py = (yN - mercY(lat)) * ky; if (i) ctx.lineTo(px, py); else ctx.moveTo(px, py); });
  ctx.fillStyle = "#fff";
  // one fill per polygon: its holes stay water, and overlapping polygons never cancel each other out
  for (const f of fc.features) {
    const g = f.geometry; if (!g) continue;
    const polys = g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : [];
    for (const poly of polys) { ctx.beginPath(); for (const r of poly) { ring(r); ctx.closePath(); } ctx.fill("evenodd"); }
  }
  const img = ctx.getImageData(0, 0, COVER_W, h).data, a = new Uint8Array(COVER_W * h);
  for (let i = 0; i < a.length; i++) a[i] = img[i * 4 + 3] > 0 ? 1 : 0;
  cover = { a, w: COVER_W, h };
}
/** false only when the land outline is known and this tile's footprint has no land. */
function tileHasLand(x: number, y: number, z: number): boolean {
  if (!cover || z > COVER_MAX_Z) return true;
  const n = 2 ** z, lon = (i: number) => (i / n) * 360 - 180, lat = (j: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * j) / n))) * 180) / Math.PI;
  const [w0, , e0, n0] = COVER_BOUNDS, kx = cover.w / (e0 - w0), ky = cover.w / (((e0 - w0) * Math.PI) / 180), yN = mercY(n0);
  const x0 = Math.max(0, Math.floor((lon(x) - w0) * kx) - 1), x1 = Math.min(cover.w - 1, Math.ceil((lon(x + 1) - w0) * kx) + 1);
  const y0 = Math.max(0, Math.floor((yN - mercY(lat(y))) * ky) - 1), y1 = Math.min(cover.h - 1, Math.ceil((yN - mercY(lat(y + 1))) * ky) + 1);
  if (x0 > x1 || y0 > y1) return false;   // wholly outside the map extent
  for (let j = y0; j <= y1; j++) for (let i = x0, r = j * cover.w; i <= x1; i++) if (cover.a[r + i]) return true;
  return false;
}
const NO_LAND: TerrainTileData = { elev: null, water: null, size: 0, labels: [], depth: null, depthSize: 0, depthXform: [0, 0, 1] };

function loadTerrainTile(tile: { index: { x: number; y: number; z: number }; id: string; signal?: AbortSignal }): Promise<TerrainTileData> {
  if (!tileHasLand(tile.index.x, tile.index.y, tile.index.z)) return Promise.resolve(NO_LAND);
  const { x, y, z } = tile.index, id = ++seq, ws = workers(), w = ws[id % ws.length];
  // the source tiles, row by row; each keeps the host it had as its own tile (deck's id "x-y-z"), so the browser cache still serves it
  const cz = z + Math.log2(SPLIT), children: TerrainRequest["children"] = [];
  for (let j = 0; j < SPLIT; j++) for (let i = 0; i < SPLIT; i++) {
    const cx = x * SPLIT + i, cy = y * SPLIT + j;
    children.push({ z: cz, x: cx, y: cy, url: tileHasLand(cx, cy, cz) ? pickHost(`${cx}-${cy}-${cz}`).replace("{z}", String(cz)).replace("{x}", String(cx)).replace("{y}", String(cy)) : null });
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => { pending.delete(id); w.postMessage({ abort: id }); reject(new DOMException("aborted", "AbortError")); };
    tile.signal?.addEventListener("abort", onAbort, { once: true });
    pending.set(id, {
      worker: w,
      resolve: (r) => { tile.signal?.removeEventListener("abort", onAbort); if (!r.elev) { reject(new Error(r.error ?? "terrain tile failed")); return; } resolve({ elev: r.elev, water: r.water, size: r.size, labels: r.labels, depth: r.depth, depthSize: r.depthSize, depthXform: r.depthXform }); },
      reject: (err) => { tile.signal?.removeEventListener("abort", onAbort); reject(err); },
    });
    w.postMessage({ id, z, x, y, split: SPLIT, children, size: WATER_PX } satisfies TerrainRequest);
  });
}

/** Lake names seen in loaded tiles (OpenStreetMap water_name, class lake), kept for the session; `z` = first tile zoom. */
export const lakeLabels = new Map<string, LakeLabel>();
const labelListeners = new Set<() => void>();
export const onLakeLabels = (f: () => void) => { labelListeners.add(f); return () => { labelListeners.delete(f); }; };
function addLakeLabels(ls: LakeLabel[] | undefined) {
  let changed = false;
  for (const l of ls ?? []) { const key = `${l.name}|${l.lon.toFixed(1)}|${l.lat.toFixed(1)}`, cur = lakeLabels.get(key); if (!cur || l.z < cur.z) { lakeLabels.set(key, l); changed = true; } }
  if (changed) labelListeners.forEach((f) => f());
}

const mask = new MaskExtension();
/** The tile layer's z range for a lift, rounded up to the next of a few steps so a zoom gesture crosses at most one or two. */
const Z_STEPS = [1.6, 2, 2.5, 3, 4, 5, 6.01];
const zRanges = new Map<number, [number, number]>();
function zRangeFor(lift: number): [number, number] {
  const k = Z_STEPS.find((s) => s >= lift) ?? lift;
  let z = zRanges.get(k); if (!z) { z = [0, 1920 * k]; zRanges.set(k, z); }
  return z;
}
/**
 * Elevation tiles one level finer on high-density screens (phones, tablets and laptops at 2-3×). A 256-px tile is picked at
 * about one texel per CSS pixel, which on those screens is one texel per 2-3 screen pixels: fully zoomed out the relief
 * came out soft. One level finer gives ~2 texels per CSS pixel (sea-only tiles are skipped, which keeps the count down).
 */
const tileOffset = () => (typeof window !== "undefined" && window.devicePixelRatio >= 1.5 ? 1 : 0);
/**
 * Tile choice for the tilted view. deck picks one zoom for (nearly) the whole view, so the far ground, drawn small, asked
 * for as many fine tiles as the foreground: 439 zoom-15 tiles for one desktop view at zoom 12.6, ~18 s to arrive, with
 * blurry zoom-12 stand-ins next to finished tiles meanwhile. Here every tile drawn narrower than ~0.8 of its texels is
 * swapped for its parent (lib/terrainTiles.ts): the foreground keeps full detail, the distance stops over-sampling, and
 * the view needs under half the tiles. Top-down keeps deck's detail level but stages larger requests as well.
 */
const lonOfTile = (x: number, z: number) => (x / 2 ** z) * 360 - 180;
const latOfTile = (y: number, z: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** z))) * 180) / Math.PI;
class TerrainTileset extends Tileset2D {
  /** some selected tile is still on its way: every arrival re-runs the selection, so parents hand over to their children */
  private staged = false;
  constructor(opts: ConstructorParameters<typeof Tileset2D>[0]) {
    super(opts);
    const self = this as unknown as { onTileLoad: (t: unknown) => void; _viewport: unknown }, base = self.onTileLoad;
    self.onTileLoad = (t) => { base(t); if (this.staged) self._viewport = null; };   // deck reselects only when the view changed
  }
  getTileIndices(opts: Parameters<Tileset2D["getTileIndices"]>[0]) {
    const picked = super.getTileIndices(opts), vp = opts.viewport as unknown as { pitch?: number; zoom: number; project: (p: number[]) => number[] };
    this.staged = false;
    const tilted = (vp.pitch ?? 0) > 20;
    if (picked.length * SPLIT * SPLIT < (tilted ? 12 : 24)) return picked;
    const widthOf = (t: TileIndex) => {
      const c = [[t.x, t.y], [t.x + 1, t.y], [t.x + 1, t.y + 1], [t.x, t.y + 1]].map(([x, y]) => vp.project([lonOfTile(x, t.z), latOfTile(y, t.z), 0]));
      let w = 0;
      for (let i = 0; i < 4; i++) { const a = c[i], b = c[(i + 1) % 4], d = Math.hypot(a[0] - b[0], a[1] - b[1]); if (!(d < 1e5)) return Infinity; w = Math.max(w, d); }
      return w;
    };
    // top-down a tile is drawn 362-724 CSS px wide (half that with the high-density offset): keep that floor when tilted
    const sized = tilted ? coarsenSmallTiles(picked as TileIndex[], widthOf, (tileOffset() ? 102 : 204) * SPLIT, opts.minZoom ?? 0) : picked as TileIndex[];
    // The zoom-15 source level that only the high-density offset asks for (view zoom under 13.5) is left out: the source
    // data is ~10 m, a zoom-14 texel is 7 m, and side by side the two were the same picture for twice the tiles at ~95 KB each.
    const minZoom = opts.minZoom ?? 0, fine = tilted && tileOffset() && vp.zoom < 13.5 ? capZoom(sized, 14 - Math.log2(SPLIT), minZoom) : sized;
    // Then parents first, children after (lib/terrainTiles.ts): the download is megabytes, so the order is what the eye gets.
    const cache = (this as unknown as { _cache: Map<string, { isLoaded: boolean }> })._cache;
    const ready = (t: TileIndex) => cache.get(this.getTileId(t))?.isLoaded === true;
    const out = parentsFirst(fine, ready, minZoom);
    this.staged = out.some((t) => !ready(t));
    return out as typeof picked;
  }
}

// When jumping to an uncached area, keep the continuous relief visible for a
// short interval so adjacent tiles can appear together. Never blank a tile
// already on screen, and never wait indefinitely on a slow water or DEM tile.
class ReliefTileLayer extends TileLayer<TerrainTileData> {
  static layerName = "ReliefTileLayer";
  declare state: TileLayer<TerrainTileData>["state"] & {
    shown: WeakSet<object>;
    batch?: number;
    released?: boolean;
  };
  initializeState() {
    super.initializeState();
    this.state.shown = new WeakSet();
  }
  filterSubLayer(ctx: Parameters<TileLayer["filterSubLayer"]>[0]) {
    if (!super.filterSubLayer(ctx)) return false;
    const { shown, tileset } = this.state;
    const tile = (ctx.layer.props as { tile?: object }).tile;
    if (!tile || !tileset || this.props.zRange || shown.has(tile)) return true;
    const parent = (tile as {parent?: object}).parent;
    if (parent && shown.has(parent)) { shown.add(tile); return true; }
    if (!tileset.isLoaded && !this.state.released) {
      if (this.state.batch === undefined) {
        this.state.batch = window.setTimeout(() => {
          this.state.released = true;
          this.getCurrentLayer()?.setNeedsRedraw();
        }, 480);
      }
      return false;
    }
    if (tileset.isLoaded) {
      clearTimeout(this.state.batch);
      this.state.batch = undefined;
      this.state.released = false;
    }
    shown.add(tile);
    return true;
  }
  finalizeState() {
    clearTimeout(this.state.batch);
    super.finalizeState();
  }
}

/**
 * The stylized terrain as a tile layer clipped by `maskId` (the land mask). `snow` turns snow mode's paint on (textures and
 * uniforms come from snowGpu, see the file header); it is the only snow input that is a layer prop. `maxLift` caps the 3D
 * relief's vertical exaggeration (the radar's 3D view shares it with the storms).
 */
export function stylizedTerrain(maskId: string, zoom: number, palette: LandPalette = LAND_PALETTES.sage, snow = false, maxLift = Infinity, tilted = false) {
  // maxLift: the 3D radar caps the relief's exaggeration so storms and mountains share one vertical scale (radar3d.ts). The
  // contour spacing, exaggeration, lake isobaths and lift follow the camera inside StylizedTerrainTile.draw.
  const zoomOffset = tileOffset();
  return new ReliefTileLayer({
    // a lake label's `z` is the tile zoom it first appeared at: take the finer tiles' extra level off, so names show at the same zoom everywhere
    id: "land-stylized", data: TERRAIN_TILES, TilesetClass: TerrainTileset, tileSize: 256 * SPLIT, zoomOffset, getTileData: loadTerrainTile, onTileLoad: (t) => addLakeLabels((t.content as TerrainTileData | null)?.labels?.map((l) => ({ ...l, z: l.z - zoomOffset }))), minZoom: 0, maxZoom: 15 - Math.log2(SPLIT), extent: [-78, 35, -55, 50],
    // a laptop overview holds ~35 tiles (each four source tiles), over half of them empty sea; a phone keeps fewer on the GPU
    // (Safari drops the whole WebGL context when a page holds too much). Counts are a quarter of the 256-px tiles' before.
    maxRequests: 6, maxCacheSize: (typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches ? 128 : 256) / (SPLIT * SPLIT), refinementStrategy: "no-overlap", pickable: false,
    // while a zoom gesture is still moving, wait for it to rest before requesting: otherwise every zoom level passed
    // through queues its own tiles (~130 KB each) ahead of the ones that end up on screen
    debounceTime: 120,
    // tallest summit lifted: tiles whose peaks poke into a tilted view are still loaded. One array per step (deck compares this
    // prop by identity, and a new array re-rendered every tile); top-down nothing is lifted
    zRange: tilted ? zRangeFor(Math.min(reliefExaggeration(zoom), maxLift)) : null,
    updateTriggers: { renderSubLayers: [maskId, palette.label, snow, maxLift] },
    renderSubLayers: (props) => {
      const b = props.tile.bbox;
      if (!("west" in b) || !props.data?.elev) return null;
      const tileM = (b.east - b.west) * 111320 * Math.cos(((b.north + b.south) / 2) * Math.PI / 180);
      return new StylizedTerrainTile({ ...props, data: [0], elevation: props.data.elev, water: props.data.water, waterSize: props.data.size, depth: props.data.depth, depthSize: props.data.depthSize, depthXform: props.data.depthXform, mesh: reliefMesh(), _instanced: false,
        getPosition: () => [b.west, b.south, 0], getColor: [255, 255, 255, 255], material: PASS_THROUGH,
        tileBounds: [b.west, b.south, b.east, b.north], tileM, maxLift, palette, snow,
        extensions: [mask], maskId, maskByInstance: false, pickable: false,
        // lifted land hides what lies behind it; everything else in the overlay stacks by draw order
        parameters: { depthCompare: "less-equal" } } as never);
    },
  });
}
