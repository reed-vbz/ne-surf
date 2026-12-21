import { useLayoutEffect, useEffect, useRef, useState, useMemo } from "react";
import { portrait } from "./gestures";
import { useMapTouch } from "./useMapTouch";
import { north } from "./model";
import { paint, ramp, type Layer, type View } from "./field";
import type { Place } from "../feed/model";
import type { WeatherPlanes } from "@/lib/weatherGrid";
import type { Unit } from "@/lib/units";
import Icon from "../feed/Icon";

import SnowOverlay, { type SnowRequest } from "./SnowOverlay";
import boundaries from "./boundaries.json";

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

function home(p: Place) {
  return { x: p.lon, y: north(p.lat), zoom: 1 };
}
function markers(places: Place[], view: View, expanded: boolean) {
  const { x, y, scale, w, h } = view;
  const result: Array<{ p: Place; left: number; top: number; flip: boolean }> = [];
  const blocked: Array<[number, number, number]> = [];
  // In the expanded layout the player floats over the map. Reserve the
  // legend and zoom rail above it, including the phone safe area. Keep
  // the short landscape player on the left (see storm.css).
  const docked = expanded && h > 530;
  const footer = docked ? (w < 900 ? 180 : 145) : 0;
  for (const p of places) {
    const left = w / 2 + (p.lon - x) * scale,
      top = h / 2 + (y - north(p.lat)) * scale;
    if (top < (w > 700 ? 98 : 85) || top > h - 54 || left < 18 || left > w - 18) continue;
    const nearRail = top > h - footer - 187 || top < 144;
    const flip = left > w - 133 || (expanded && nearRail && left > w - 196 && left >= 136);
    const l = left - (flip ? 126 : 14),
      r = l + 140;
    if (docked && top > h - footer - 26 && l < w / 2 + 224 && r > w / 2 - 224) continue;
    if (expanded && !docked && top > h - 160 && l < 320) continue;
    const rail = r > w - 70 && nearRail;
    const legend = top > h - footer - 110 && l < 274;
    if ((expanded || p !== places[0]) && (rail || legend)) continue;
    if (blocked.some(([a, b, c]) => a < r && b > l && Math.abs(c - top) < 50)) continue;
    blocked.push([l, r, top]);
    result.push({ p, left, top, flip });
    if (result.length >= Math.max(5, Math.min(14, Math.ceil((w * h) / 56000)))) break;
  }
  return result;
}

