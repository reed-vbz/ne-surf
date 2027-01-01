/**
 * The Depth look: one seafloor, everywhere, the same at every zoom (Reed, 2026-10-13: "a solution a professional would use to
 * view the depth and topography of the ocean floor, that works at all zooms and consistently looks the same").
 *
 * Data: public/tiles/seafloor (workers/nesurf/seafloor_tiles.py): Terrain-RGB 512-px tiles over the whole map, NOAA ETOPO 2022
 * at zooms 4-8 and NOAA CRM 3" at zoom 9 along the coast; deck overzooms 9. Drawn by this one fragment shader, the way GEBCO
 * and the chart viewers draw bathymetry:
 *   · a continuous log-depth tint in the app's cyan family (#00E5FF at the shore … #0B192C at 5,000 m), so the shelf (0-200 m)
 *     and the slope (200-4,000 m) both read;
 *   · hillshade from the PHYSICAL slope (elevation gradient in m/m from the tile's metres per texel, a fixed vertical
 *     exaggeration, light from the north-west at 45°), so the relief strength does not depend on zoom or tile level — only
 *     the loaded resolution does, as on any relief map;
 *   · isobaths computed from the same elevation: the chart levels 2/5/10/20/40/80/150/200/500/1,000 m close in (the levels the
 *     CRM labels sit on) and 50/100/200/500/1,000/2,000/3,000/4,000 m far out, cross-faded between zoom 8.5 and 9.5; majors
 *     (10, 100, 1,000) a little brighter;
 *   · no feather and no second renderer: the ocean mask clips the shore, the tiles cover the extent.
 * The elevation is decoded per texel and interpolated in metres with Catmull-Rom (filtering packed bytes draws zebra stripes).
 */
import { BitmapLayer, type BitmapLayerProps } from "@deck.gl/layers";
import { TileLayer } from "@deck.gl/geo-layers";
import { MaskExtension } from "@deck.gl/extensions";
import { film } from "@/components/field/optics.mjs";
import { CACHE_BASE } from "@/lib/cache";

/** The tiles: served by the site locally; in production from the data host (tiles/seafloor beside the published data, uploaded
 *  once: the 88 MB set is not in git, so a deploy from git has none of them) */
import { depthLift, seafloorMesh } from "./seafloorMesh";
import { FLOOR_TILE_ZOOM } from "./terrainSample";

export const SEAFLOOR_TILES = `${CACHE_BASE.startsWith("/") ? "" : CACHE_BASE}/tiles/seafloor/{z}/{x}/{y}.png`;
/** the tile pyramid's box (seafloor_tiles.py W, S, E, N) */
export const SEAFLOOR_EXTENT: [number, number, number, number] = [-78, 35, -55, 50];
const TILE_PX = 512, MIN_Z = 4, MAX_Z = FLOOR_TILE_ZOOM;
/** vertical exaggeration of the shading: seabed slopes are 1:100 and flatter, so the relief needs lifting to read at all */
const RELIEF = 28;
/** light: azimuth (from north, clockwise) and altitude, the cartographic convention */
const LIGHT_AZ = 320, LIGHT_ALT = 45;

/** base = the floor itself (tint × shade + isobaths); relief = only the shade and the isobaths, transparent elsewhere, for
 *  drawing OVER the swell colour so the forecast keeps its hue and the floor keeps its topography (the GIS hillshade overlay) */
export type SeafloorMode = "base" | "relief";
interface SeafloorProps { mpt: number; mode: SeafloorMode; relief3d: boolean }
const block = `layout(std140) uniform seafloorUniforms {
  float mpt;
  float zoom;
  float relief;
  float lightAz;
  float lightAlt;
  float overlay;
  float depthScale;
} seafloor;
`;
const seafloorUniforms = { name: "seafloor", vs: block, fs: block, uniformTypes: { mpt: "f32", zoom: "f32", relief: "f32", lightAz: "f32", lightAlt: "f32", overlay: "f32", depthScale: "f32" } } as const;

