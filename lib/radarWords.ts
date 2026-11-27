/**
 * The radar in words (D · the Weather face, Reed's pick 2026-10-18): what the newest scan shows over New England, in one
 * sentence ("Light rain on the radar, from Concord to Lowell."). Read from the frame's own colours: each type's key in the radar
 * index (rain, ice, mix, snow, each a ramp of dBZ stops; lib/useRadar RadarLegend), so the words and the picture agree. The
 * radar layer itself stays off until the viewer turns it on (Reed 2026-10-15); this reads the newest frame without drawing it.
 * Pure: lib/useRadarWords.ts decodes the image and hands the pixels in.
 */

export interface RadarClass { kind: string; dbz: number }
export interface Box { west: number; east: number; south: number; north: number }
/** The New England box the sentence covers (the map's region: the Gulf of Maine, Cape Cod to the Maritimes' edge). */
export const WORDS_BOX: Box = { west: -74, east: -66.5, south: 40.5, north: 47.5 };
/** The frame's rows are evenly spaced in Web Mercator between its bounds (workers/nesurf/fetch_radar.py). */
export const mercY = (lat: number) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
const latOfMerc = (m: number) => ((2 * Math.atan(Math.exp(m)) - Math.PI / 2) * 180) / Math.PI;

const hexRgb = (h: string): [number, number, number] => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];

/**
 * A pixel's type and dBZ: the nearest colour along each type's ramp, sampled every half dBZ (the frames blend between stops and
 * fade light echoes with alpha, so the colour is the ramp's and the alpha is not used). Null for a clear pixel or a colour no
 * ramp comes near (a coastline, a label: the frames have none, but a resampled edge can). Memoised per colour.
 */
export function makeClassifier(ramps: Record<string, Array<[number, string]>>, maxDist = 26): (r: number, g: number, b: number, a: number) => RadarClass | null {
  const samples: Array<{ c: [number, number, number]; kind: string; dbz: number }> = [];
  for (const [kind, stops] of Object.entries(ramps)) {
    if (!Array.isArray(stops) || stops.length < 2) continue;
    for (let i = 0; i < stops.length - 1; i++) {
      const [d0, h0] = stops[i], [d1, h1] = stops[i + 1], c0 = hexRgb(h0), c1 = hexRgb(h1);
      for (let d = d0; d < d1; d += 0.5) {
        const u = (d - d0) / (d1 - d0);
        samples.push({ kind, dbz: d, c: [c0[0] + (c1[0] - c0[0]) * u, c0[1] + (c1[1] - c0[1]) * u, c0[2] + (c1[2] - c0[2]) * u] });
      }
    }
    const [dl, hl] = stops[stops.length - 1];
    samples.push({ kind, dbz: dl, c: hexRgb(hl) });
  }
  const memo = new Map<number, RadarClass | null>();
  const max2 = maxDist * maxDist;
  return (r, g, b, a) => {
    if (a < 8) return null;
    const key = (r << 16) | (g << 8) | b;
    const hit = memo.get(key);
    if (hit !== undefined) return hit;
    let best: (typeof samples)[number] | null = null, bd = Infinity;
    for (const s of samples) {
      const dr = s.c[0] - r, dg = s.c[1] - g, db = s.c[2] - b, d = dr * dr + dg * dg + db * db;
      if (d < bd) { bd = d; best = s; }
    }
    const out = best && bd <= max2 ? { kind: best.kind, dbz: best.dbz } : null;
    memo.set(key, out);
    return out;
  };
}

/**
 * The crop of a frame that covers WORDS_BOX, in the frame's pixels (sx, sy, sw, sh), for drawing it smaller, and the extent
 * the crop really covers (`box`: it is rounded out to whole pixels), which wetGrid takes.
 */