export default function StormMap({
  playing,
  layer,
  show,
  snow,
  settings,
  expand,
  hidden,
  togglePanel,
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
  layer: Layer | "Snow";
  show: (l: Layer | "Snow") => void;
  snow: SnowRequest;
  settings: { pins: boolean; flow: boolean; borders: boolean };
  expand: () => void;
  hidden: boolean;
  togglePanel: () => void;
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
  const [clip, setClip] = useState<{ open: number; closed: number } | null>(null);
  const [cam, setCam] = useState(() => home(place));

  const baseScale = Math.max(20, Math.min(size.w / 6.4, size.h / 8.7));
  const { moving, zoom, handlers } = useMapTouch(setCam, baseScale, hidden, togglePanel);
  const [tiles, setTiles] = useState<HTMLImageElement[]>([]);
  useEffect(() => {
    const el = ref.current!;
    const container = el.parentElement!;
    const summary = container.querySelector<HTMLElement>(".storm-summary")!;
    const panel = container.querySelector<HTMLElement>(".storm-panel")!;
    const fold = container.querySelector<HTMLElement>(".storm-fold")!;
    const player = container.querySelector<HTMLElement>(".storm-player")!;
    const phone = matchMedia(portrait);
    // In portrait the sheet reveals a single centered map. Only the clip
    // changes while pulling, so we never resample snow for a drag frame.
    const measure = () => {
      const w = el.clientWidth;
      const h = phone.matches ? container.clientHeight : el.clientHeight;
      resize((old) => old.w === w && old.h === h ? old : { w, h });
      if (!phone.matches) {
        setClip(null);
        return;
      }
      container.style.setProperty("--storm-height", h + "px");
      container.style.setProperty("--player-height", player.offsetHeight + "px");
      const reportHeight = summary.offsetHeight;
      container.style.setProperty("--summary-height", reportHeight + "px");
      const open = h - (panel.offsetHeight - fold.offsetHeight);
      setClip({ open, closed: open - reportHeight });
    };
    const observer = new ResizeObserver(measure);
    const watch = () => {
      observer.disconnect();
      for (const node of phone.matches ? [container, summary, player] : [el]) observer.observe(node);
      measure();
    };
    watch();
    phone.addEventListener("change", watch);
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
      phone.removeEventListener("change", watch);
      live = false;
    };
  }, []);
  const view = useMemo(() => ({ ...size, ...cam, scale: baseScale * cam.zoom }), [size, cam, baseScale]);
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
    return places
      .filter((p) => layer !== "Snow" || p.id === place.id || !p.spot)
      .sort((a, b) => rank(a) - rank(b));
  }, [place, places, stars, layer]);
  const pins = useMemo(() => {
    const candidates = settings.pins ? ranked : [place];
    if (!clip) return markers(candidates, view, hidden);
    // Only place labels inside the revealed part of the canvas. The playback
    // controls are outside that area in portrait, even with the report folded.
    const visible = hidden ? clip.open : clip.closed;
    const offset = (view.h - visible) / 2;
    return markers(candidates, { ...view, h: visible }, false)
      .map((pin) => ({ ...pin, top: pin.top + offset }));
  }, [ranked, place, view, settings.pins, hidden, clip]);
  const borders = useMemo(() => new Path2D(boundaries.outlines), []);
  useEffect(() => {
    if (!w || !h) return;
    const canvas = base.current!,
      ctx = canvas.getContext("2d");
    if (!ctx) return;
    const dpr = Math.min(window.devicePixelRatio, 2, Math.sqrt(3000000 / (w * h)));
    if (canvas.width !== Math.floor(w * dpr)) canvas.width = w * dpr;
    if (canvas.height !== Math.floor(h * dpr)) canvas.height = h * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalCompositeOperation = "source-over";
    ctx.clearRect(0, 0, w, h);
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
      ctx.globalAlpha = relief ? 0.76 : 1;
      ctx.drawImage(coast, left(-80), top(north(52)), 24 * scale, (4787.7 / 240) * scale);
    }
    ctx.globalAlpha = 1;
    ctx.strokeStyle = "#b7daf524";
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
  useLayoutEffect(() => {
    const canvas = field.current!,
      ctx = canvas.getContext("2d");
    if (!ctx || !w || !h) return;
    const dpr = Math.min(window.devicePixelRatio, 2, Math.sqrt(2400000 / (w * h)));
    if (canvas.width !== Math.floor(w * dpr)) canvas.width = w * dpr;
    if (canvas.height !== Math.floor(h * dpr)) canvas.height = h * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalCompositeOperation = "source-over";
    ctx.clearRect(0, 0, w, h);
    const paths =
      planes && layer !== "Snow" ? paint(ctx, view, planes, layer, settings.flow && !moving, moving) : null;
    if (settings.borders) {
      ctx.save();
      ctx.translate(w / 2 - x * scale, h / 2 + y * scale);
      ctx.scale(scale, scale);
      ctx.lineWidth = 2.2 / scale;
      ctx.strokeStyle = "#05111e8c";
      ctx.stroke(borders);
      ctx.lineWidth = 0.88 / scale;
      ctx.strokeStyle = "#ccedffad";
      ctx.stroke(borders);
      ctx.restore();
    }
    if (!paths || !settings.flow) return;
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
      if (t - last >= 40 && fx && paths) {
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
  }, [view, w, h, planes, layer, moving, playing, settings.flow, settings.borders, borders, scale, x, y]);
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
      <div className="storm-globe" {...handlers}>
        <canvas ref={base} />
        {layer === "Snow" && <SnowOverlay view={view} request={snow} unit={unit} />}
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
              {p.name
                .replace(/^Mount /, "Mt ")
                .replace(
                  / (Mountain Resort|Mountain Ski Center|Ski Area|Resort|Mountain|Beach|Rivermouth)$/,
                  "",
                )}
              <b>{read(p)}</b>
            </span>
          </button>
        ))}
      </div>
      <div className="storm-layers">
        {(["Wind", "Temperature", "Snow"] as const).map((l) => (
          <button key={l} aria-label={l} onClick={() => show(l)} aria-pressed={layer === l}>
            <Icon name={l === "Wind" ? "wind" : l === "Snow" ? "Snow" : "thermo"} />
            {l === "Temperature" ? "Temp" : l}
          </button>
        ))}
      </div>
      <div className="storm-tools">
        <button aria-label="Map overlays" onClick={expand}>
          <Icon name="layers" />
        </button>
        <button
          aria-label={hidden ? "Show forecast panel" : "Expand map"}
          aria-pressed={hidden}
          onClick={togglePanel}
        >
          <Icon name="expand" />
        </button>
      </div>
      <div className="storm-zoom">
        <button aria-label="Zoom in" onClick={() => zoom(1.4)} disabled={cam.zoom >= 12}>
          +
        </button>
        <button aria-label="Zoom out" onClick={() => zoom(1 / 1.4)} disabled={cam.zoom <= 0.7}>
          −
        </button>
        <button aria-label="Recenter" onClick={reset}>
          <Icon name="target" />
        </button>
      </div>
      {layer !== "Snow" && (
        <div className="storm-key">
          {planes ? (
            <>
              <strong>
                {layer === "Wind" ? "Wind · kt" : "Temperature · " + (unit === "m" ? "°C" : "°F")}
              </strong>
              <div style={{ background: ramp(layer) }} />
              <span>
                {layer === "Wind"
                  ? "0       16       32       48+"
                  : unit === "m"
                    ? "−23          0            21"
                    : "−10         32            70"}
              </span>
            </>
          ) : loading ? (
            "Loading forecast…"
          ) : (
            <button onClick={retry}>Weather unavailable · Retry</button>
          )}
        </div>
      )}
      <small className="storm-credit">
        © OSM · AWS · NOAA · Open-Meteo {layer === "Snow" ? " · New snow" : planes && " · " + stamp}
      </small>
    </div>
  );
}
