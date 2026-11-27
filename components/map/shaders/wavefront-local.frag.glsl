#version 300 es
#define SHADER_NAME rolling-wavefronts-local-fragment-shader
precision highp float;

// LOCAL DIRECTIONAL MODE. No travel-time field: every NOAA cell is its own plane wave
//   φ_c(x) = k_c · d_c · (x − x_c) − ω_c · t
// with k_c from the dispersion relation at the cell's depth, d_c the propagation vector (NOAA "from" bearing reversed)
// and x_c the cell centre, so the phase reference never drifts more than half a cell from the pixel. The four nearest
// cells are blended as phasors Σ w_c·e^{iφ_c}: where the trains agree the crests are continuous; where they disagree
// the phasor sum shrinks and the crests fade instead of forming Moiré. Anti-aliasing uses the analytic pixel phase
// k·(metres per pixel) — no atan2 wrap problems. Refraction is not modelled here: a plane wave cannot bend.
uniform sampler2D bitmapTexture;        // R,G = FROM bearing × 100 (16-bit), B = Hs / hMax
uniform sampler2D periodTexture;        // R,G = Tp × 100 (16-bit), B = depth / 20 m; Tp = 0 → dry / missing
uniform sampler2D geomTexture;          // shoreline distance / depth for the shore taper and the foam line
uniform sampler2D coastalTexture;
uniform sampler2D coastalPeriodTexture;
uniform sampler2D coastalGeomTexture;
in vec2 vTexCoord;
in vec2 vTexPos;
in float vAnimationSeconds;
out vec4 fragColor;

const float TILE_SIZE = 512.0;
const float PI = 3.1415926536;
const float G = 9.81;
const float KX = 111320.0;
const float KY = 110540.0;
const float WORLD_SCALE = TILE_SIZE / PI / 2.0;
vec2 mercator_to_lnglat(vec2 xy) { xy /= WORLD_SCALE; return degrees(vec2(xy.x - PI, atan(exp(xy.y - PI)) * 2.0 - PI * 0.5)); }
vec2 getUV(vec2 pos) { return vec2((pos.x - bitmap.bounds[0]) / (bitmap.bounds[2] - bitmap.bounds[0]), (pos.y - bitmap.bounds[3]) / (bitmap.bounds[1] - bitmap.bounds[3])); }

vec2 geomTexel(sampler2D source, ivec2 p, float depth16) {
  vec4 c = texelFetch(source, p, 0);
  float depth = mix(c.b * 510.0, (c.b * 65280.0 + c.a * 255.0) * .1, depth16);
  return vec2(c.r * 65280.0 + c.g * 255.0 - 8192.0, depth);
}
vec2 bathymetry(sampler2D source, vec2 uv, float depth16) {
  ivec2 size = textureSize(source, 0), mx = size - 1;
  vec2 p = uv * vec2(size) - .5, f = fract(p);
  ivec2 p0 = ivec2(floor(p));
  vec2 a = mix(geomTexel(source, clamp(p0, ivec2(0), mx), depth16), geomTexel(source, clamp(p0+ivec2(1,0), ivec2(0), mx), depth16), f.x);
  vec2 b = mix(geomTexel(source, clamp(p0+ivec2(0,1), ivec2(0), mx), depth16), geomTexel(source, clamp(p0+ivec2(1,1), ivec2(0), mx), depth16), f.x);
  return mix(a, b, f.y);
}

float wavenumber(float omega, float h) {
  h = max(h, 1.0);
  float k = omega * omega / G;
  for (int i = 0; i < 5; i++) { float th = tanh(k * h); float f = G * k * th - omega * omega; float df = G * th + G * k * h * (1.0 - th * th); k -= f / df; }
  return k;
}

