import type { LowFix } from "@/lib/snow";
import type { SwellTrain } from "@/lib/quality/types";
import { crestsAt, traceRays, type RayField } from "@/lib/refraction";
import type { Place } from "../feed/model";
import { elevation, origin, type Terrain, type Atlas, type Point } from "./assets";
import type { Flat, Perspective } from "./view";
import { sampleWeather, type Weather } from "./grids";
import { clamp, latOf, mix, warp, type Paint } from "./layers";

type Pen = CanvasRenderingContext2D;
export type Tag = {
  id: string;
  name: string;
  lat: number;
  lon: number;
  reading: string;
  priority: number;
  buoy?: boolean;
};
export type Hit = { x: number; y: number; w: number; h: number; id?: string; level?: number; buoy?: boolean };
export type Scene = {
  place: Place;
  paint: Paint;
  forecast: Weather | null;
  tracks: LowFix[][];
  storm: boolean;
  level: number;
  tags: Tag[];
  labels: [string, string][];
  train: SwellTrain | null;
  unit: "ft" | "m";
};

function line(c: Pen, points: Point[], color: string, width = 1, dash?: number[]) {
  if (points.length < 2) return;
  c.beginPath();
  for (const [x, y] of points) c.lineTo(x, y);
  c.strokeStyle = color;
  c.lineWidth = width;
  if (dash) c.setLineDash(dash);
  c.stroke();
  if (dash) c.setLineDash([]);
}
const paper = "#09131df2",
  ice = "#b9e5ff",
  orange = "#ff9763";
function ring(c: Pen, x: number, y: number, r: number, color: string, fill?: string, width = 1) {
  c.beginPath();
  c.arc(x, y, r, 0, Math.PI * 2);
  if (fill) {
    c.fillStyle = fill;
    c.fill();
  }
  c.strokeStyle = color;
  c.lineWidth = width;
  c.stroke();
}
function mark(c: Pen, x: number, y: number, active: boolean, buoy = false) {
  if (active) {
    ring(c, x, y, 15, "#ff965c9e", "#ff965c32");
    line(
      c,
      [
        [x - 21, y],
        [x + 21, y],
      ],
      orange,
      0.8,
    );
    line(
      c,
      [
        [x, y - 21],
        [x, y + 21],
      ],
      orange,
      0.8,
    );
    ring(c, x, y, 6, "white", orange, 1.65);
  } else if (buoy) {
    ring(c, x, y, 9, "#79e0cb96", "#0a344e7d", 1.4);
    ring(c, x, y, 4, "#97ffe0", "#154454", 1.6);
  } else {
    ring(c, x, y, 3.6, "#e5f6ff", "#0d2332", 1.3);
    ring(c, x, y, 1, ice, ice);
  }
}
const sans = '"Geist",Arial,sans-serif',
  mono = '"Geist Mono",ui-monospace,monospace';