export function cropFor(bounds: [number, number, number, number], width: number, height: number, want: Box = WORDS_BOX) {
  const [w, s, e, n] = bounds;
  const x = (lon: number) => ((lon - w) / (e - w)) * width;
  const y = (lat: number) => ((mercY(n) - mercY(lat)) / (mercY(n) - mercY(s)) * height);
  const sx = Math.max(0, Math.floor(x(want.west))), ex = Math.min(width, Math.ceil(x(want.east)));
  const sy = Math.max(0, Math.floor(y(want.north))), ey = Math.min(height, Math.ceil(y(want.south)));
  const lonAt = (px: number) => w + (px / width) * (e - w);
  const latAt = (py: number) => latOfMerc(mercY(n) - (py / height) * (mercY(n) - mercY(s)));
  return { sx, sy, sw: Math.max(0, ex - sx), sh: Math.max(0, ey - sy), box: { west: lonAt(sx), east: lonAt(ex), north: latAt(sy), south: latAt(ey) } };
}

/** A grid of blocks over the box: each holds how many of its samples are wet, their dBZ, and the samples per type. */
export interface WetGrid {
  cols: number; rows: number;
  /** a block's centre */ lon: (c: number) => number; lat: (r: number) => number;
  /** the block a place falls in, or -1 outside the grid */ at: (lon: number, lat: number) => number;
  wet: Uint16Array; total: Uint16Array; dbz: Float32Array[]; kinds: Array<Map<string, number>>;
}

/**
 * Pixels of the crop (RGBA, `w` × `h`, drawn from cropFor's rectangle) into blocks of `blockPx` × `blockPx` samples. `box` is
 * the crop's own extent (cropFor rounds to whole pixels; the default is WORDS_BOX).
 */
export function wetGrid(px: Uint8ClampedArray | Uint8Array, w: number, h: number, classify: (r: number, g: number, b: number, a: number) => RadarClass | null,
  blockPx = 6, box: Box = WORDS_BOX): WetGrid {
  const cols = Math.max(1, Math.ceil(w / blockPx)), rows = Math.max(1, Math.ceil(h / blockPx));
  const n = cols * rows;
  const wet = new Uint16Array(n), total = new Uint16Array(n), dbz: Float32Array[] = [], kinds: Array<Map<string, number>> = [];
  const vals: number[][] = Array.from({ length: n }, () => []);
  for (let i = 0; i < n; i++) kinds.push(new Map());
  for (let y = 0; y < h; y++) {
    const br = Math.floor(y / blockPx) * cols;
    for (let x = 0; x < w; x++) {
      const k = br + Math.floor(x / blockPx), o = (y * w + x) * 4;
      total[k]++;
      const c = classify(px[o], px[o + 1], px[o + 2], px[o + 3]);
      if (!c) continue;
      wet[k]++; vals[k].push(c.dbz); kinds[k].set(c.kind, (kinds[k].get(c.kind) ?? 0) + 1);
    }
  }
  for (let i = 0; i < n; i++) dbz.push(Float32Array.from(vals[i]));
  const my0 = mercY(box.north), my1 = mercY(box.south);
  const lonOf = (c: number) => box.west + ((c + 0.5) * blockPx / w) * (box.east - box.west);
  const latOf = (r: number) => latOfMerc(my0 + ((r + 0.5) * blockPx / h) * (my1 - my0));
  const at = (lon: number, lat: number) => {
    if (lon < box.west || lon > box.east || lat < box.south || lat > box.north) return -1;
    const c = Math.min(cols - 1, Math.floor(((lon - box.west) / (box.east - box.west)) * w / blockPx));
    const r = Math.min(rows - 1, Math.floor(((my0 - mercY(lat)) / (my0 - my1)) * h / blockPx));
    return r * cols + c;
  };
  return { cols, rows, lon: lonOf, lat: latOf, at, wet, total, dbz, kinds };
}

export interface RadarArea {
  kind: string;
  /** "Light", "Moderate", "Heavy": what most of the area shows */ strength: string;
  /** a heavy core inside a lighter area ("heavy in places") */ heavyCore: boolean;
  blocks: number[];
  /** the share of the box's samples it covers */ share: number;
  centre: { lon: number; lat: number };
}
/** a block counts as wet when this share of its samples is precipitation */
const WET_SHARE = 0.12;
/** an area smaller than this many blocks (about 25 km across at the default block size) is a speck, not weather */
const MIN_BLOCKS = 3;
/**
 * The dBZ where a type turns moderate and heavy, read the way the key's colours are: rain is green to 30, yellow from 36 and
 * orange to red from 45; snow, sleet and ice return less echo for the same rate, so their steps sit lower.
 */