// Phasor blend of the four cells around uv. S accumulates Σ w e^{iφ}, W the weights, H Hs·w, K k·w.
void accumulate(sampler2D fieldTex, sampler2D periodTex, vec4 bounds, vec2 uv, vec2 ll, float t, inout vec2 S, inout float W, inout float H, inout float K) {
  ivec2 size = textureSize(fieldTex, 0);
  vec2 p = uv * vec2(size) - .5; ivec2 p0 = ivec2(floor(p)); vec2 f = fract(p);
  vec2 cell = vec2((bounds.z - bounds.x) / float(size.x), (bounds.w - bounds.y) / float(size.y));
  float cosLat = cos(radians(ll.y));
  for (int j = 0; j <= 1; j++) for (int i = 0; i <= 1; i++) {
    ivec2 q = p0 + ivec2(i, j);
    if (q.x < 0 || q.y < 0 || q.x >= size.x || q.y >= size.y) continue;
    vec4 pc = texelFetch(periodTex, q, 0);
    float tp = (pc.r * 65280.0 + pc.g * 255.0) / 100.0;
    if (tp <= 0.0) continue;
    vec4 fc = texelFetch(fieldTex, q, 0);
    float from = radians((fc.r * 65280.0 + fc.g * 255.0) / 100.0);
    float w = (i == 0 ? 1.0 - f.x : f.x) * (j == 0 ? 1.0 - f.y : f.y);
    float omega = 2.0 * PI / tp;
    float k = wavenumber(omega, pc.b * 255.0 * 20.0);
    vec2 d = vec2(-sin(from), -cos(from));                                                   // propagation (east, north)
    vec2 c = vec2(bounds.x + (float(q.x) + .5) * cell.x, bounds.w - (float(q.y) + .5) * cell.y);   // cell centre, rows north first
    vec2 dm = vec2((ll.x - c.x) * KX * cosLat, (ll.y - c.y) * KY);
    float phi = (k * dot(d, dm) - omega * t) / rolling.crestEvery;
    S += w * vec2(cos(phi), sin(phi)); W += w; H += w * fc.b * rolling.hMax; K += w * k;
  }
}

// Cel-shaded crest: hard band edge, one-pixel anti-alias from the analytic pixel phase.
vec2 crestAt(float phase, float halfWidthPx, float pixelPhase) {
  float w = max(rolling.crestWidth, min(.65, pixelPhase * halfWidthPx));
  float s = abs(2.0 * sin(.5 * phase));
  float aa = pixelPhase * .9;
  float band = 1.0 - smoothstep(w - aa, w + aa, s);
  float rim = 1.0 - smoothstep(w * 1.9 - aa, w * 1.9 + aa, s);
  float resolved = 1.0 - smoothstep(1.5, PI, pixelPhase);
  return vec2(band, rim) * resolved;
}

