import { useEffect, useRef, useState, useMemo } from "react";
import { north } from "./model";
import { paint, ramp, type Layer, type View } from "./field";
import type { Place } from "../feed/model";
import type { WeatherPlanes } from "@/lib/useWeather";
import type { Unit } from "@/lib/units";
import Icon from "../feed/Icon";

const important = [
  "cannon-mountain-nh",
  "rye-rocks-nh",
  "sugarloaf-me",
  "killington-resort-vt",
  "jay-peak-resort-vt",
  "misquamicut-ri",
  "whiteface-mountain-ski-center-ny",
  "sunday-river-me",
  "nauset-beach-ma",
  "popham-me",
  "nobadeer-ma",
  "good-harbor-ma",
];
const bounded = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
function home(p: Place) {
  return { x: p.lon, y: north(p.lat), zoom: 1 };
}
function markers(places: Place[], view: View) {
  const { x, y, scale, w, h } = view;
  const result: Array<{ p: Place; left: number; top: number; flip: boolean }> = [];
  const blocked: Array<[number, number, number]> = [];
  for (const p of places) {
    const left = w / 2 + (p.lon - x) * scale,
      top = h / 2 + (y - north(p.lat)) * scale;
    if (top < 81 || top > h - 54 || left < 18 || left > w - 18) continue;
    const flip = left > w - 133;
    const l = left - (flip ? 126 : 14),
      r = l + 140;
    if (p !== places[0] && ((r > w - 54 && top > h - 187) || (top > h - 93 && l < 210))) continue;
    if (blocked.some(([a, b, c]) => a < r && b > l && Math.abs(c - top) < 50)) continue;
    blocked.push([l, r, top]);
    result.push({ p, left, top, flip });
    if (result.length >= Math.max(5, Math.min(14, Math.ceil((w * h) / 56000)))) break;
  }
  return result;
}