const STEPS: Record<string, [number, number]> = { rain: [30, 45], hail: [30, 45] };
const stepsOf = (kind: string) => STEPS[kind] ?? [20, 30];
const strengthOf = (kind: string, dbz: number) => { const [moderate, heavy] = stepsOf(kind); return dbz >= heavy ? "Heavy" : dbz >= moderate ? "Moderate" : "Light"; };

/** The wet areas of a grid, biggest first: blocks joined with their eight neighbours, each with its main type and strength. */
export function wetAreas(g: WetGrid): RadarArea[] {
  const wetBlock = (i: number) => g.total[i] > 0 && g.wet[i] / g.total[i] >= WET_SHARE;
  const seen = new Uint8Array(g.cols * g.rows);
  const out: RadarArea[] = [];
  let all = 0; for (let i = 0; i < g.total.length; i++) all += g.total[i];
  for (let i = 0; i < seen.length; i++) {
    if (seen[i] || !wetBlock(i)) continue;
    const blocks: number[] = [], stack = [i]; seen[i] = 1;
    while (stack.length) {
      const k = stack.pop()!; blocks.push(k);
      const r = Math.floor(k / g.cols), c = k % g.cols;
      for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
        const rr = r + dr, cc = c + dc; if (rr < 0 || cc < 0 || rr >= g.rows || cc >= g.cols) continue;
        const j = rr * g.cols + cc; if (seen[j] || !wetBlock(j)) continue;
        seen[j] = 1; stack.push(j);
      }
    }
    if (blocks.length < MIN_BLOCKS) continue;
    const kinds = new Map<string, number>(); const vals: number[] = []; let wetN = 0, sx = 0, sy = 0;
    for (const k of blocks) {
      for (const [kind, n] of g.kinds[k]) kinds.set(kind, (kinds.get(kind) ?? 0) + n);
      for (const v of g.dbz[k]) vals.push(v);
      wetN += g.wet[k]; sx += g.lon(k % g.cols) * g.wet[k]; sy += g.lat(Math.floor(k / g.cols)) * g.wet[k];
    }
    const kind = [...kinds.entries()].sort((a, b) => b[1] - a[1])[0][0];
    vals.sort((a, b) => a - b);
    const q = (p: number) => vals[Math.min(vals.length - 1, Math.floor(vals.length * p))];
    // most of the area (three samples in four are at or under it), and a core when the strongest few percent are heavy
    const strength = strengthOf(kind, q(0.75));
    out.push({ kind, strength, heavyCore: strength !== "Heavy" && q(0.97) >= stepsOf(kind)[1], blocks, share: all ? wetN / all : 0, centre: { lon: sx / wetN, lat: sy / wetN } });
  }
  return out.sort((a, b) => b.blocks.length - a.blocks.length);
}

