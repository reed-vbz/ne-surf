import { memo, useEffect, useRef } from "react";
import type { Place } from "./model";
import { openStorm } from "@/lib/stormLink";
import Icon from "./Icon";
import { relief } from "@/lib/atlasRelief";
import { shortMountainName } from "@/lib/mountainLabel";
import towns from "@/public/data/terrain/towns.json";

// Web Mercator, at 240 drawing units per degree of longitude. basin.svg is
// simplified from the same coastline, borders and bathymetry as the big map.
const mercator = (lat: number) => (180 / Math.PI) * Math.asinh(Math.tan((lat * Math.PI) / 180));
const origin = mercator(52);
const project = (lon: number, lat: number) => [(lon + 80) * 240, (origin - mercator(lat)) * 240] as const;
const W = 420,
  H = 260;
const locations = towns.map((t) => ({ name: t.name, xy: project(t.position[0], t.position[1]) }));

// Sample a few low-zoom elevation tiles after first paint. No MapLibre or
// WebGL instance until the user actually opens the interactive map.
function Relief({ x, y }: { x: number; y: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = canvas.current,
      ctx = c?.getContext("2d");
    if (!c || !ctx) return;
    ctx.clearRect(0, 0, c.width, c.height);
    const n = 256,
      span = (360 * 240) / n;
    const sx = (x - W / 2 + 100 * 240) / span,
      sy = (y - H / 2 + (180 - origin) * 240) / span;
    let live = true;
    const paint = (tile: HTMLImageElement, i: number, j: number) => {
      if (!live) return;
      const tmp = document.createElement("canvas");
      tmp.width = tmp.height = 256;
      const p = tmp.getContext("2d");
      if (!p) return;
      p.drawImage(tile, 0, 0);
      const pixels = p.getImageData(0, 0, 256, 256),
        d = pixels.data;
      const height = (k: number) => d[k] * 256 + d[k + 1] - 32768;
      for (let k = 0; k < d.length; k += 4) {
        const h = height(k);
        if (h <= 0) {
          d[k] = 12;
          d[k + 1] = 31;
          d[k + 2] = 46;
          continue;
        }
        const east = k % 1024 === 1020 ? h : height(k + 4);
        const south = k >= d.length - 1024 ? h : height(k + 1024);
        const slope = (east - h) * 0.55 + (south - h) * 0.39;
        const v = Math.min(84, Math.max(8, 30 + h * 0.023 + slope));
        d[k] = v;
        d[k + 1] = v + 9;
        d[k + 2] = v + 13;
      }
      p.putImageData(pixels, 0, 0);
      ctx.drawImage(tmp, (i - sx) * span * 2, (j - sy) * span * 2, span * 2 + 1, span * 2 + 1);
    };
    const tiles = () => {
      for (let j = Math.floor(sy); j <= Math.floor(sy + H / span); j++)
        for (let i = Math.floor(sx); i <= Math.floor(sx + W / span); i++) {
          const tile = new Image();
          tile.crossOrigin = "anonymous";
          tile.decoding = "async";
          tile.fetchPriority = "low";
          tile.onload = () => paint(tile, i, j);
          tile.src = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/8/" + i + "/" + j + ".png";
        }
    };
    const px = sx * 256 - relief.x, py = sy * 256 - relief.y;
    const width = W * 256 / span, height = H * 256 / span;
    const local = px >= 0 && py >= 0 && px + width <= relief.w && py + height <= relief.h;
    const id = setTimeout(() => {
      if (!local) return tiles();
      const img = new Image();
      img.decoding = "async";
      img.onload = () => { if (live) ctx.drawImage(img, px, py, width, height, 0, 0, c.width, c.height); };
      img.onerror = () => { if (live) tiles(); };
      img.src = relief.url;
    }, local ? 0 : 180);
    return () => {
      live = false;
      clearTimeout(id);
    };
  }, [x, y]);
  return <canvas width={W * 2} height={H * 2} ref={canvas} />;
}
export const PositionMap = memo(function PositionMap({ place, places }: { place: Place; places: Place[] }) {
  const [x, y] = project(place.lon, place.lat);
  const dots = places
    .filter((l) => l.id !== place.id && Boolean(l.spot) === Boolean(place.spot))
    .map((l) => [...project(l.lon, l.lat), l.name] as const)
    .filter(([u, v]) => Math.abs(u - x) < W / 2 && Math.abs(v - y) < H / 2 && Math.hypot(u - x, v - y) > 16);
  const labels = locations.filter(
    ({ xy: [u, v] }) =>
      Math.abs(u - x) < 114 &&
      Math.abs(v - y) < 61 &&
      (Math.abs(v - y) > 29 || Math.abs(u - x) > 92),
  );
  // Place a few nearby names clear of the reticle and one another.
  const nearby: { name: string; x: number; y: number; left: boolean }[] = [];
  for (const [u, v, name] of dots) {
    const left = u > x;
    const width = 6 + name.length * 5;
    const mid = u + (left ? -1 : 1) * width / 2;
    if (Math.abs(v - y) > 58 || Math.abs(mid - x) + width / 2 > 110) continue;
    if (Math.abs(mid - x) < 43 + width / 2 && v > y - 45) continue;
    if (nearby.some((l) => Math.abs(l.y - v) < 17)) continue;
    if (labels.some(({ xy }) => Math.abs(xy[1] - v) < 15)) continue;
    if (dots.some(([a, b]) => a !== u && Math.abs(a - mid) < width / 2 && Math.abs(b - v) < 7)) continue;
    nearby.push({ name, x: u, y: v, left });
    if (nearby.length === 3) break;
  }
  return (
    <div className="cartography" aria-hidden="true">
      <Relief x={x} y={y} />
      <svg viewBox={[x - W / 2, y - H / 2, W, H].join(" ")} preserveAspectRatio="xMidYMid slice">
        <image href="/atlas/basin.svg" x={0} y={0} width={5760} height={4787.7} />
        <defs>
          <pattern id="grid" width="60" height="60" patternUnits="userSpaceOnUse">
            <path d="M0 60V0H60" fill="none" stroke="#cadceb" strokeOpacity=".18" />
            <path d="M0 3V0H3" fill="none" stroke="#a6cbde" strokeOpacity=".54" />
          </pattern>
        </defs>
        <rect x={x - 210} y={y - 130} width="420" height="260" fill="url(#grid)" />
        {labels.map(({ xy: [u, v], name }) => (
          <g key={name}>
            <circle cx={u} cy={v} r="2" fill="#aabac8" />
            <text x={u + (u > x + 65 ? -6 : 6)} y={v + 3.5} textAnchor={u > x + 65 ? "end" : "start"}>
              {name}
            </text>
          </g>
        ))}
        {nearby.map((l) => (
          <text key={l.name} x={l.x + (l.left ? -6 : 6)} y={l.y + 3} textAnchor={l.left ? "end" : "start"}>
            {l.name}
          </text>
        ))}
        {dots.map(([u, v], i) => (
          <circle key={i} cx={u} cy={v} r="3.1" stroke="#152737" strokeWidth="1.6" fill="#8ed0f0" />
        ))}
        <g transform={"translate(" + x + " " + y + ")"}>
          <circle r="38" fill="none" stroke="#ff9668" strokeOpacity=".57" strokeDasharray="2 4" />
          <circle r="16" fill="#ff874633" stroke="#ff9861" strokeWidth=".9" />
          <path d="M-25 0h15M10 0h15M0 -25v15M0 10v15" stroke="#ff9e65" />
          <circle r="5" fill="#ff8847" stroke="#fff1da" strokeWidth="1.5" />
        </g>
      </svg>
    </div>
  );
});
export default function MapInset({
  pendingId,
  place,
  places,
  showMap,
  time,
  warmMap,
  label,
}: {
  place: Place;
  places: Place[];
  showMap: () => void;
  time: number;
  warmMap: () => void;
  label: string;
  pendingId?: string;
}) {
  return (
    <section className="region paper">
      {!pendingId && <button className="miniMap" onPointerEnter={warmMap} onFocus={warmMap} onPointerDown={warmMap} onClick={showMap} aria-label={"Explore map layers at " + place.name}>
        <PositionMap place={place} places={places} />
        <span className="miniHeading">
          <Icon name="map" />
          {label}
        </span>
        <span className="north">
          N
          <svg viewBox="0 0 16 18">
            <path d="M8 1L15 17L8 13L1 17Z" fill="currentColor" />
            <path d="M8 1V13L15 17Z" fill="#728794" />
          </svg>
        </span>
        <span className="miniLabel" title={place.name}>{place.mountain ? shortMountainName(place.name) : place.name}</span>
        <span className="expand">
          Open map <Icon name="expand" />
        </span>
        <span className="miniCredit">© OSM · NOAA · AWS</span>
      </button>}
      <button className="storm-entry" onClick={() => openStorm(pendingId ?? place.id, time)}><Icon name="wind" />Storm Mode</button>
    </section>
  );
}
