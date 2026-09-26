/**
 * Rolling Wavefronts — Layer 1 custom deck.gl layer (subclass of BitmapLayer: quad, projection and MapLibre interleaving
 * come for free; the fragment shader, a second texture binding, one uniform block and the blend state are ours).
 *
 * Textures
 *   bitmapTexture  per WW3 step: R,G = swell travel time t(x) (16-bit, s × tScale) from the eikonal solution over the CRM
 *                  bathymetry (metric fast marching on a Gaussian-smoothed depth field), B = H_s (m / hMax), t = 0 = land
 *   geomTexture    static: R,G = signed distance to the shoreline (m + 8192, 16-bit), B = depth (m / 2)
 * Both are 8-bit PNGs carrying 16-bit data in two channels, so hardware LINEAR filtering would corrupt the values; the
 * shader decodes before filtering: phase/height use a water-weighted 16-texel cubic B-spline;
 * geometry uses four decoded texels. Land never drags the phase.
 *
 * Crests follow phase travel time and encode modeled local Hs with pixel width/color.
 * 16 samples reconstruct travel time; 4 decoded geometry samples control the shore fade.
 * This is a representative primary-swell visualization, not individual surf face height.
 * The ocean mask clips land. Premultiplied blending keeps the height palette readable.
 */
import { BitmapLayer, type BitmapLayerProps } from "@deck.gl/layers";
import type { Texture } from "@luma.gl/core";

export interface RollingProps { time: number; omega: number; speed: number; tScale: number; hMax: number; crestEvery: number; crestWidth: number; geometry: ImageBitmap | null; hideBounds: [number,number,number,number]; hideStrength: number }
export type RollingExtra = Partial<RollingProps> & { beforeId?: string };
export type RollingWavefrontsLayerProps = BitmapLayerProps & RollingExtra;

const rollingBlock = `\
layout(std140) uniform rollingUniforms {
  float time;
  float omega;
  float speed;
  float tScale;
  float hMax;
  float crestEvery;
  float crestWidth;
  float hasGeom;
  vec4 hideBounds;
  float hideStrength;
} rolling;
`;
const rollingUniforms = {
  name: "rolling", vs: rollingBlock, fs: rollingBlock,
  uniformTypes: { time: "f32", omega: "f32", speed: "f32", tScale: "f32", hMax: "f32", crestEvery: "f32", crestWidth: "f32", hasGeom: "f32", hideBounds:"vec4<f32>", hideStrength:"f32" },
} as const;