export interface Town { name: string; position: [number, number]; rank: number }
const KIND_WORD: Record<string, string> = { rain: "rain", snow: "snow", mix: "wintry mix", ice: "freezing rain", hail: "hail" };
const km = (a: { lon: number; lat: number }, b: { lon: number; lat: number }) => {
  const dy = (a.lat - b.lat) * 111.2, dx = (a.lon - b.lon) * 111.2 * Math.cos(((a.lat + b.lat) / 2) * Math.PI / 180);
  return Math.hypot(dx, dy);
};
const DIR = ["north", "northeast", "east", "southeast", "south", "southwest", "west", "northwest"];
/** "from Concord to Lowell", "around Portland", "east of Boston" */
function whereOf(a: RadarArea, g: WetGrid, towns: Town[]): string {
  const inside = new Set(a.blocks);
  const near = (t: Town) => { const k = g.at(t.position[0], t.position[1]); if (k < 0) return false;
    if (inside.has(k)) return true;
    const r = Math.floor(k / g.cols), c = k % g.cols;
    return [[-1, 0], [1, 0], [0, -1], [0, 1]].some(([dr, dc]) => inside.has((r + dr) * g.cols + (c + dc))); };
  const named = towns.filter(near).sort((x, y) => x.rank - y.rank);
  if (named.length >= 2) {
    // the two named places farthest apart, the bigger towns first when there are many
    const pool = named.slice(0, 8);
    let p: [Town, Town] = [pool[0], pool[1]], d = -1;
    for (let i = 0; i < pool.length; i++) for (let j = i + 1; j < pool.length; j++) {
      const v = km({ lon: pool[i].position[0], lat: pool[i].position[1] }, { lon: pool[j].position[0], lat: pool[j].position[1] });
      if (v > d) { d = v; p = [pool[i], pool[j]]; }
    }
    if (d < 25) return `around ${named[0].name}`;
    const [x, y] = p, dLat = x.position[1] - y.position[1], dLon = (x.position[0] - y.position[0]) * 0.73;
    // north to south when the area runs that way, else west to east
    const [first, second] = Math.abs(dLat) >= Math.abs(dLon) ? (dLat >= 0 ? [x, y] : [y, x]) : (dLon <= 0 ? [x, y] : [y, x]);
    return `from ${first.name} to ${second.name}`;
  }
  if (named.length === 1) return `around ${named[0].name}`;
  const closest = towns.map((t) => ({ t, d: km(a.centre, { lon: t.position[0], lat: t.position[1] }) })).sort((p, q) => p.d - q.d)[0];
  if (!closest) return "over New England";
  const b = (Math.atan2((a.centre.lon - closest.t.position[0]) * Math.cos(a.centre.lat * Math.PI / 180), a.centre.lat - closest.t.position[1]) * 180) / Math.PI;
  return `${DIR[Math.round((((b % 360) + 360) % 360) / 45) % 8]} of ${closest.t.name}`;
}

/**
 * New England and its coastal waters, roughly (the state lines to the west and north, about 40 km out to sea): areas inside
 * are named before the same size of weather in New York or Quebec.
 */
const NEW_ENGLAND: Array<[number, number]> = [
  [-73.7, 40.95], [-73.49, 42.05], [-73.26, 42.75], [-73.34, 45.01], [-71.5, 45.01], [-71.08, 45.3], [-70.0, 46.7],
  [-69.23, 47.45], [-67.79, 47.07], [-67.78, 45.93], [-67.28, 45.19], [-66.9, 44.6], [-68.5, 43.9], [-69.9, 43.3],
  [-70.4, 42.7], [-69.8, 42.1], [-69.6, 41.4], [-70.2, 40.9], [-71.8, 40.95], [-73.0, 41.0],
];
export function inNewEngland(lon: number, lat: number): boolean {
  let inside = false;
  for (let i = 0, j = NEW_ENGLAND.length - 1; i < NEW_ENGLAND.length; j = i++) {
    const [xi, yi] = NEW_ENGLAND[i], [xj, yj] = NEW_ENGLAND[j];
    if ((yi > lat) !== (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/**
 * The sentence, about New England: "No rain or snow on the radar." or "Light rain on the radar, from Concord to Lowell." with a
 * second clause for the next biggest area in New England ("; light snow around Burlington"). Weather only beyond New England
 * (Quebec, New York) is said as that: "No rain or snow over New England; light snow north of Shawinigan." Towns are the map's
 * own (towns.json), the bigger first.
 */
export function radarSentence(g: WetGrid, towns: Town[]): string {
  const areas = wetAreas(g);
  if (!areas.length) return "No rain or snow on the radar.";
  const box = towns.filter((t) => g.at(t.position[0], t.position[1]) >= 0 && t.rank <= 8);
  const word = (a: RadarArea) => KIND_WORD[a.kind] ?? a.kind;
  const ne = areas.filter((a) => inNewEngland(a.centre.lon, a.centre.lat));
  if (!ne.length) { const a = areas[0]; return `No rain or snow over New England; ${a.strength.toLowerCase()} ${word(a)} ${whereOf(a, g, box)}.`; }
  const first = ne[0];
  let s = `${first.strength} ${word(first)} on the radar, ${first.heavyCore ? "heavy in places, " : ""}${whereOf(first, g, box)}`;
  const second = ne.slice(1).find((a) => a.blocks.length >= MIN_BLOCKS * 2);
  if (second) s += `; ${second.strength.toLowerCase()} ${word(second)} ${whereOf(second, g, box)}`;
  return `${s}.`;
}