function text(c: Pen, x: number, y: number, t: string, color: string, font = "500 11px " + sans) {
  c.save();
  c.font = font;
  c.textBaseline = "middle";
  c.textAlign = "center";
  c.lineJoin = "round";
  c.lineWidth = 3;
  c.strokeStyle = "#081826c0";
  c.strokeText(t, x, y);
  c.fillStyle = color;
  c.fillText(t, x, y);
  c.restore();
}
function pressure(c: Pen, v: Flat, m: Weather) {
  const step = 24,
    cols = Math.ceil(v.w / step) + 1,
    rows = Math.ceil(v.h / step) + 1;
  const grid = Array.from({ length: rows }, (_, j) =>
    Array.from({ length: cols }, (_, i) => {
      const [x, y] = v.from(i * step, j * step);
      return sampleWeather(m, { lon: x, lat: latOf(y) })?.pressure ?? NaN;
    }),
  );
  const points: { z: number; point: Point }[] = [];
  for (let j = 0; j < rows - 1; j++)
    for (let i = 0; i < cols - 1; i++) {
      const a = grid[j][i],
        b = grid[j][i + 1],
        d = grid[j + 1][i],
        e = grid[j + 1][i + 1];
      for (let z = 4 * Math.ceil(Math.min(a, b, e, d) / 4); z < Math.max(a, b, e, d); z += 4) {
        const p: Point[] = [];
        function test(u: number, q: number, x: number, y: number, w: number, k: number) {
          if (u <= z !== q <= z) {
            const r = (z - u) / (q - u);
            p.push([(i + mix(x, w, r)) * step, (j + mix(y, k, r)) * step]);
          }
        }
        test(a, b, 0, 0, 1, 0);
        test(b, e, 1, 0, 1, 1);
        test(e, d, 1, 1, 0, 1);
        test(d, a, 0, 1, 0, 0);
        if (p.length >= 2) {
          line(c, p.slice(0, 2), "#dcefff77");
          points.push({ z, point: p[0] });
        }
        if (p.length === 4) line(c, p.slice(2), "#dcefff77");
      }
    }
  return points;
}
export function spreadRails(v: Flat, track: LowFix[]) {
  const points = track.map((p) => v.ll(p.lon, p.lat));
  const rails: { left: Point; right: Point; h: number }[] = [];
  for (const [i, p] of track.entries()) {
    if (!p.members || p.checked !== 31 || p.members.length < 16) continue;
    const prev = points[Math.max(0, i - 1)],
      next = points[Math.min(i + 1, points.length - 1)];
    const a = Math.atan2(next[1] - prev[1], next[0] - prev[0]) + Math.PI / 2,
      nx = Math.cos(a),
      ny = Math.sin(a);
    const offsets = p.members
      .map(([, x, y]) => {
        const z = v.ll(x, y);
        return (z[0] - points[i][0]) * nx + (z[1] - points[i][1]) * ny;
      })
      .sort((a, b) => a - b);
    const xy = (k: number): Point => [points[i][0] + k * nx, points[i][1] + k * ny];
    rails.push({
      left: xy(offsets[Math.floor((offsets.length - 1) * 0.1)]),
      right: xy(offsets[Math.ceil((offsets.length - 1) * 0.9)]),
      h: p.h,
    });
  }
  return rails;
}
function storm(c: Pen, v: Flat, track: LowFix[], lead: number, spread: boolean) {
  const points = track.map((p) => v.ll(p.lon, p.lat));
  if (spread) {
    const rails = spreadRails(v, track);
    for (let i = 1; i < rails.length; i++) {
      const a = rails[i - 1],
        b = rails[i];
      if (b.h - a.h > 6) continue;
      c.beginPath();
      for (const [x, y] of [a.left, b.left, b.right, a.right]) c.lineTo(x, y);
      c.closePath();
      c.fillStyle = "#c0ceff32";
      c.fill();
      line(c, [a.left, b.left], "#d1ddffab", 1.2);
      line(c, [a.right, b.right], "#d1ddffab", 1.2);
    }
    const fixes = track.find((p) => p.h === lead)?.members;
    if (fixes) for (const [, x, y] of fixes) ring(c, ...v.ll(x, y), 1.7, "#eaf3ff99", "#c4daff5a");
  }
  line(c, points, "#071725ac", 4);
  line(c, points, "#ffc59d", 1.8, [6, 5]);
  line(
    c,
    points.filter((_, i) => track[i].h <= lead),
    orange,
    2,
  );
  for (const [i, p] of points.entries()) if (i % 2 === 0) ring(c, ...p, 3.4, "#ffd4af", paper, 1.35);
}

// Keep geometry fixed in Mercator coordinates. Playback and pan only change
// the canvas transform. Do not allocate and re-project paths on every frame.
const pathsByAtlas = new WeakMap<Atlas, ReturnType<typeof chartPaths>>();
function chartPaths(atlas: Atlas) {
  function path(parts: Point[][]) {
    const p = new Path2D();
    for (const points of parts) {
      if (!points.length) continue;
      p.moveTo(...points[0]);
      for (let i = 1; i < points.length; i++) p.lineTo(...points[i]);
    }
    return p;
  }
  const borders = (country: boolean) => path(atlas.borders
    .filter(([kind]) => (kind === "country") === country)
    .map(([, points]) => points.map(([x, y]): Point => [x, warp(y)])));
  return {
    state: borders(false), country: borders(true),
    coast: path(atlas.water?.coast ?? []),
    rivers: path(atlas.water?.rivers ?? []),
    lakes: path(atlas.water?.lakes ?? []),
  };
}
function geography(c: Pen, v: Flat, atlas: Atlas, moving: boolean) {
  let paths = pathsByAtlas.get(atlas);
  if (!paths) {
    paths = chartPaths(atlas);
    pathsByAtlas.set(atlas, paths);
  }
  c.save();
  c.translate(v.w / 2, v.h / 2);
  c.scale(v.scale, v.scale);
  c.translate(-v.x, -v.y);
  c.lineJoin = "round";
  const stroke = (p: Path2D, ink: string, weight: number) => {
    c.strokeStyle = ink;
    c.lineWidth = weight / v.scale;
    c.stroke(p);
  };
  // Generalized hydrography is for regional orientation. Fade before
  // individual coves would disagree with the detailed nearshore survey.
  const alpha = clamp((224 - v.scale) / 80, 0, 1);
  if (alpha && atlas.water) {
    c.globalAlpha = alpha;
    if (!moving) stroke(paths.rivers, "#06172493", 1.8);
    stroke(paths.rivers, "#81c0e58c", .78);
    c.fillStyle = "#0d324ba3";
    c.fill(paths.lakes, "evenodd");
    stroke(paths.lakes, "#a9d7efbb", .75);
    if (!moving) stroke(paths.coast, "#061422bd", 1.75);
    stroke(paths.coast, "#b2d8ecbb", .77);
    c.globalAlpha = 1;
  }
  for (const path of [paths.state, paths.country]) {
    stroke(path, "#08141fa8", 1.85);
    c.setLineDash([4 / v.scale, 2.6 / v.scale]);
    stroke(path, "#e6f6ffab", path === paths.country ? 1.35 : .89);
    c.setLineDash([]);
  }
  c.restore();
}