const FS = /* glsl */ `\
#version 300 es
#define SHADER_NAME rolling-wavefronts-fragment-shader
precision highp float;

uniform sampler2D bitmapTexture;
uniform sampler2D geomTexture;
in vec2 vTexCoord;
in vec2 vTexPos;
out vec4 fragColor;

const float TILE_SIZE = 512.0;
const float PI = 3.1415926536;
const float WORLD_SCALE = TILE_SIZE / PI / 2.0;
vec2 mercator_to_lnglat(vec2 xy) { xy /= WORLD_SCALE; return degrees(vec2(xy.x - PI, atan(exp(xy.y - PI)) * 2.0 - PI * 0.5)); }
vec2 getUV(vec2 pos) { return vec2((pos.x - bitmap.bounds[0]) / (bitmap.bounds[2] - bitmap.bounds[0]), (pos.y - bitmap.bounds[3]) / (bitmap.bounds[1] - bitmap.bounds[3])); }

// ---- texel decoders (16-bit data lives in R,G) ----
vec3 waveTexel(ivec2 p) {                       // (t seconds, H_s metres, water 0/1)
  vec4 c = texelFetch(bitmapTexture, p, 0);
  float t = (c.r * 255.0 * 256.0 + c.g * 255.0) * rolling.tScale;
  return vec3(t, c.b * rolling.hMax, t > 0.0 ? 1.0 : 0.0);
}
vec2 geomTexel(ivec2 p) {                       // (signed distance to shore m, depth m)
  vec4 c = texelFetch(geomTexture, p, 0);
  return vec2(c.r * 255.0 * 256.0 + c.g * 255.0 - 8192.0, c.b * 255.0 * 2.0);
}

// cubic B-spline weights (all positive → no ringing; C² continuous → no kinks along contours)
vec4 bspline(float x) {
  float x2 = x * x, x3 = x2 * x;
  return vec4((1.0 - 3.0 * x + 3.0 * x2 - x3) / 6.0, (4.0 - 6.0 * x2 + 3.0 * x3) / 6.0, (1.0 + 3.0 * x + 3.0 * x2 - 3.0 * x3) / 6.0, x3 / 6.0);
}

void main(void) {
  vec2 uv = vTexCoord;
  if (bitmap.coordinateConversion < -0.5) { uv = getUV(mercator_to_lnglat(vTexPos)); }   // image rows are equal-latitude
  ivec2 size = textureSize(bitmapTexture, 0);
  vec2 p = uv * vec2(size) - 0.5;
  ivec2 p0 = ivec2(floor(p)); vec2 f = fract(p); ivec2 mx = size - 1;
  vec4 wx = bspline(f.x), wy = bspline(f.y);

  // water-weighted 4×4 B-spline reconstruction of travel time and height
  float tAcc = 0.0, hAcc = 0.0, wAcc = 0.0, water = 0.0;
  for (int j = -1; j <= 2; j++) {
    for (int i = -1; i <= 2; i++) {
      float w = wx[i + 1] * wy[j + 1];
      vec3 s = waveTexel(clamp(p0 + ivec2(i, j), ivec2(0), mx));
      tAcc += w * s.z * s.x; hAcc += w * s.z * s.y; wAcc += w * s.z; water += w * s.z;
    }
  }
  if (wAcc <= 1e-4 || water < 0.02) discard;
  float t = tAcc / wAcc, hs = hAcc / wAcc;

  // Four decoded geometry samples suffice: it only controls the shore fade and
  // breaking highlight. Keep 16-sample C² interpolation for the crest phase.
  float sdf = 200.0, depth = 30.0;
  if (rolling.hasGeom > 0.5) {
    ivec2 gs = textureSize(geomTexture, 0), gm = gs - 1;
    vec2 gp = uv * vec2(gs) - 0.5, gf = fract(gp);
    ivec2 g0 = ivec2(floor(gp));
    vec2 a = mix(geomTexel(clamp(g0, ivec2(0), gm)), geomTexel(clamp(g0+ivec2(1,0), ivec2(0), gm)), gf.x);
    vec2 b = mix(geomTexel(clamp(g0+ivec2(0,1), ivec2(0), gm)), geomTexel(clamp(g0+ivec2(1,1), ivec2(0), gm)), gf.x);
    vec2 g = mix(a,b,gf.y); sdf = g.x; depth = g.y;
  }

  // Travel-time contours preserve refraction and relative wavelength. At this
  // map scale we show representative crests, not every individual wave.
  float phase = rolling.omega * (t - rolling.time * rolling.speed) / rolling.crestEvery;
  float pixelPhase = max(fwidth(phase), 1e-4);
  // Height drives apparent thickness in pixels, on one fixed scale at all zooms.
  // No 1.5 m saturation: storm swell remains distinguishable from small swell.
  float halfWidthPx = 0.55 + 0.52 * sqrt(clamp(hs * 3.28084, 0.0, 32.8));
  float w = max(rolling.crestWidth, min(0.65, pixelPhase * halfWidthPx));
  float s = 2.0 * sin(0.5 * phase);
  float crest = exp(-(s*s)/(w*w));
  float halo = exp(-(s*s)/(6.25*w*w)) * 0.15;
  // Same anchors as the visible legend: 0, 3, 6, 10, 16 ft.
  float ft = hs * 3.28084;
  vec3 color = mix(vec3(.259,.533,.663),vec3(.239,.804,.843),clamp(ft/3.0,0.0,1.0));
  color = mix(color,vec3(.471,.910,.937),clamp((ft-3.0)/3.0,0.0,1.0));
  color = mix(color,vec3(.659,.800,1.0),clamp((ft-6.0)/4.0,0.0,1.0));
  color = mix(color,vec3(.827,.682,1.0),clamp((ft-10.0)/6.0,0.0,1.0));
  float breaking = smoothstep(0.55,0.78,hs/max(depth,0.1));
  color = mix(color,vec3(.94,1.0,1.0),breaking*.7);
  float amp = smoothstep(0.02,0.18,hs) * (1.0-smoothstep(1.5,PI,pixelPhase));
  float shoreFade = smoothstep(0.0,50.0,sdf)*smoothstep(.05,.6,water);
  float edge = min(min(uv.x,1.0-uv.x),min(uv.y,1.0-uv.y));
  float edgeFade = smoothstep(0.0,0.012,edge);
  float alpha = clamp(crest+halo,0.0,1.0)*amp*shoreFade*edgeFade*layer.opacity;
  vec2 ll = vec2(mix(bitmap.bounds[0],bitmap.bounds[2],uv.x),mix(bitmap.bounds[3],bitmap.bounds[1],uv.y));
  float innerEdge = min(min(ll.x-rolling.hideBounds.x,rolling.hideBounds.z-ll.x),min(ll.y-rolling.hideBounds.y,rolling.hideBounds.w-ll.y));
  alpha *= 1.0-rolling.hideStrength*smoothstep(0.0,0.15,innerEdge);
  fragColor = vec4(color*alpha,alpha);
  geometry.uv = uv;
  DECKGL_FILTER_COLOR(fragColor, geometry);
}
`;

