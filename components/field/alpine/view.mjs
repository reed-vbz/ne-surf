import * as shader from "./shade.mjs";
import { lifts, ropeway } from "./ropeway.mjs";
import { lodges } from "./village.mjs";
import { treeVertex, treeFragment, forestLayout } from "./grove.mjs";
import { trailSegments, contourInterval, drawnPath } from "./lines.mjs";
import { clamp, mix, rad } from "./geo.mjs";
import { winterBrush } from "./material.mjs";
import { snowGrain } from "./snowgrain.mjs";
import { terrainMesh } from "./mesh.mjs";

// Balance leaf-on photography from different flight dates for the winter
// illustration. Aerial mode keeps the original land cover and adds relief shading.
function forestTone(image) {
  const el = document.createElement("canvas");
  el.width = el.height = 64;
  const ctx = el.getContext("2d", { alpha: false, willReadFrequently: true });
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(image, 0, 0, 64, 64);
  const pixels = ctx.getImageData(0, 0, 64, 64).data;
  const values = new Float32Array(pixels.length / 4);
  for (let i = 0; i < values.length; i++)
    values[i] = (0.26 * pixels[4 * i] + 0.62 * pixels[4 * i + 1] + 0.12 * pixels[4 * i + 2]) / 255;
  el.width = el.height = 1;
  return clamp(values.sort()[values.length / 2] - 0.385, -0.1, 0.086);
}
// Spend the full mask on the resort itself, so very small hills have the
// same line precision as a mountain with a five-kilometre trail footprint.
function lineArt(m, width, box, cuts) {
  const el = document.createElement("canvas");
  el.width = el.height = width;
  const ctx = el.getContext("2d");
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, width, width);
  ctx.lineJoin = ctx.lineCap = "round";
  ctx.globalCompositeOperation = "lighter";
  const point = width / box[2];
  function path(lines, color, size, terminal = 0) {
    ctx.strokeStyle = ctx.fillStyle = color;
    ctx.lineWidth = size;
    ctx.beginPath();
    const x = (a) => width * 0.5 + (a - box[0]) * point,
      y = (a) => width * 0.5 - (a - box[1]) * point;
    for (const a of lines) {
      ctx.moveTo(x(a[0]), y(a[1]));
      for (let j = 2; j < a.length; j += 2) ctx.lineTo(x(a[j]), y(a[j + 1]));
    }
    ctx.stroke();
    if (terminal)
      for (const a of lines) {
        ctx.beginPath();
        ctx.arc(x(a[0]), y(a[1]), terminal, 0, Math.PI * 2);
        ctx.fill();
        ctx.beginPath();
        ctx.arc(x(a.at(-2)), y(a.at(-1)), terminal, 0, Math.PI * 2);
        ctx.fill();
      }
  }
  const weight = width / 644;
  const glades = new Set(cuts?.glades);
  const wooded = [],
    open = [];
  for (const [name, , path] of m.runs) {
    const isWooded = glades.has(name.toLowerCase()) || /\b(glades?|woods|sous[- ]bois)\b/i.test(name);
    (isWooded ? wooded : open).push(drawnPath(path));
  }

  // B distinguishes a mapped polygon from a centerline. Preserve any
  // interior rings (e.g. islands of trees between adjoining pistes).
  const footprints = (cuts?.structures ?? []).map(([, coords, holes]) =>
    [0, ...holes].map((first, i) => coords.slice(first * 2, (holes[i] ?? coords.length / 2) * 2)),
  );
  function polygon(rings) {
    ctx.beginPath();
    for (const ring of rings) {
      for (let j = 0; j < ring.length; j += 2) {
        const x = width * 0.5 + ((ring[j] / 65535 - 0.5) * m.detail.span - box[0]) * point;
        const y = width * 0.5 + ((ring[j + 1] / 65535 - 0.5) * m.detail.span + box[1]) * point;
        if (j) ctx.lineTo(x, y);
        else ctx.moveTo(x, y);
      }
      ctx.closePath();
    }
    ctx.fill("evenodd");
  }
  ctx.fillStyle = "#0000ff";
  for (const rings of [...(cuts?.polygons || []), ...footprints]) polygon(rings);
  // Narrow highlights, in ground metres. The canopy supplies real cut
  // edges. Glade routes deliberately never clear a swath through the woods.
  path(open, "#000077", Math.max(weight * 1.9, point * 8));
  path(wooded, "#000018", Math.max(weight, point * 2));
  path([...open, ...wooded], "#f00", Math.max(weight * 1.58, point * 1.9));
  path(
    m.lifts.map((a) => a[1]),
    "#0f0",
    1.32 * weight,
    2.49 * weight,
  );
  if (cuts?.roads?.length || cuts?.parking?.length) {
    // Pack snow-dusted access road shoulders and roadbeds into the
    // unused alpha channel. No extra texture or frame-time geometry.
    ctx.globalCompositeOperation = "destination-out";
    ctx.fillStyle = "rgba(0,0,0,.65)";
    for (const rings of cuts.parking || []) polygon(rings);
    const roads = new Map();
    for (const [span, uv] of cuts.roads || []) {
      if (!roads.has(span)) roads.set(span, []);
      roads.get(span).push(uv.map((v, i) => (i % 2 ? -1 : 1) * (v / 65535 - 0.5) * m.detail.span));
    }
    for (const [span, lines] of roads) {
      path(lines, "rgba(0,0,0,.18)", point * (span + 2));
      path(lines, "rgba(0,0,0,.7)", point * span);
    }
  }
  return { el, open };
}