void main(void) {
  vec2 uv = vTexCoord;
  if (bitmap.coordinateConversion < -0.5) { uv = getUV(mercator_to_lnglat(vTexPos)); }
  vec2 ll = vec2(mix(bitmap.bounds[0], bitmap.bounds[2], uv.x), mix(bitmap.bounds[3], bitmap.bounds[1], uv.y));
  float t = vAnimationSeconds;

  vec2 S = vec2(0.0); float W = 0.0, H = 0.0, K = 0.0;
  accumulate(bitmapTexture, periodTexture, vec4(bitmap.bounds[0], bitmap.bounds[1], bitmap.bounds[2], bitmap.bounds[3]), uv, ll, t, S, W, H, K);
  vec2 Sn = S / max(W, 1e-6); float hs = H / max(W, 1e-6), k = K / max(W, 1e-6), water = W;

  float sdf = 200.0, depth = 0.0, depthKnown = 0.0;
  if (rolling.hasGeom > 0.5) { vec2 g = bathymetry(geomTexture, uv, 0.0); sdf = g.x; depth = g.y; depthKnown = 1.0; }

  if (rolling.hasCoast > 0.5) {
    vec2 cuv = vec2((ll.x - rolling.coastalBounds.x) / (rolling.coastalBounds.z - rolling.coastalBounds.x), (rolling.coastalBounds.w - ll.y) / (rolling.coastalBounds.w - rolling.coastalBounds.y));
    if (all(greaterThanEqual(cuv, vec2(0.0))) && all(lessThanEqual(cuv, vec2(1.0)))) {
      vec2 S2 = vec2(0.0); float W2 = 0.0, H2 = 0.0, K2 = 0.0;
      accumulate(coastalTexture, coastalPeriodTexture, rolling.coastalBounds, cuv, ll, t, S2, W2, H2, K2);
      float edge = min(min(ll.x - rolling.coastalBounds.x, rolling.coastalBounds.z - ll.x), min(ll.y - rolling.coastalBounds.y, rolling.coastalBounds.w - ll.y));
      float collar = min(.08, .15 * min(rolling.coastalBounds.z - rolling.coastalBounds.x, rolling.coastalBounds.w - rolling.coastalBounds.y));
      float blend = smoothstep(0.0, collar, edge) * step(.02, W2);
      Sn = mix(Sn, S2 / max(W2, 1e-6), blend); hs = mix(hs, H2 / max(W2, 1e-6), blend); k = mix(k, K2 / max(W2, 1e-6), blend); water = mix(water, W2, blend);
      vec2 cg = bathymetry(coastalGeomTexture, cuv, rolling.coastalDepth16);
      sdf = mix(sdf, cg.x, blend); depth = depthKnown > .5 ? mix(depth, cg.y, blend) : cg.y; depthKnown = max(depthKnown, blend);
    }
  }
  if (water < .02) discard;

  float coherence = length(Sn);
  float phase = atan(Sn.y, Sn.x);
  vec2 dll = fwidth(ll);
  float metresPerPixel = length(vec2(dll.x * KX * cos(radians(ll.y)), dll.y * KY));
  float pixelPhase = max(k * metresPerPixel / rolling.crestEvery, 1e-4);

  float halfWidthPx = 0.45 + 0.36 * sqrt(clamp(hs * 3.28084, 0.0, 32.8));
  vec2 base = crestAt(phase, halfWidthPx, pixelPhase);
  vec2 detail = crestAt(phase * 2.0, halfWidthPx, pixelPhase * 2.0);
  vec2 profile = mix(base, detail, smoothstep(0.0, 1.0, rolling.detailBlend));
  float crest = profile.x;

  float ft = hs * 3.28084;
  vec3 color = vec3(.24, .80, .84);
  color = mix(color, vec3(.47, .91, .94), step(3.0, ft));
  color = mix(color, vec3(.66, .93, .97), step(6.0, ft));
  color = mix(color, vec3(.88, .98, 1.0), step(10.0, ft));
  float dBreak = depth - 1.3 * max(hs, 0.05);
  float pxBreak = max(fwidth(dBreak), 1e-4);
  float breaking = depthKnown * step(.05, depth) * step(dBreak, 0.0);
  float foamLine = depthKnown * step(.05, depth) * (1.0 - smoothstep(3.0 * pxBreak, 4.0 * pxBreak, abs(dBreak)));
  float foamGlow = depthKnown * step(.05, depth) * (1.0 - smoothstep(4.0 * pxBreak, 9.0 * pxBreak, abs(dBreak)));
  color = mix(color, vec3(.85, 1.0, 1.0), breaking);
  float halo = (1.0 - breaking) * profile.y * .10;
  crest = mix(crest, crest * .75, breaking);
  float glowA = foamGlow * (1.0 - foamLine) * .55;
  vec3 glowColor = vec3(.45, 1.0, 1.0);
  // amplitude: Hs, and coherence of the blended trains (crests fade where neighbouring cells disagree)
  float amp = smoothstep(0.02, 0.18, hs) * smoothstep(0.30, 0.75, coherence);
  float shoreFade = smoothstep(-60.0, 40.0, sdf) * smoothstep(.02, .35, water);
  float edgeUv = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
  float edgeFade = smoothstep(0.0, 0.02, edgeUv);
  float crestA = clamp(crest + halo, 0.0, 1.0) * amp;
  float glowPart = glowA * (1.0 - crestA);
  float baseA = clamp(crestA + glowPart + foamLine * amp, 0.0, 1.0);
  color = mix(color, glowColor, .8 * glowPart / max(baseA, 1e-4));
  color = mix(color, vec3(1.0), foamLine * amp);
  float alpha = baseA * shoreFade * edgeFade * layer.opacity;
  fragColor = vec4(color * alpha, alpha);
  geometry.uv = uv;
  DECKGL_FILTER_COLOR(fragColor, geometry);
}