export default class RollingWavefrontsLayer extends BitmapLayer<RollingExtra> {
  static layerName = "RollingWavefrontsLayer";
  static defaultProps = { ...BitmapLayer.defaultProps, time: 0, omega: 0.7, speed: 1, tScale: 0.25, hMax: 10, crestEvery: 3, crestWidth: 0.025, geometry: null, hideBounds:[0,0,0,0],hideStrength:0,
    // Premultiplied alpha preserves the height palette and leaves troughs transparent.
    parameters: { blend: true, blendColorOperation: "add", blendColorSrcFactor: "one", blendColorDstFactor: "one-minus-src-alpha", blendAlphaOperation: "add", blendAlphaSrcFactor: "one", blendAlphaDstFactor: "one-minus-src-alpha", depthCompare: "always" } as const };

  getShaders() {
    const s = super.getShaders();
    return { ...s, fs: FS, modules: [...s.modules, rollingUniforms] };
  }
  updateState(params: Parameters<BitmapLayer<RollingExtra>["updateState"]>[0]) {
    super.updateState(params as never);
    const { props, oldProps } = params as unknown as { props: RollingExtra; oldProps: RollingExtra };
    if (props.geometry !== oldProps.geometry) {
      const st = this.state as { geomTexture?: Texture };
      st.geomTexture?.destroy();
      st.geomTexture = props.geometry ? this.context.device.createTexture({ data: props.geometry, width: props.geometry.width, height: props.geometry.height, format: "rgba8unorm", sampler: { minFilter: "nearest", magFilter: "nearest" } }) : undefined;
    }
  }
  finalizeState(context: Parameters<BitmapLayer["finalizeState"]>[0]) {
    (this.state as { geomTexture?: Texture }).geomTexture?.destroy();
    super.finalizeState(context);
  }
  draw(opts: Parameters<BitmapLayer["draw"]>[0]) {
    const st = this.state as { model?: { shaderInputs: { setProps: (p: Record<string, unknown>) => void }; setBindings: (b: Record<string, unknown>) => void }; geomTexture?: Texture };
    const { time, omega, speed, tScale, hMax, crestEvery, crestWidth, hideBounds, hideStrength } = this.props as RollingProps;
    st.model?.shaderInputs.setProps({ rolling: { time, omega, speed, tScale, hMax, crestEvery, crestWidth, hideBounds, hideStrength, hasGeom: st.geomTexture ? 1 : 0 } });
    if (st.geomTexture) st.model?.setBindings({ geomTexture: st.geomTexture });
    super.draw(opts);
  }
}
