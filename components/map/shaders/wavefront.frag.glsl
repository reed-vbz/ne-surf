#version 300 es
#define SHADER_NAME rolling-wavefronts-fragment-shader
precision highp float;

uniform sampler2D bitmapTexture;
uniform sampler2D geomTexture;
uniform sampler2D coastalTexture;
uniform sampler2D coastalGeomTexture;
uniform sampler2D periodTexture;         // trains mode: B = dominant (max over trains) Hs / hMax on the same grid; 1×1 when unused
in vec2 vTexCoord;
in vec2 vTexPos;
in float vAnimationSeconds;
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
vec2 geomTexel(sampler2D source, ivec2 p, float depth16) {
  vec4 c = texelFetch(source, p, 0);
  float depth = mix(c.b * 510.0, (c.b * 65280.0 + c.a * 255.0) * .1, depth16);
  return vec2(c.r * 65280.0 + c.g * 255.0 - 8192.0, depth);
}
// Decode bytes before interpolation; interpolating the encoded RG/BA pairs corrupts carry bits.
vec2 bathymetry(sampler2D source, vec2 uv, float depth16) {
  ivec2 size = textureSize(source, 0), mx = size - 1;
  vec2 p = uv * vec2(size) - .5, f = fract(p);
  ivec2 p0 = ivec2(floor(p));
  vec2 a = mix(geomTexel(source, clamp(p0, ivec2(0), mx), depth16), geomTexel(source, clamp(p0+ivec2(1,0), ivec2(0), mx), depth16), f.x);
  vec2 b = mix(geomTexel(source, clamp(p0+ivec2(0,1), ivec2(0), mx), depth16), geomTexel(source, clamp(p0+ivec2(1,1), ivec2(0), mx), depth16), f.x);
  return mix(a, b, f.y);
}