// Representative points from Natural Earth 1:10m geography. Place names
// come last in collision priority, after sensors, pressure and towns.
const waters: [string, number, number, number][] = [
  ["Gulf of Maine", -68.52, 43.24, 18],
  ["Bay of Fundy", -66.08, 45.05, 64],
  ["Long Island Sound", -72.95, 41.08, 89],
  ["Gulf of St. Lawrence", -61.71, 48.55, 40],
  ["Massachusetts Bay", -70.49, 42.16, 175],
  ["Chesapeake Bay", -76.13, 38.24, 130],
];

function background(c: Pen, v: Flat) {
  const gap = Math.pow(2, Math.round(Math.log2(150 / v.scale)));
  const [left, top] = v.from(0, 0),
    [right, bottom] = v.from(v.w, v.h);
  for (let i = Math.ceil(left / gap) * gap; i < right; i += gap) {
    const [x] = v.pt(i, top);
    line(
      c,
      [
        [x, 0],
        [x, v.h],
      ],
      "#d8f7ff1a",
      0.7,
    );
    for (let j = Math.ceil(latOf(bottom) / gap) * gap; j < latOf(top); j += gap) {
      const y = v.ll(left, j)[1];
      line(
        c,
        [
          [x - 3, y],
          [x + 3, y],
        ],
        "#d8f7ff63",
        0.85,
      );
      line(
        c,
        [
          [x, y - 3],
          [x, y + 3],
        ],
        "#d8f7ff63",
        0.85,
      );
    }
  }
  for (let i = Math.ceil(latOf(bottom) / gap) * gap; i < latOf(top); i += gap) {
    const y = v.ll(left, i)[1];
    line(
      c,
      [
        [0, y],
        [v.w, y],
      ],
      "#d8f7ff1a",
      0.7,
    );
  }
}
export function free(box: Hit, others: Hit[], gap = 4) {
  return !others.some(
    (r) => r.x + r.w + gap > box.x && r.x < box.x + box.w + gap && r.y + r.h + gap > box.y && r.y < box.y + box.h + gap,
  );
}
export function hitAt(hits: Hit[], x: number, y: number) {
  return hits.find((b) => x >= b.x - 4 && x <= b.x + b.w + 4 && y >= b.y - 6 && y <= b.y + b.h + 6);
}
function layout(c: Pen, v: Flat | Perspective, reserved: Hit[]) {
  const busy = [...reserved];
  const hits: Hit[] = [];
  const fits = (b: Hit) => b.x >= 6 && b.y >= 5 && b.x + b.w < v.w - 6 && b.y + b.h < v.h - 5 && free(b, busy);
  function tag(at: Point, name: string, value: string, active: boolean, hit: Partial<Hit>, wide = false, extra = "") {
    const [x, y] = at;
    if (x < 0 || y < 0 || x > v.w || y > v.h || !free({ x: x - 5, y: y - 5, w: 10, h: 10 }, busy, 2)) return false;
    const f = v.w < 570 ? 11 : 12;
    const head = wide ? "550 10px " + mono : "540 " + f + "px " + sans;
    const val = wide ? "610 16px " + sans : "550 " + f + "px " + mono;
    const end = "500 10px " + mono;
    c.font = head;
    const len = c.measureText(name).width;
    c.font = val;
    const n = c.measureText(value).width;
    c.font = end;
    const tail = extra ? c.measureText(extra).width + 7 : 0;
    const w = Math.ceil((wide ? Math.max(len, n + tail) : len + n + (n ? 8 : 0)) + 20),
      h = wide ? 46 : 29;
    const l = wide ? 21 : active ? 22 : 11;
    const candidates: Point[] = wide
      ? [
          [x - w / 2, y - h - l],
          [x + l, y - h / 2],
          [x - w - l, y - h / 2],
          [x - w / 2, y + l],
        ]
      : [
          [x + l, y - h / 2],
          [x - l - w, y - h / 2],
          [x - w / 2, y - l - h],
          [x - w / 2, y + l],
          [x + l, y - h - l],
          [x - l - w, y + l],
        ];
    const box = candidates.map(([left, top]) => ({ x: Math.round(left), y: Math.round(top), w, h, ...hit })).find(fits);
    if (!box && !active && !hit.buoy) return false;
    mark(c, x, y, active, hit.buoy);
    const center = { x: x - 11, y: y - 11, w: 22, h: 22, ...hit };
    busy.push(center);
    hits.push(center);
    if (!box) return true;
    busy.push(box);
    hits.push(box);
    const color = hit.buoy ? "#92efd5" : active ? orange : ice;
    if (wide)
      line(
        c,
        [
          [x, y],
          [clamp(x, box.x, box.x + w), clamp(y, box.y, box.y + h)],
        ],
        color,
      );
    c.save();
    c.beginPath();
    c.roundRect(box.x + 0.5, box.y + 0.5, w, h, 4);
    c.shadowColor = "#0008";
    c.shadowBlur = 6;
    c.fillStyle = paper;
    c.fill();
    c.shadowBlur = 0;
    c.strokeStyle = active ? orange : color + "85";
    c.stroke();
    c.textBaseline = "middle";
    c.textAlign = "left";
    c.fillStyle = wide ? color : "#f6fbff";
    c.font = head;
    c.fillText(name, box.x + 10, box.y + (wide ? 13 : 15));
    c.font = val;
    c.fillStyle = wide ? "#fff" : color;
    c.fillText(value, box.x + (wide ? 10 : len + 18), box.y + (wide ? 32 : 15));
    if (extra) {
      c.font = end;
      c.fillStyle = "#b9ccdb";
      c.fillText(extra, box.x + n + 17, box.y + 32);
    }
    c.restore();
    return true;
  }
  function note(x: number, y: number, t: string, color: string, size = 11) {
    c.font = "500 " + size + "px " + sans;
    const w = c.measureText(t).width + 6;
    const box = { x: x - w / 2, y: y - 7, w, h: 14 };
    if (!fits(box)) return false;
    text(c, x, y, t, color, c.font);
    busy.push(box);
    return true;
  }
  return { busy, hits, tag, note };
}
/** A local ground scale, measured near the centre of the chart. */
export function groundScale(view: Flat, imperial: boolean) {
  const metres = (111320 * Math.cos((latOf(view.y) * Math.PI) / 180)) / view.scale;
  const unit = imperial ? 1609.344 : 1000;
  const max = ((view.w < 600 ? 63 : 94) * metres) / unit;
  const pow = 10 ** Math.floor(Math.log10(max));
  const length = (max >= 5 * pow ? 5 : max >= 2 * pow ? 2 : 1) * pow;
  return {
    width: Math.round((length * unit) / metres),
    label: Number(length.toPrecision(2)) + (imperial ? " mi" : " km"),
  };
}
export function annotate(c: Pen, v: Flat, s: Scene, reserved: Hit[], atlas: Atlas | null, rough: boolean) {
  const a = layout(c, v, reserved);
  if (atlas) {
    if (!rough) background(c, v);
    geography(c, v, atlas, rough);
  }
  if (v.h > 355 && v.w > 355) {
    const scale = groundScale(v, s.unit === "ft");
    const x = Math.floor(v.w / 2 - scale.width / 2),
      y = v.h - 14;
    const match = free({ x: x - 6, y: y - 19, w: scale.width + 12, h: 24 }, a.busy);
    if (match) {
      c.save();
      c.shadowColor = "#000";
      c.shadowBlur = 4;
      c.fillStyle = "#ecf6ff";
      c.font = "500 10px " + mono;
      c.textAlign = "center";
      c.fillText(scale.label, x + scale.width / 2, y - 5);
      line(
        c,
        [
          [x, y - 4],
          [x, y],
          [x + scale.width, y],
          [x + scale.width, y - 4],
        ],
        "#d2e0e9",
      );
      a.busy.push({ x: x - 6, y: y - 19, w: scale.width + 12, h: 24 });
      c.restore();
    }
  }
  const wx = s.forecast;
  const isStorm = s.storm || s.paint.layer === "pressure";
  const isobars = wx && isStorm && s.paint.lines && !rough ? pressure(c, v, wx) : [];
  if (wx && isStorm && s.paint.lows) {
    for (const track of s.tracks) {
      storm(c, v, track, wx.lead, s.paint.spread);
      const low = track.find((p) => p.h === wx.lead);
      if (low) a.tag(v.ll(low.lon, low.lat), "L", Math.round(low.pressure) + " hPa", true, {});
    }
  }
  let count = 0;
  const limit = Math.max(3, Math.min(30, Math.round((v.w * v.h) / (isStorm ? 108000 : 53500))));
  for (const p of s.tags) {
    const active = p.id === s.place.id;
    if (!active && ((!s.paint.places && !p.buoy) || (p.buoy && !s.paint.buoys) || rough || count >= limit)) continue;
    if (a.tag(v.ll(p.lon, p.lat), p.name, p.reading, active, { id: p.id, buoy: p.buoy })) count++;
  }
  if (!rough && atlas)
    for (const town of atlas.towns) {
      if (town.minZoom > Math.log2((v.scale * 360) / 512) + 1.2) continue;
      const [x, y] = v.ll(...town.position);
      if (a.note(x, y, town.name, "#dae6ed", v.w < 520 ? 10 : 11)) ring(c, x, y + 9, 1.65, "#e7fbff", paper);
    }
  const labeled = new Set<number>();
  for (const {
    z,
    point: [x, y],
  } of isobars)
    if (!labeled.has(z) && a.note(x, y, String(z), "#ddeaf5", 10)) labeled.add(z);
  if (!rough && s.paint.places && v.scale < 440) {
    for (const [name, lon, lat, minScale] of waters) {
      if (v.scale < minScale) continue;
      const [x, y] = v.ll(lon, lat);
      a.note(x, y, name.toUpperCase(), "#afd2e6cd", v.w < 520 ? 10 : 11);
    }
  }
  return a;
}
export function anchors(c: Pen, v: Perspective, m: Terrain, s: Scene, reserved: Hit[]) {
  const a = layout(c, v, reserved);
  const order = m.water ? [0] : [s.level, ...[0, 1, 2].filter((k) => k !== s.level)];
  for (const i of order) {
    const [x, y] = (m.skiPins ?? m.at)[i].map((n) => n / 65535);
    const z = elevation(m, x, y);
    if (!m.water && v.hidden(x, y, z)) continue;
    const [value, height] = s.labels[i];
    a.tag(
      v.pt(x, y, z),
      m.water ? s.place.name : ["SUMMIT", "MID", "BASE"][i],
      value,
      i === s.level || !!m.water,
      { level: i },
      true,
      height,
    );
  }
  if (m.water && s.paint.buoys) {
    for (const p of s.tags) {
      if (!p.buoy) continue;
      const [x, y] = origin(m, p.lon, p.lat);
      if (x < 0 || y < 0 || x > 1 || y > 1 || elevation(m, x, y) > 0 || v.hidden(x, y, 0)) continue;
      a.tag(v.pt(x, y, 0), p.name, p.reading, false, { id: p.id, buoy: true });
    }
  }
  return a;
}