const FS = /* glsl */ `#version 300 es
#define SHADER_NAME seafloor-fragment-shader
precision highp float;
${film}
uniform sampler2D bitmapTexture;
in vec2 vTexCoord;
in vec2 vTexPos;
out vec4 fragColor;
const float PI = 3.1415926536;

// seafloor_tiles.py encode_tile: depth m = (R·256 + G) · step, step = B / 100 (the same in every texel of a tile); land 0.
// Taps past the tile edge are clamped (the slope flattens by one texel at a seam rather than extrapolating; the eye does not
// catch a clamped seam, it does catch a reflected one).
float demTexel(ivec2 p, ivec2 mx) {
  vec3 c = texelFetch(bitmapTexture, clamp(p, ivec2(0), mx), 0).rgb * 255.0;
  return -(c.r * 256.0 + c.g) * (c.b / 100.0);   // as an elevation (negative down), like the DEM the rest of the shader reads
}
vec4 cr(float t) { float t2 = t * t, t3 = t2 * t; return vec4(-0.5 * t3 + t2 - 0.5 * t, 1.5 * t3 - 2.5 * t2 + 1.0, -1.5 * t3 + 2.0 * t2 + 0.5 * t, 0.5 * t3 - 0.5 * t2); }
vec4 crd(float t) { float t2 = t * t; return vec4(-1.5 * t2 + 2.0 * t - 0.5, 4.5 * t2 - 5.0 * t, -4.5 * t2 + 4.0 * t + 0.5, 1.5 * t2 - t); }
/** (elevation m, d e / d texel east, d e / d texel south) from one Catmull-Rom surface */
vec3 heightGrad(vec2 uv) {
  ivec2 sz = textureSize(bitmapTexture, 0), mx = sz - 1;
  vec2 p = uv * vec2(sz) - 0.5, f = fract(p);
  ivec2 i0 = ivec2(floor(p));
  vec4 wx = cr(f.x), wy = cr(f.y), dx = crd(f.x), dy = crd(f.y);
  vec3 r = vec3(0.0);
  for (int y = 0; y < 4; y++) {
    float row = 0.0, rowD = 0.0;
    for (int x = 0; x < 4; x++) { float s = demTexel(i0 + ivec2(x - 1, y - 1), mx); row += wx[x] * s; rowD += dx[x] * s; }
    r += vec3(wy[y] * row, wy[y] * rowD, dy[y] * row);
  }
  return r;
}
vec3 tint(float depth) {
  // log-depth position, 0 at the shore, 1 at 5,000 m; stops at 0 / 5 / 20 / 60 / 200 / 1,000 / 5,000 m
  float t = clamp(log2(depth + 1.0) / log2(5001.0), 0.0, 1.0);
  float ts[7] = float[7](0.0, 0.2103, 0.3572, 0.4826, 0.6228, 0.8113, 1.0);
  vec3 cs[7] = vec3[7](vec3(0.510, 0.858, 0.831), vec3(0.239, 0.677, 0.724), vec3(0.138, 0.502, 0.650), vec3(0.110, 0.355, 0.514),
                       vec3(0.078, 0.231, 0.381), vec3(0.059, 0.151, 0.257), vec3(0.036, 0.073, 0.136));
  vec3 c = cs[0];
  for (int k = 1; k < 7; k++) c = mix(c, cs[k], smoothstep(ts[k - 1], ts[k], t));
  return c;
}
/** antialiased isoline weight at one level: 1 on the line, 0 a pixel away */
float iso(float depth, float level, float fw) { return 1.0 - smoothstep(0.45, 1.05, abs(depth - level) / fw); }

void main(void) {
  vec2 uv = vTexCoord;
  vec3 eg = heightGrad(uv);
  float depth = -eg.x;
  if (depth <= 0.05) discard;   // land / no data: the ocean mask clips the shoreline exactly

  // hillshade from the physical slope: gradient in m per m (east, north), lifted by the relief factor; past the data's own
  // zoom (9) the CRM's 90 m texture is magnified into blobs, so the lift eases off a little there
  float lift = seafloor.relief * mix(1.0, 0.55, smoothstep(10.0, 12.5, seafloor.zoom));
  vec2 g = vec2(eg.y, -eg.z) / max(seafloor.mpt, 1.0) * lift;
  vec3 n = normalize(vec3(-g.x, -g.y, 1.0));
  float az = radians(seafloor.lightAz), alt = radians(seafloor.lightAlt);
  vec3 L = vec3(sin(az) * cos(alt), cos(az) * cos(alt), sin(alt));
  float lambert = max(dot(n, L), 0.0) / sin(alt);           // 1 on flat ground
  float shade = clamp(mix(1.0, lambert, 0.72), 0.60, 1.34);
  // Grade only lit seabed. The relief overlay remains a neutral multiplier.
  vec3 rgb = printLight(tint(depth) * shade, 0.18);

  // isobaths: the chart levels close in, the ocean levels far out, cross-faded over zoom 8.5-9.5
  float fw = max(fwidth(depth), 1e-3);
  float near = smoothstep(8.5, 9.5, seafloor.zoom), far = 1.0 - near;
  float fine[10] = float[10](2.0, 5.0, 10.0, 20.0, 40.0, 80.0, 150.0, 200.0, 500.0, 1000.0);
  float coarse[8] = float[8](50.0, 100.0, 200.0, 500.0, 1000.0, 2000.0, 3000.0, 4000.0);
  float line = 0.0, majorLine = 0.0;
  for (int k = 0; k < 10; k++) { float w = iso(depth, fine[k], fw) * near; line = max(line, w); if (k == 2 || k == 7 || k == 9) majorLine = max(majorLine, w); }
  for (int k = 0; k < 8; k++) { float w = iso(depth, coarse[k], fw) * far; line = max(line, w); if (k == 1 || k == 4) majorLine = max(majorLine, w); }
  vec3 ink = vec3(0.749, 0.957, 1.0);
  float inkA = line * 0.23 + majorLine * 0.19;
  rgb = mix(rgb, ink, inkA);

  if (seafloor.overlay > 0.5) {
    // relief overlay: lighten where the slope faces the light, darken where it falls away, plus the isobaths; flat = clear
    float d = shade - 1.0;
    vec3 c = d >= 0.0 ? vec3(1.0) : vec3(0.0);
    float a = clamp(abs(d) * 1.1, 0.0, 0.6);
    c = mix(c, ink, inkA / max(a + inkA, 1e-4));
    fragColor = vec4(c, min(1.0, a + inkA) * layer.opacity);
  } else {
    fragColor = vec4(rgb, layer.opacity);
  }
  geometry.uv = uv;
  DECKGL_FILTER_COLOR(fragColor, geometry);
}
`;