export const lighting = [
  { name: "First light", az: 98, el: 16, warm: 0.82 },
  { name: "High sun", az: 174, el: 48, warm: 0.07 },
  { name: "Late light", az: 271, el: 15, warm: 1 },
];
export function sunAt(a) {
  const az = a.az * rad,
    el = a.el * rad;
  return [Math.sin(az) * Math.cos(el), Math.cos(az) * Math.cos(el), Math.sin(el)];
}

export function renderer(canvas) {
  const g = canvas.getContext("webgl2", {
    alpha: false,
    depth: true,
    antialias: false,
    powerPreference: "high-performance",
    preserveDrawingBuffer: false,
  });
  if (!g) throw Error("This view requires WebGL 2. Try a browser with hardware acceleration.");
  const max = Math.min(g.getParameter(g.MAX_TEXTURE_SIZE), g.getParameter(g.MAX_RENDERBUFFER_SIZE));
  const programs = [];
  function link(v, f) {
    const p = g.createProgram();
    try {
      for (const [kind, source] of [
        [g.VERTEX_SHADER, v],
        [g.FRAGMENT_SHADER, f],
      ]) {
        const obj = g.createShader(kind);
        try {
          g.shaderSource(obj, source);
          g.compileShader(obj);
          if (!g.getShaderParameter(obj, g.COMPILE_STATUS)) throw Error(g.getShaderInfoLog(obj));
          g.attachShader(p, obj);
        } finally {
          g.deleteShader(obj);
        }
      }
      g.linkProgram(p);
      if (!g.getProgramParameter(p, g.LINK_STATUS)) throw Error(g.getProgramInfoLog(p));
    } catch (error) {
      g.deleteProgram(p);
      throw error;
    }
    programs.push(p);
    const loc = {};
    for (let i = 0; i < g.getProgramParameter(p, g.ACTIVE_UNIFORMS); i++) {
      const { name, type } = g.getActiveUniform(p, i);
      const slot = g.getUniformLocation(p, name);
      loc[name] = (value) => {
        if ([g.INT, g.SAMPLER_2D, g.BOOL].includes(type)) g.uniform1i(slot, value);
        else if (type === g.FLOAT_VEC2) g.uniform2fv(slot, value);
        else if (type === g.FLOAT_VEC3) g.uniform3fv(slot, value);
        else g.uniform1f(slot, value);
      };
    }
    return (vars) => {
      g.useProgram(p);
      for (const k in loc) loc[k](vars[k]);
    };
  }
  const sky = link(shader.screen, shader.sky),
    paint = link(shader.relief, shader.paint),
    shadow = link(shader.screen, shader.shadow);
  const paths = link(shader.pathVertex, shader.pathFragment);
  let grain = null,
    pistes = null;
  const mesh = terrainMesh(g);
  const vao = g.createVertexArray();
  const linesBuffer = g.createBuffer();
  let segments = 0;
  const fbo = g.createFramebuffer();
  const textures = Array.from({ length: 16 }, () => g.createTexture());
  function bindTexture(i) {
    g.activeTexture(g.TEXTURE0 + i);
    g.bindTexture(g.TEXTURE_2D, textures[i]);
  }
  // Avoid interpolation errors where the low byte of a survey height rolls over.
  // Use the same precision for the far hills. A rollover in a filtered
  // two-channel height shows up as regular stripes on a long, shallow slope.
  const fineSampling = g.getExtension("OES_texture_float_linear");
  const aniso = g.getExtension("EXT_texture_filter_anisotropic");
  function texture(i, src, size = 0, mono = false) {
    bindTexture(i);
    g.pixelStorei(g.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    g.pixelStorei(g.UNPACK_COLORSPACE_CONVERSION_WEBGL, g.NONE);
    g.pixelStorei(g.UNPACK_ALIGNMENT, 1);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_S, g.CLAMP_TO_EDGE);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_T, g.CLAMP_TO_EDGE);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MAG_FILTER, g.LINEAR);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MIN_FILTER, size ? g.LINEAR : g.LINEAR_MIPMAP_LINEAR);
    if (size && src && fineSampling) {
      const metres = new Float32Array(size * size);
      // Match val() with the high channel alone. The RED texture's green is zero.
      for (let j = 0; j < metres.length; j++) metres[j] = (src[2 * j] * 256 + src[2 * j + 1]) / 65280;
      g.texImage2D(g.TEXTURE_2D, 0, g.R32F, size, size, 0, g.RED, g.FLOAT, metres);
    } else if (size) {
      g.texImage2D(
        g.TEXTURE_2D,
        0,
        src ? g.RG8 : g.R8,
        size,
        size,
        0,
        src ? g.RG : g.RED,
        g.UNSIGNED_BYTE,
        src,
      );
    } else {
      g.texImage2D(g.TEXTURE_2D, 0, mono ? g.R8 : g.RGBA, mono ? g.RED : g.RGBA, g.UNSIGNED_BYTE, src);
      g.generateMipmap(g.TEXTURE_2D);
      if (aniso)
        g.texParameterf(
          g.TEXTURE_2D,
          aniso.TEXTURE_MAX_ANISOTROPY_EXT,
          Math.min(4, g.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT)),
        );
    }
  }
  const compact = matchMedia("(pointer:coarse)").matches || innerWidth < 820;
  const lines = Math.min(max, compact ? 1536 : 2048);
  const dims = compact ? [512, 512, 448] : [848, 832, 768];
  let scene = null,
    active = 0,
    loaded = false,
    transition = 0,
    lastSun = null;
  function optical(image, x = 0, y = 0, span = 0) {
    params.photoBox = [x, y, span];
    texture(13, image || null, image ? 0 : 2);
  }
  const params = {
    onPiste: false,
    winterMaterial: 15,
    outerGrid: 0,
    outerSpan: 0,
    outerOffset: [0, 0],
    coreGrid: 14,
    coreBox: [0, 0, 0],
    coreSize: 2,
    photoDetail: 13,
    photoBox: [0, 0, 0],
    fine: 0,
    farGrid: 1,
    tree: 2,
    woods: 3,
    lanes: 4,
    shadeNear: 5,
    shadeFar: 6,
    wasNear: 7,
    wasFar: 8,
    ridgeGrid: 9,
    ridgeImage: 10,
    ridgeShade: 11,
    canopy: 12,
    canopySize: 0,
    woodNear: [1, 1],
    woodFar: [0, 0],
    ridgeBox: [0, 0, 0],
    ridgeSize: 2,
    ridgeCanopy: 0,
  };
  function setSun(a, immediate = false) {
    lastSun = params.sun || sunAt(a);
    active = active === 0 ? 2 : 0;
    params.wasNear = 5 + (active ? 0 : 2);
    params.wasFar = params.wasNear + 1;
    params.shadeNear = 5 + active;
    params.shadeFar = params.shadeNear + 1;
    params.ridgeShade = 11;
    g.disable(g.DEPTH_TEST);
    g.bindFramebuffer(g.FRAMEBUFFER, fbo);
    for (let k = 0; k < (params.ridgeBox[2] > 0 ? 3 : 2); k++) {
      g.framebufferTexture2D(
        g.FRAMEBUFFER,
        g.COLOR_ATTACHMENT0,
        g.TEXTURE_2D,
        textures[k === 2 ? params.ridgeShade : 5 + active + k],
        0,
      );
      if (g.checkFramebufferStatus(g.FRAMEBUFFER) !== g.FRAMEBUFFER_COMPLETE)
        throw Error("Hillshade surface unavailable");
      g.viewport(0, 0, dims[k], dims[k]);
      shadow({
        ...params,
        sun: sunAt(a),
        reach: k === 2 ? params.ridgeBox[2] : params.spans[k],
        shadowOrigin: k === 2 ? params.ridgeBox.slice(0, 2) : [0, 0],
      });
      g.drawArrays(g.TRIANGLES, 0, 3);
    }
    g.bindFramebuffer(g.FRAMEBUFFER, null);
    transition = immediate ? 0 : performance.now();
  }
  let mapped = [],
    ropes = [],
    towers = null,
    buildings = [],
    village = null;
  function cables() {
    ropes = mapped.map((info) => ropeway(scene, info)).filter(Boolean);
    if (ropes.length && !towers) {
      // Optional geometry. A driver failure must not disable map overlays.
      try {
        towers = lifts(g, link);
      } catch {
        ropes = [];
      }
    }
  }
  function build() {
    if (!buildings.length) return;
    try {
      village ??= lodges(g, link);
      village.place(scene, buildings);
    } catch {
      buildings = [];
    }
  }
  function sharpen(tile, sun) {
    texture(14, tile.bytes, tile.size);
    params.coreBox = [tile.x, tile.y, tile.span];
    params.coreSize = tile.size;
    cables();
    build();
    setSun(sun, true);
  }
  function attach(tile, sun) {
    params.ridgeBox = tile ? [tile.x, tile.y, tile.span] : [0, 0, 0];
    params.ridgeSize = tile?.size || 2;
    params.ridgeCanopy = tile?.basin ? 1 : 0;
    texture(9, tile?.bytes || null, params.ridgeSize);
    if (tile) texture(10, tile.picture, 0, tile.basin);
    else texture(10, null, 2);
    const side = tile ? dims[2] : 2;
    texture(11, null, side);

    setSun(sun, true);
  }
  let atlas = null;
  const coverSide = () => forestLayout(scene, max).region;
  function woodland(image, outer = false) {
    bindTexture(12);
    if (!atlas) {
      atlas = forestLayout(scene, max);
      g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MIN_FILTER, g.LINEAR_MIPMAP_LINEAR);
      g.texImage2D(g.TEXTURE_2D, 0, g.R8, atlas.width, atlas.height, 0, g.RED, g.UNSIGNED_BYTE, null);
      params.woodNear = atlas.near;
    }
    // Layout fits the driver's texture limit. The near field stays
    // available even on a minimum-size (2048) WebGL 2 implementation.
    g.texSubImage2D(g.TEXTURE_2D, 0, 0, outer ? atlas.local : 0, g.RED, g.UNSIGNED_BYTE, image);
    g.generateMipmap(g.TEXTURE_2D);
    if (outer) params.woodFar = atlas.far;
    else params.canopySize = atlas.local;
  }
  let forest = null,
    bough = null;
  function branches(image) {
    // The tree program is optional. Keep the base renderer usable on
    // devices that cannot link another program. Share a texture unit,
    // leaving the rest of the scene bound between passes.
    forest ??= link(treeVertex, treeFragment);
    bough ??= g.createTexture();
    g.activeTexture(g.TEXTURE15);
    g.bindTexture(g.TEXTURE_2D, bough);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_S, g.CLAMP_TO_EDGE);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_T, g.CLAMP_TO_EDGE);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MIN_FILTER, g.LINEAR_MIPMAP_LINEAR);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MAG_FILTER, g.LINEAR);
    g.pixelStorei(g.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, g.RGBA, g.UNSIGNED_BYTE, image);
    g.pixelStorei(g.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    g.generateMipmap(g.TEXTURE_2D);
    bindTexture(15);
  }
  function grow(motion, budget) {
    if (!forest || !bough || params.style || !params.canopySize || params.terrainDistance >= 2400) return;
    const { eye, dir, terrainDistance, spans } = params;
    const limited = motion && budget < 0.67;
    const side = limited ? (compact ? 110 : 152) : compact ? 172 : 238;
    const groups = limited ? (compact ? 118 : 150) : compact ? 166 : 232;
    const center = Math.min(side * 0.59, terrainDistance * 0.72);
    const x = eye[0] + dir[0] * center,
      y = eye[1] + dir[1] * center;
    const forward = Math.max(groups * 1.82, Math.min(terrainDistance, groups * 4.55));
    const edgeX = eye[0] + dir[0] * forward,
      edgeY = eye[1] + dir[1] * forward;
    if (Math.max(Math.abs(edgeX), Math.abs(edgeY)) > spans[0] * 0.5 + groups * 5.6) return;
    const fall = clamp((2400 - terrainDistance) / 910, 0, 1);
    const density = fall * (params.field ? 1 - 0.67 * params.alpha : 1);
    if (density <= 0.09) return;
    g.activeTexture(g.TEXTURE15);
    g.bindTexture(g.TEXTURE_2D, bough);
    g.enable(g.BLEND);
    g.blendFunc(g.SRC_ALPHA, g.ONE_MINUS_SRC_ALPHA);
    const drawTrees = (pass, count, px = x, py = y) => {
      forest({ ...params, pass, grove: [px, py, count], centerXY: [x, y], reach: side, boughs: 15, density });
      g.drawArraysInstanced(
        pass === 2 ? g.TRIANGLES : g.TRIANGLE_STRIP,
        0,
        pass === 2 ? 48 : pass === 0 ? 6 : 4,
        count * count,
      );
    };
    if (terrainDistance < 880) {
      g.depthMask(false);
      drawTrees(0, side);
      g.depthMask(true);
    }
    if (dir[2] > -0.94) drawTrees(3, groups, edgeX, edgeY);
    if (terrainDistance < 1550) drawTrees(1, side);
    if (terrainDistance < 410) drawTrees(2, 76, eye[0], eye[1]);
    g.disable(g.BLEND);
    bindTexture(15);
  }
  // Vertex stage only. Reuse the fine height sampler until a real
  // skyline is present, then allocate one single-channel image (<1 MB).
  function skyline(canvas, span, offset) {
    if (canvas.width > max || g.getParameter(g.MAX_COMBINED_TEXTURE_IMAGE_UNITS) <= 16) return;
    textures[16] ??= g.createTexture();
    if (!textures[16]) return;
    bindTexture(16);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_S, g.CLAMP_TO_EDGE);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_T, g.CLAMP_TO_EDGE);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MIN_FILTER, g.LINEAR);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MAG_FILTER, g.LINEAR);
    g.texImage2D(g.TEXTURE_2D, 0, g.R8, g.RED, g.UNSIGNED_BYTE, canvas);
    params.outerGrid = 16;
    params.outerSpan = span;
    params.outerOffset = offset;
  }
  function landscape(region, sun) {
    texture(1, region.bytes, region.size);
    params.sizes[1] = region.size;
    setSun(sun, true);
  }
  function openings(cuts) {
    mapped = cuts?.lifts || [];
    buildings = cuts?.structures || [];
    // The old trail bounds clip the uphill end of large lots on small hills.
    // Grow only toward mapped facilities and keep one mask at the same resolution.
    const [cx, cy] = scene.center;
    const half = scene.extent * 0.5;
    const low = [cx - half, cy - half],
      high = [cx + half, cy + half];
    for (const site of cuts?.sites ?? []) {
      const uv = site.kind === "lodge" ? buildings[site.index][1] : cuts.parking[site.index][0];
      for (let j = 0; j < uv.length; j++) {
        const i = j % 2,
          v = (uv[j] / 65535 - 0.5) * scene.detail.span * (i ? -1 : 1);
        low[i] = Math.min(low[i], v);
        high[i] = Math.max(high[i], v);
      }
    }
    params.pathBox = [
      (low[0] + high[0]) / 2,
      (low[1] + high[1]) / 2,
      1.16 * Math.max(high[0] - low[0], high[1] - low[1]),
    ];
    cables();
    build();
    const data = trailSegments(scene, new Set(ropes.map((line) => line.index)));
    segments = data.length / 5;
    g.bindBuffer(g.ARRAY_BUFFER, linesBuffer);
    g.bufferData(g.ARRAY_BUFFER, data, g.STATIC_DRAW);
    g.bindBuffer(g.ARRAY_BUFFER, null);
    const { el: c, open } = lineArt(scene, lines, params.pathBox, cuts);
    // Wait for the mapped exclusions before adding surface detail. Keep
    // wooded lines out of the material even if the canopy has a local gap.
    pistes = cuts?.glades && open.length ? open : null;
    texture(4, c);
    c.width = c.height = 1;
  }
  function populate({ m, a, b, tree, woods }, sun) {
    scene = m;
    Object.assign(params, {
      spans: [m.detail.span, m.range.span],
      sizes: [m.detail.size, m.range.size],
      heights: [m.stations[2].m, m.stations[0].m],
      lineSpacing: m.detail.span < 4000 ? 5 : 20,
    });
    texture(0, a, m.detail.size);
    texture(1, b, m.range.size);
    texture(2, tree);
    texture(3, woods);
    optical(null);
    texture(14, null, 2);
    atlas = null;
    params.canopySize = 0;
    params.woodFar = [0, 0];
    texture(12, null, 2);
    bindTexture(15);
    g.texImage2D(g.TEXTURE_2D, 0, g.RGBA8, 256, 256, 0, g.RGBA, g.UNSIGNED_BYTE, winterBrush());
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MIN_FILTER, g.LINEAR_MIPMAP_LINEAR);
    g.generateMipmap(g.TEXTURE_2D);
    params.forestShift = forestTone(tree);
    g.bindVertexArray(vao);
    g.bindBuffer(g.ARRAY_BUFFER, linesBuffer);
    for (let i = 0; i < 2; i++) {
      g.enableVertexAttribArray(i);
      g.vertexAttribPointer(i, i === 0 ? 4 : 1, g.FLOAT, false, 20, i * 16);
      g.vertexAttribDivisor(i, 1);
    }
    g.bindVertexArray(null);
    g.bindBuffer(g.ARRAY_BUFFER, null);
    openings();
    if (!loaded) for (let j = 0; j < 4; j++) texture(5 + j, null, dims[j % 2]);
    loaded = true;
    attach(null, sun);
  }
  function draw(view, state, moving, now) {
    const { w, h, f, eye, right, up, forward } = view;
    if (!scene || g.isContextLost() || w <= 0 || h <= 0) return false;
    const motionScale = state.budget ?? 1;
    // Use the same surface and lighting at every cadence. On fast screens
    // the motion budget reaches full density. Slow frames reduce only the
    // fill rate, leaving all vertices registered to the survey.
    const motionPixels = (compact ? 890000 : 2670000) * Math.min(motionScale ** 2, motionScale ** 1.22);
    const limit =
      state.sunPlaying && !moving
        ? compact
          ? 630000
          : 1410000
        : Math.min(compact ? 2950000 : 3840 * 2160, moving ? motionPixels : Infinity);
    const rasterScale = Math.max(state.sunPlaying ? 1 : 1.65, devicePixelRatio || 1);
    const d = Math.min(rasterScale, compact ? 2.6 : 2.5, Math.sqrt(limit / (w * h)), max / w, max / h);
    const x = Math.max(1, Math.round(w * d)),
      y = Math.max(1, Math.round(h * d));
    if (canvas.width !== x || canvas.height !== y) {
      canvas.width = x;
      canvas.height = y;
    }
    const q = transition ? clamp((now - transition) / 480, 0, 1) : 1;
    const light = state.sun || lighting[state.light],
      sun = sunAt(light).map((v, i) => mix(lastSun[i], v, q));
    const p = state.paint;
    Object.assign(params, {
      field: p.layer === "grade" ? 2 : p.layer === "aspect" ? 3 : p.tint ? 1 : 0,
      alpha: p.alpha,
      threshold: p.threshold,
      snowfall: state.slice.totals,
      stations: state.slice.elevations,
      plane: (p.plane === "ice" ? state.slice.ice : p.plane === "line" ? state.slice.line : null) ?? -1,
      freezing: p.plane === "ice" ? 1 : 0,
      lineSpacing: contourInterval(state.cam, scene),
      viewport: [w, h],
    });
    Object.assign(params, {
      sun,
      warmth: light.warm,
      eye,
      rightV: right,
      upV: up,
      dir: forward,
      fit: [(2 * f) / w, (2 * f) / h],
      principal: 1 - (2 * view.off) / h,
      focalPixels: f,
      groveRadius:
        forest && bough && params.canopySize > 0
          ? motionScale < 0.67 && moving
            ? compact
              ? 75
              : 110
            : compact
              ? 133
              : 183
          : 0,
      style: state.style,
      opticalDetail: motionScale < 0.67 && moving ? 0 : 1,
      shadowMix: q,
      showPath: [+p.trails, +p.lifts, state.trail ? 1 : 0],
      terrainDistance: state.cam.distance,
      modeContours: p.lines ? 1 : 0,
      focus: state.probe ?? -1,
    });
    g.viewport(0, 0, x, y);
    g.disable(g.DEPTH_TEST);
    sky(params);
    g.drawArrays(g.TRIANGLES, 0, 3);
    g.enable(g.DEPTH_TEST);
    g.depthFunc(g.LEQUAL);
    g.clear(g.DEPTH_BUFFER_BIT);
    mesh.render(view, params, paint, compact, scene);
    if (params.style === 0) {
      if (!params.field && params.canopySize && (state.trail || params.terrainDistance < 410)) {
        if (pistes && !moving && !grain) {
          const detail = snowGrain(g, link);
          try {
            detail.set(pistes);
            grain = detail;
          } catch {
            detail.dispose();
          }
          pistes = null;
        }
        if (params.terrainDistance < 410 && (!moving || motionScale >= 0.72)) grain?.draw(params);
      }
      const shadows = params.terrainDistance < 520 && (!moving || motionScale > 0.7);
      if (buildings.length && params.terrainDistance < 6100) village.draw(params, shadows);
      if (towers && p.lifts && params.terrainDistance < 1100)
        towers.draw(ropes, params, now, moving, shadows);
    }
    grow(moving, motionScale);
    if (segments && state.cam.distance < 990 && (p.trails || p.lifts)) {
      g.enable(g.BLEND);
      g.blendFunc(g.SRC_ALPHA, g.ONE_MINUS_SRC_ALPHA);
      g.depthMask(false);
      g.bindVertexArray(vao);
      for (const stroke of [0, 1]) {
        paths({ ...params, stroke });
        g.drawArraysInstanced(g.TRIANGLE_STRIP, 0, 4, segments);
      }
      g.bindVertexArray(null);
      g.depthMask(true);
      g.disable(g.BLEND);
    }
    return q < 1;
  }
  function dispose() {
    g.useProgram(null);
    g.bindVertexArray(null);
    g.bindBuffer(g.ARRAY_BUFFER, null);
    g.bindFramebuffer(g.FRAMEBUFFER, null);
    mesh.dispose();
    towers?.dispose();
    grain?.dispose();
    village?.dispose();
    if (bough) g.deleteTexture(bough);
    for (const it of textures) g.deleteTexture(it);
    for (const it of programs) g.deleteProgram(it);
    g.deleteFramebuffer(fbo);
    g.deleteVertexArray(vao);
    g.deleteBuffer(linesBuffer);
  }
  return {
    skyline,
    // Ride borrows the same context, survey textures and immutable terrain
    // mesh. Its transient materials are released before chart drawing resumes.
    ridingSurface() {
      let local;
      return {
        g, max, params,
        // The ride borrows the existing branch atlas just like the canopy.
        // Resolve it on demand since streaming can finish after a deep link.
        branches: () => bough,
        paint(view, uniforms, paint) {
          mesh.render(view, uniforms, paint, true, scene);
        },
        scenery(uniforms, moving, shadows, departure) {
          if (buildings.length) village.draw(uniforms, shadows);
          // A deep link can beat the optional scenery download. The
          // verified start carries everything needed for its own chair.
          if (departure && !towers) towers = lifts(g, link);
          let lines = ropes;
          if (departure && !ropes.length) {
            const { index, cabin } = departure.station;
            if (local?.index !== index)
              local = { index, lines: [ropeway(scene, [index, cabin ? "gondola" : "chair_lift"])].filter(Boolean) };
            lines = local.lines;
          }
          if (towers && (lines.length || departure))
            towers.draw(lines, uniforms, uniforms.clock * 1000, moving, shadows, departure);
        },
        restore() {
          g.bindVertexArray(null);
          g.bindBuffer(g.ARRAY_BUFFER, null);
          g.bindFramebuffer(g.FRAMEBUFFER, null);
          g.disable(g.BLEND);
          g.disable(g.CULL_FACE);
          g.depthMask(true);
          g.useProgram(null);
          textures.forEach((_, i) => bindTexture(i));
        },
      };
    },
    routes: () => ropes,
    populate,
    draw,
    setSun,
    attach,
    optical,
    sharpen,
    woodland,
    coverSide,
    branches,
    openings,
    landscape,
    dispose,
  };
}