function feather(c: Pen, x: number, y: number, dx: number, dy: number, knots: number, barb: boolean) {
  c.save();
  c.translate(x, y);
  c.rotate(Math.atan2(dy, dx));
  if (knots < 2) {
    ring(c, 0, 0, 2, "#d9f3ff");
    c.restore();
    return;
  }
  const pts: Point[][] = [
    [
      [-11, 0],
      [11, 0],
    ],
  ];
  if (barb) {
    let speed = 5 * Math.round(knots / 5),
      p = -11;
    while (speed >= 50) {
      pts.push([
        [p, 0],
        [p - 5, -9],
        [p + 4, 0],
      ]);
      speed -= 50;
      p += 5;
    }
    while (speed >= 10) {
      pts.push([
        [p, 0],
        [p - 4, -8],
      ]);
      speed -= 10;
      p += 3.6;
    }
    if (speed)
      pts.push([
        [p, 0],
        [p - 2, -4],
      ]);
  } else
    pts.push([
      [5, -3],
      [11, 0],
      [5, 3],
    ]);
  c.lineCap = "round";
  c.lineJoin = "round";
  for (const lane of pts) line(c, lane, "#081d2acc", 3);
  for (const lane of pts) line(c, lane, barb ? "#d8eaf1e3" : "#def7ff", 1.25);
  c.restore();
}
export function vectors(c: Pen, v: Flat | Perspective, s: Scene, m: Terrain | null, busy: Hit[], stamp: number) {
  if (!s.forecast || !s.paint.winds || (!("from" in v) && !m)) return;
  if ("from" in v) {
    if (!s.storm && s.paint.layer !== "wind") return;
    const size = clamp(v.w / 11, 72, 102);
    for (let i = 0; i < v.w / size; i++)
      for (let j = 0; j < v.h / size; j++) {
        const x = size * (i + 0.5),
          y = size * (j + 0.48 + (i % 2) * 0.33);
        if (!free({ x: x - 15, y: y - 13, w: 30, h: 26 }, busy)) continue;
        const [lon, b] = v.from(x, y);
        const wx = sampleWeather(s.forecast, { lon, lat: latOf(b) });
        if (wx) feather(c, x, y, wx.u, -wx.v, wx.speed, true);
      }
    return;
  }
  if (!m || m.water) return;
  const wx = sampleWeather(s.forecast, s.place);
  if (!wx || wx.speed < 2) return;
  for (let j = 0; j < 5; j++)
    for (let i = 0; i < 5; i++) {
      const p = ((stamp * 0.000045 * Math.min(24, wx.speed) + i * 0.59 + j * 0.23) % 1) - 0.5;
      const dx = wx.u / (wx.speed * 0.514444),
        dy = -wx.v / (wx.speed * 0.514444);
      const a = 0.19 + i * 0.155 + dx * 0.108 * p,
        b = 0.19 + j * 0.155 + dy * 0.108 * p;
      const z = elevation(m, a, b) + m.span * 0.018;
      const [x, y] = v.pt(a, b, z);
      if (
        x < 8 ||
        x > v.w - 8 ||
        y < 10 ||
        y > v.h - 10 ||
        !free({ x: x - 13, y: y - 10, w: 26, h: 20 }, busy) ||
        v.hidden(a, b, z)
      )
        continue;
      const [x2, y2] = v.pt(a + dx * 0.01, b + dy * 0.01, z);
      c.globalAlpha = 0.25 + 0.68 * Math.sin((p + 0.5) * Math.PI);
      feather(c, x, y, x2 - x, y2 - y, wx.speed, false);
    }
  c.globalAlpha = 1;
}