// A crest is a level set of arrival time, solved upstream with |grad(t)| = 1/c(h,T).
// The sinusoid makes it propagate. Local UV rotations or k(h)*x would not solve refraction.
// Cel shading: |2 sin(phase/2)| measured against a hard band edge, anti-aliased over one pixel only,
// so each crest is a crisp solid stripe (x) with an equally hard outer rim (y) — no gaussian falloff.
vec2 crestAt(float phase, float halfWidthPx) {
  float pixelPhase = max(fwidth(phase), 1e-4);
  float w = max(rolling.crestWidth, min(.65, pixelPhase * halfWidthPx));
  float s = abs(2.0 * sin(.5 * phase));
  float aa = pixelPhase * .9;                                   // one-pixel anti-alias, nothing softer
  float band = 1.0 - smoothstep(w - aa, w + aa, s);
  float rim = 1.0 - smoothstep(w * 1.9 - aa, w * 1.9 + aa, s);
  float resolved = 1.0 - smoothstep(1.5, PI, pixelPhase);
  return vec2(band, rim) * resolved;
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
  float t = tAcc / max(wAcc,1e-6), hs = hAcc / max(wAcc,1e-6);
  float hsWide = hs, coastalBlend = 0.0;   // offshore height and coastal blend weight, kept for the train-dominance weighting

  // Four decoded geometry samples suffice: it only controls the shore fade and
  // breaking highlight. Keep 16-sample C² interpolation for the crest phase.
  float sdf = 200.0, depth = 0.0, depthKnown = 0.0;
  if (rolling.hasGeom > 0.5) {
    vec2 g = bathymetry(geomTexture, uv, 0.0);
    sdf = g.x; depth = g.y; depthKnown = 1.0;
  }

  // Blend travel time BEFORE drawing one crest function: no doubled line sets.
  // Full coastal physics in the interior; the geographic collar is a display transition.
  vec2 llCoast = vec2(mix(bitmap.bounds[0],bitmap.bounds[2],uv.x),mix(bitmap.bounds[3],bitmap.bounds[1],uv.y));
  if (rolling.hasCoast > 0.5) {
    vec2 cuv=vec2((llCoast.x-rolling.coastalBounds.x)/(rolling.coastalBounds.z-rolling.coastalBounds.x),
      (rolling.coastalBounds.w-llCoast.y)/(rolling.coastalBounds.w-rolling.coastalBounds.y));
    if(all(greaterThanEqual(cuv,vec2(0.0))) && all(lessThanEqual(cuv,vec2(1.0)))) {
      ivec2 cs=textureSize(coastalTexture,0),cm=cs-1;
      vec2 cp=cuv*vec2(cs)-.5;ivec2 c0=ivec2(floor(cp));
      vec4 cx=bspline(fract(cp.x)),cy=bspline(fract(cp.y));
      vec3 accum=vec3(0.0);
      for(int j=-1;j<=2;j++)for(int i=-1;i<=2;i++) {
        vec4 c=texelFetch(coastalTexture,clamp(c0+ivec2(i,j),ivec2(0),cm),0);
        float ct=(c.r*255.0*256.0+c.g*255.0)*rolling.coastalScale;
        float weight=cx[i+1]*cy[j+1]*step(.001,ct);
        accum+=vec3(ct,c.b*rolling.coastalHeight,1.0)*weight;
      }
      float edge=min(min(llCoast.x-rolling.coastalBounds.x,rolling.coastalBounds.z-llCoast.x),
        min(llCoast.y-rolling.coastalBounds.y,rolling.coastalBounds.w-llCoast.y));
      float collar=min(.08,.15*min(rolling.coastalBounds.z-rolling.coastalBounds.x,rolling.coastalBounds.w-rolling.coastalBounds.y));
      // the coastal texture only replaces the wide field where it has water of its own; elsewhere the wide field stays
      float blend=smoothstep(0.0,collar,edge)*smoothstep(.02,.5,accum.z);
      coastalBlend=blend;
      if(accum.z>.02) {
        t=mix(t,accum.x/accum.z+rolling.coastalOffset,blend);
        hs=mix(hs,accum.y/accum.z,blend);
      }
      water=mix(water,accum.z,blend);
      vec2 cg=bathymetry(coastalGeomTexture,cuv,rolling.coastalDepth16);
      sdf=mix(sdf,cg.x,blend);
      depth=depthKnown>.5?mix(depth,cg.y,blend):cg.y;
      depthKnown=max(depthKnown,blend*step(.02,accum.z));
    }
  }
  if(water<.02) discard;

  // Travel-time contours preserve refraction and relative wavelength. At this
  // map scale we show representative crests, not every individual wave.
  float phase = rolling.omega * (t - vAnimationSeconds) / rolling.crestEvery;
  // Height drives apparent thickness in pixels, on one fixed scale at all zooms.
  // No 1.5 m saturation: storm swell remains distinguishable from small swell.
  float halfWidthPx = 0.35 + 0.26 * sqrt(clamp(hs * 3.28084, 0.0, 32.8));   // thin lines: 0.35–1.8 px half-width
  vec2 base = crestAt(phase, halfWidthPx);
  vec2 detail = crestAt(phase * 2.0, halfWidthPx);
  // Coarse crests are a subset of fine crests, so zoom only reveals intervening lines.
  vec2 profile = mix(base, detail, smoothstep(0.0,1.0,rolling.detailBlend));
  float crest = profile.x;
  // Toon palette: four flat colour steps at the legend anchors 3, 6, 10, 16 ft — no gradients between them.
  float ft = hs * 3.28084;
  vec3 color = vec3(.24,.80,.84);                                // < 3 ft  teal
  color = mix(color, vec3(.47,.91,.94), step(3.0, ft));           // 3–6 ft  cyan
  color = mix(color, vec3(.66,.93,.97), step(6.0, ft));           // 6–10 ft pale cyan
  color = mix(color, vec3(.88,.98,1.0), step(10.0, ft));          // ≥ 10 ft near white
  color = mix(color, rolling.tint.rgb, rolling.tint.a);           // per-train tint (period class), 0 when unused
  // No whitewater fill and no foam outline: they smeared white along every shoreline. Breaking is left to the crest
  // colour scale; the surf zone is where the crests bunch up.
  float halo = profile.y * .10;
  float foamLine = 0.0, glowA = 0.0;
  vec3 glowColor = color;
  float amp = smoothstep(0.02,0.18,hs);
  // Trains: a train is drawn in proportion to its share of the strongest train at this pixel, so secondary systems
  // read as secondary instead of doubling the crest density everywhere.
  if (textureSize(periodTexture, 0).x > 1) {
    // Both heights come from the same offshore grid (the dominance texture is the per-cell max of the trains' shelf Hs), so the
    // ratio is exact for the dominant train. Inside the coastal domain all trains draw: crossing systems are the real picture there.
    float hsDom = texture(periodTexture, uv).b * rolling.hMax;
    // hideStrength doubles as the dominance sharpness: 1 at the overview (only the strongest train shows), 0 close in
    float lo = mix(0.30, 0.93, rolling.hideStrength), hi = mix(0.75, 0.985, rolling.hideStrength);
    amp *= mix(smoothstep(lo, hi, hsWide / max(hsDom, 0.05)), 1.0, coastalBlend);
  }
  // Crests run to the shoreline: the land mask clips them exactly; the taper only softens the last texel.
  float shoreFade = smoothstep(-60.0,40.0,sdf)*smoothstep(.02,.35,water);
  // Crests are the coastal picture: fade them out beyond ~12–30 km from the shoreline (hideStrength = 1 enables the
  // distance fade; hideBounds.xy carries the frame's incoming propagation vector for the lee fade below).
  if (rolling.hideStrength > 0.5) shoreFade *= 1.0 - smoothstep(15000.0, 45000.0, sdf);
  // Island lees: the eikonal wraps fronts round every rock and draws bullseyes behind it. Refraction along a coast turns
  // crests by up to ~90°, so only near-reversals are faded: where the local propagation direction (∇t in screen space;
  // bearing is locked at 0 so screen axes are east/north) has turned more than ~100° from the incoming direction.
  if (rolling.hideStrength > 0.5) {
    vec2 g = vec2(dFdx(t), dFdy(t)); float gm = length(g);
    if (gm > 1e-6) { float align = dot(g / gm, rolling.hideBounds.xy); shoreFade *= smoothstep(-0.6, -0.15, align); }
  }
  float edge = min(min(uv.x,1.0-uv.x),min(uv.y,1.0-uv.y));
  // Give adjacent parent/child nests a geographic collar so phase-aligned
  // contours remain continuous at the raster edge instead of being clipped.
  float edgeFade = smoothstep(0.0,0.04,edge);
  float crestA = clamp(crest + halo, 0.0, 1.0) * amp;
  float glowPart = glowA * (1.0 - crestA);
  float baseA = clamp(crestA + glowPart + foamLine * amp, 0.0, 1.0);
  color = mix(color, glowColor, .8 * glowPart / max(baseA, 1e-4));   // glow weight within this pixel's coverage
  color = mix(color, vec3(1.0), foamLine * amp);                      // the foam outline is solid white
  float alpha = baseA * shoreFade * edgeFade * layer.opacity;
  vec2 ll = vec2(mix(bitmap.bounds[0],bitmap.bounds[2],uv.x),mix(bitmap.bounds[3],bitmap.bounds[1],uv.y));
  float innerEdge = min(min(ll.x-rolling.hideBounds.x,rolling.hideBounds.z-ll.x),min(ll.y-rolling.hideBounds.y,rolling.hideBounds.w-ll.y));
  alpha *= 1.0-rolling.hideStrength*smoothstep(0.0,0.15,innerEdge);
  fragColor = vec4(color*alpha,alpha);
  geometry.uv = uv;
  DECKGL_FILTER_COLOR(fragColor, geometry);
}