class SeafloorTile extends BitmapLayer<SeafloorProps> {
  static layerName = "SeafloorTile";
  static defaultProps = { ...BitmapLayer.defaultProps, mpt: 100, mode: "base", relief3d: false };
  protected _createMesh() {
    if (!this.props.relief3d) return super._createMesh();
    return seafloorMesh(this.props.bounds as [number,number,number,number], coarsePointer() ? 56 : 88);
  }
  getShaders() {
    const s = super.getShaders();
    // The RGB encoding matches the contour shader. Displace in metres
    // before Mercator projection. Screen-space colour and flow stay at z=0.
    const vs = s.vs.replace("void main(void) {", `
      uniform highp sampler2D bitmapTexture;
      void main(void) {
        vec3 seabed = positions;
        if (seafloor.depthScale > 0.0) {
          vec3 code = textureLod(bitmapTexture, texCoords, 0.0).rgb * 255.;
          seabed.z = -(code.r * 256.0 + code.g) * code.b * .01 * seafloor.depthScale;
        }`)
      .replace("project_position_to_clipspace(positions,", "project_position_to_clipspace(seabed,");
    return { ...s, vs, fs: FS, modules: [...s.modules, seafloorUniforms] };
  }
  draw(opts: Parameters<BitmapLayer["draw"]>[0]) {
    // the zoom (isobath set, relief ease-off) comes from the camera at draw time: as a tile prop it re-rendered every cached tile
    const { mpt, mode } = this.props as unknown as SeafloorProps, zoom = (this.context.viewport as unknown as { zoom: number }).zoom;
    (this.state as { model?: { shaderInputs: { setProps: (p: Record<string, unknown>) => void } } }).model?.shaderInputs.setProps({
      seafloor: { mpt, zoom, relief: RELIEF, lightAz: LIGHT_AZ, lightAlt: LIGHT_ALT, overlay: mode === "relief" ? 1 : 0,
        depthScale: this.props.relief3d ? depthLift(zoom,(this.context.viewport as {pitch?:number}).pitch ?? 0) : 0 } });
    super.draw(opts);
  }
}

const mask = new MaskExtension();
const coarsePointer = () => typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches;
/** how the floor is clipped to the water: the whole-extent land mask, inverted (MarineMap's TERRAIN_CLIP), never the regional
 *  ocean mask, which ends at the region box */
export interface SeafloorClip { maskId: string; maskInverted?: boolean }
/** metres per texel of a tile at its centre latitude (Web Mercator, 512-px tiles) */
const metresPerTexel = (z: number, latDeg: number) => (40075016.686 * Math.cos((latDeg * Math.PI) / 180)) / (TILE_PX * 2 ** z);

/** The seafloor over the whole map, clipped to the ocean by `maskId`. `mode` "base" draws the floor; "relief" draws only its
 *  shade and isobaths, for the layer that sits over the swell colour. */
export function seafloorLayer(clip: SeafloorClip, mode: SeafloorMode = "base", relief3d = false) {
  const { maskId, maskInverted = false } = clip;
  return new TileLayer<ImageBitmap>({
    id: relief3d ? "seafloor-model" : mode === "relief" ? "seafloor-relief" : "seafloor", data: SEAFLOOR_TILES, tileSize: TILE_PX, minZoom: MIN_Z, maxZoom: MAX_Z, extent: SEAFLOOR_EXTENT,
    // a phone keeps fewer tiles on the GPU (each is a 512² texture with its mips): Safari drops the whole WebGL context when a
    // page holds too much
    maxRequests: coarsePointer() ? 6 : 10, maxCacheSize: coarsePointer() ? 42 : 96, refinementStrategy: "no-overlap", debounceTime: 120, pickable: false,
    updateTriggers: { renderSubLayers: [maskId, maskInverted, mode, relief3d] },
    renderSubLayers: (props) => {
      const b = props.tile.bbox;
      if (!("west" in b) || !props.data) return null;
      return new SeafloorTile({ ...(props as unknown as BitmapLayerProps), data: undefined, image: props.data, bounds: [b.west, b.south, b.east, b.north],
        mpt: metresPerTexel(props.tile.index.z, (b.north + b.south) / 2), mode, relief3d,
        textureParameters: { minFilter: "nearest", magFilter: "nearest" }, extensions: [mask], maskId, maskInverted, maskByInstance: false, pickable: false } as never);
    },
  });
}