export function rays(m: Terrain, spot: Place, t: SwellTrain | null) {
  if (!t || !m.water || t.tp <= 0 || t.hs <= 0 || !Number.isFinite(t.tp + t.hs + t.dp)) return null;
  return traceRays(m.water, spot.lat, spot.lon, t.dp, t.tp, t.hs, {
    rays: 33,
    startKm: 5.7,
    stepM: 65,
    spanM: 6500,
    runKm: 10,
  });
}
export function wavefronts(c: Pen, v: Perspective, m: Terrain, field: RayField, t: SwellTrain, stamp: number) {
  // Time between displayed contours is a whole number of wave periods.
  const spacing = t.tp * Math.ceil(25 / t.tp);
  const crests = crestsAt(field, (stamp * 0.009) % spacing, spacing);
  c.lineJoin = "round";
  for (const crest of crests) {
    let points: Point[] = [];
    let prev: Point | undefined;
    const paint = () => {
      line(c, points, "#072c4570", 2.5);
      line(c, points, "#a7f3fcbd", 1.1);
      points = [];
    };
    for (const p of crest.points) {
      const [u, w] = origin(m, ...p);
      if (u < 0.04 || u > 0.96 || w < 0.04 || w > 0.96 || elevation(m, u, w) > -0.35) {
        paint();
        prev = undefined;
        continue;
      }
      const pt = v.pt(u, w, 0);
      if (prev && Math.hypot(pt[0] - prev[0], pt[1] - prev[1]) > v.scale * 0.048) paint();
      points.push(pt);
      prev = pt;
    }
    paint();
  }
}