export default function StormMap({
  playing,
  places,
  place,
  stars,
  choose,
  read,
  unit,
  planes,
  loading,
  retry,
  stamp,
}: {
  playing: boolean;
  places: Place[];
  place: Place;
  stars: string[];
  choose: (p: Place) => void;
  read: (p: Place) => string;
  unit: Unit;
  planes?: WeatherPlanes | null;
  loading: boolean;
  retry: () => void;
  stamp: string;
}) {
  const ref = useRef<HTMLDivElement>(null),
    base = useRef<HTMLCanvasElement>(null),
    field = useRef<HTMLCanvasElement>(null),
    motion = useRef<HTMLCanvasElement>(null);
  const [size, resize] = useState({ w: 0, h: 0 });
  const [cam, setCam] = useState(() => home(place));
  const [layer, show] = useState<Layer>("Wind");
  const [tiles, setTiles] = useState<HTMLImageElement[]>([]);
  useEffect(() => {
    const el = ref.current!;
    const observer = new ResizeObserver(([e]) => resize({ w: e.contentRect.width, h: e.contentRect.height }));
    observer.observe(el);
    let live = true;
    for (const url of ["/atlas/storm-relief.webp", "/atlas/basin.svg"]) {
      const image = new Image();
      image.onload = () => {
        if (live) setTiles((old) => [...old, image]);
      };
      image.src = url;
    }
    return () => {
      observer.disconnect();
      live = false;
    };
  }, []);
  const view = useMemo(
    () => ({ ...size, ...cam, scale: Math.max(20, Math.min(size.w / 6.4, size.h / 8.7)) * cam.zoom }),
    [size, cam],
  );
  const { x, y, w, h, scale } = view;
  const ranked = useMemo(() => {
    const rank = (p: Place) =>
      p.id === place.id
        ? -3
        : stars.includes(p.id)
          ? -2
          : important.includes(p.id)
            ? -1 + important.indexOf(p.id) / 20
            : p.spot || p.mountain?.curated
              ? 0
              : 1;
    return [...places].sort((a, b) => rank(a) - rank(b));
  }, [place, places, stars]);
  const pins = useMemo(() => markers(ranked, view), [ranked, view]);
  useEffect(() => {
    if (!w || !h) return;
    const canvas = base.current!,
      ctx = canvas.getContext("2d");
    if (!ctx) return;
    const dpr = Math.min(window.devicePixelRatio, 2, Math.sqrt(3000000 / (w * h)));
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    ctx.scale(dpr, dpr);
    const left = (lon: number) => w / 2 + (lon - x) * scale,
      top = (n: number) => h / 2 + (y - n) * scale;
    const relief = tiles.find((i) => i.src.endsWith("webp")),
      coast = tiles.find((i) => i.src.endsWith("svg"));
    if (relief)
      ctx.drawImage(
        relief,
        left((36 * 360) / 128 - 180),
        top(180 - (43 * 360) / 128),
        ((6 * 360) / 128) * scale,
        ((7 * 360) / 128) * scale,
      );
    if (coast) {
      ctx.globalCompositeOperation = relief ? "screen" : "source-over";
      ctx.globalAlpha = relief ? 0.62 : 1;
      ctx.drawImage(coast, left(-80), top(north(52)), 24 * scale, (4787.7 / 240) * scale);
    }
    ctx.globalAlpha = 1;
    ctx.strokeStyle = "#aacce523";
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    const step = scale > 150 ? 0.5 : scale < 60 ? 2 : 1;
    for (let a = -80; a <= -53; a += step) {
      ctx.moveTo(left(a), 0);
      ctx.lineTo(left(a), h);
    }
    for (let a = 34; a <= 52; a += step) {
      ctx.moveTo(0, top(north(a)));
      ctx.lineTo(w, top(north(a)));
    }
    ctx.stroke();
  }, [x, y, w, h, scale, tiles]);
  useEffect(() => {
    const canvas = field.current!,
      ctx = canvas.getContext("2d");
    if (!ctx || !w || !h) return;
    const dpr = Math.min(window.devicePixelRatio, 2, Math.sqrt(2400000 / (w * h)));
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    ctx.scale(dpr, dpr);
    if (!planes) return;
    const paths = paint(ctx, view, planes, layer);
    if (!playing || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const overlay = motion.current!,
      fx = overlay.getContext("2d");
    if (!fx) return;
    // Only playback schedules frames. The field and projection stay cached.
    overlay.width = w;
    overlay.height = h;
    fx.strokeStyle = "rgba(245,253,255,.72)";
    fx.lineWidth = 1.3;
    fx.lineCap = "round";
    fx.setLineDash([3, 36]);
    let last = 0,
      id = 0;
    function draw(t: number) {
      if (t - last >= 40 && fx) {
        fx.clearRect(0, 0, w, h);
        fx.lineDashOffset = -(t / 38) % 39;
        fx.stroke(paths);
        last = t;
      }
      id = requestAnimationFrame(draw);
    }
    id = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(id);
      fx.clearRect(0, 0, w, h);
    };
  }, [view, w, h, planes, layer, playing]);
  const touches = useRef(new Map<number, [number, number]>());
  const suppress = useRef(false);
  const origin = useRef([0, 0]);
  const zoom = (f: number) => setCam((c) => ({ ...c, zoom: bounded(c.zoom * f, 0.7, 5) }));
  function reset() {
    setCam({ ...home(place), x: place.lon, y: north(place.lat) });
  }
  const [focused, focus] = useState(place.id);
  if (focused !== place.id) {
    focus(place.id);
    setCam({ ...cam, x: place.lon, y: north(place.lat) });
  }
  return (
    <div className="storm-map" ref={ref}>
      <div
        className="storm-globe"
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          const pts = touches.current;
          if (!pts.size) {
            suppress.current = false;
            origin.current = [e.clientX, e.clientY];
          }
          pts.set(e.pointerId, [e.clientX, e.clientY]);
          (e.target as Element).setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          const pts = touches.current,
            old = pts.get(e.pointerId);
          if (!old) return;
          if (pts.size > 1 || Math.hypot(e.clientX - origin.current[0], e.clientY - origin.current[1]) > 5)
            suppress.current = true;
          if (!suppress.current) return;
          const other = [...pts].find(([id]) => id !== e.pointerId)?.[1];
          const dx = e.clientX - old[0],
            dy = e.clientY - old[1];
          pts.set(e.pointerId, [e.clientX, e.clientY]);
          if (other)
            zoom(
              Math.hypot(e.clientX - other[0], e.clientY - other[1]) /
                Math.max(1, Math.hypot(old[0] - other[0], old[1] - other[1])),
            );
          else
            setCam((c) => ({
              ...c,
              x: bounded(c.x - dx / scale, -78, -55),
              y: bounded(c.y + dy / scale, north(35), north(50)),
            }));
        }}
        onPointerUp={(e) => touches.current.delete(e.pointerId)}
        onPointerCancel={(e) => touches.current.delete(e.pointerId)}
        onClickCapture={(e) => {
          if (suppress.current && e.detail) {
            e.stopPropagation();
            suppress.current = false;
          }
        }}
      >
        <canvas ref={base} />
        <canvas ref={field} />
        {playing && <canvas ref={motion} />}
        {pins.map(({ p, left, top, flip }) => (
          <button
            key={p.id}
            aria-label={p.name + " " + read(p)}
            aria-pressed={place.id === p.id}
            className={"storm-pin" + (flip ? " flip" : "")}
            style={{ left, top }}
            onClick={() => choose(p)}
          >
            <i>
              <Icon name={p.spot ? "Surf" : "peak"} />
            </i>
            <span>
              {p.name.replace(
                / (Mountain Resort|Mountain Ski Center|Ski Area|Resort|Mountain|Beach|Rivermouth)$/,
                "",
              )}
              <b>{read(p)}</b>
            </span>
          </button>
        ))}
      </div>
      <div className="storm-layers">
        {(["Wind", "Temperature"] as const).map((l) => (
          <button key={l} onClick={() => show(l)} aria-pressed={layer === l}>
            <Icon name={l === "Wind" ? "wind" : "thermo"} />
            {l}
          </button>
        ))}
      </div>
      <div className="storm-zoom">
        <button aria-label="Zoom in" onClick={() => zoom(1.4)} disabled={cam.zoom >= 5}>
          +
        </button>
        <button aria-label="Zoom out" onClick={() => zoom(1 / 1.4)} disabled={cam.zoom <= 0.7}>
          −
        </button>
        <button aria-label="Recenter" onClick={reset}>
          <Icon name="target" />
        </button>
      </div>
      <div className="storm-key">
        {planes ? (
          <>
            <div style={{ background: ramp(layer) }} />
            <span>
              {layer === "Wind"
                ? "0       16       32      48 kt"
                : unit === "m"
                  ? "−23       0        21°C"
                  : "−10       32        70°F"}
            </span>
          </>
        ) : loading ? (
          "Loading forecast…"
        ) : (
          <button onClick={retry}>Weather unavailable · Retry</button>
        )}
      </div>
      <small className="storm-credit">© OSM · AWS · NOAA · Open-Meteo {planes && " · " + stamp}</small>
    </div>
  );
}
