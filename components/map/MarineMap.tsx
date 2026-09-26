"use client";
/** Terrain basemap plus a standalone deck canvas with a shared ocean mask.
 * Depth, wavefronts and particle fragments are clipped by the published ocean polygon.
 * The ribbon follows the polygon boundary; pins sit above the deck canvas.
 */
import { Map as MLMap, Marker, setWorkerUrl, type LngLatBoundsLike, type StyleSpecification } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import "./map.css";
import { useSwellChart } from "@/lib/useSwellChart";
import { packetCrests, DISPLAY_SPEED } from "@/lib/swellChart";
import { terrainLayers } from "./TerrainLayers";
import { TERRAIN_CREDIT } from "@/lib/basemaps";
import { MapboxOverlay } from "@deck.gl/mapbox";
import { BitmapLayer, GeoJsonLayer, PathLayer, ScatterplotLayer, TextLayer } from "@deck.gl/layers";
import { TripsLayer } from "@deck.gl/geo-layers";
import RollingWavefrontsLayer from "./RollingWavefrontsLayer";
import type { Wavefield } from "@/lib/wavefield";
import { CollisionFilterExtension, MaskExtension } from "@deck.gl/extensions";
import type { FeatureCollection } from "geojson";
import type { Color, Layer } from "@deck.gl/core";
import { useEffect, useRef, useState } from "react";
import { ramp, ribbonColor, windAlignment, windTier, TIER, type Tier } from "@/lib/colors";
import { OCEAN_BBOX, REGION_BBOX, REGION_ID, depthAt, inGrid, type DepthGrid, type RibbonFeature } from "@/lib/region";
import { isLand } from "@/lib/overlays";
import { phaseSpeed } from "@/lib/refraction";
import type { FlowField, Streamline } from "@/lib/streamlines";
import { integrateStreamlines } from "@/lib/streamlines";

export interface MapSpot { id: string; name: string; state: string; lat: number; lon: number; tier: Tier; score: number; face_ft: number; tp: number | null; dp: number | null; hs_m: number; windKts: number | null; windFrom: number | null; callout?: string }
export interface MapBuoy { id: string; lat: number; lon: number; ok: boolean; label: string }
interface ShorePath { geometry: { coordinates: [number, number][] }; properties: { normals: number[] } }
interface DepthContour { geometry: { coordinates: [number, number][] }; properties: { depth_m: number; major: boolean; label: [number, number] | null } }
export type MapHover = { kind: "spot"; spot: MapSpot; x: number; y: number; ribbonAngle: number | null; ribbonTier: string | null } | { kind: "buoy"; buoy: MapBuoy; x: number; y: number };
interface Props {
  forecastTime?: string | null; forecastBase?: string; forecastCycle?:string|null;
  spots: MapSpot[]; buoys: MapBuoy[]; wind: FlowField | null; windSea: FlowField | null; swell: FlowField | null; wavefield: Wavefield | null; depth: DepthGrid | null; ribbon: RibbonFeature[];
  onHover: (h: MapHover | null) => void; selectedId: string | null; onSelect: (id: string | null) => void; flyTo: { lon: number; lat: number; key: number } | null; drawerOpen: boolean; onOverview: () => void;
}

const B = REGION_BBOX;
const O = OCEAN_BBOX;
const BOUNDS: LngLatBoundsLike = [[-74.5, 40], [-63.5, 45.5]];
const FIT = { padding: { top: 120, bottom: 64, left: 8, right: 8 } };
const maskExtension = new MaskExtension();
const contourCollision = new CollisionFilterExtension();
const oceanClip = { extensions: [maskExtension], maskId: "ocean-mask", maskByInstance: false };
const LAND = "#e6ebe1";
const STYLE: StyleSpecification = {
  version: 8, glyphs: "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf",
  sources: {
    region: { type: "vector", tiles: [`${typeof window !== "undefined" ? window.location.origin : ""}/tiles/${REGION_ID}/{z}/{x}/{y}.pbf`], minzoom: 8, maxzoom: 13, bounds: [B.west, B.south, B.east, B.north] },
    dem: { type: "raster-dem", tiles: [`${typeof window !== "undefined" ? window.location.origin : ""}/tiles/${REGION_ID}-dem/{z}/{x}/{y}.png`], tileSize: 256, encoding: "mapbox", minzoom: 8, maxzoom: 13, bounds: [B.west, B.south, B.east, B.north] },
  },

  layers: [
    { id: "bg", type: "background", paint: { "background-color": "#142c3b" } },
    // L0 — ocean floor: data-driven on the isobath polygon's min_depth
    { id: "bathy", type: "fill", source: "region", "source-layer": "bathy", paint: {
      "fill-color": ["interpolate", ["linear"], ["get", "min_depth"], 0, "#387477", 2, "#2E666F", 5, "#235665", 10, "#1A4659", 20, "#13384C", 40, "#102C40", 80, "#0D2234", 150, "#091725"],
      "fill-opacity": 0, "fill-antialias": false } },
    { id: "bathy-edge", type: "line", source: "region", "source-layer": "bathy", paint: { "line-color": "#00E5FF", "line-opacity": 0, "line-width": 0.6 } },
    { id: "hillshade", type: "hillshade", source: "dem", paint: { "hillshade-exaggeration": 0.20, "hillshade-shadow-color": "#03101d", "hillshade-highlight-color": "#bff4ff", "hillshade-accent-color": "#00E5FF", "hillshade-illumination-direction": 320 } },
    { id: "deck-anchor", type: "background", paint: { "background-opacity": 0 } },   // L1 + L2 (deck.gl) interleave before this
    // Terrain land stays visible. Only the shared wind ribbon strokes the coast.
    { id: "land-fill", type: "fill", source: "region", "source-layer": "land", paint: { "fill-color": LAND, "fill-opacity": 0, "fill-antialias": true } },
    { id: "deck-top", type: "background", paint: { "background-opacity": 0 } },      // L4 deck layers interleave before this
  ],
};
setWorkerUrl("/vendor/maplibre/maplibre-gl-worker.mjs");

const pin = (tier: Tier, state: string) => `<svg width="22" height="28" viewBox="0 0 22 28"><path d="M11 0 C5 0 0 4.8 0 10.8 C0 18.5 11 28 11 28 C11 28 22 18.5 22 10.8 C22 4.8 17 0 11 0 Z" fill="${TIER[tier]}" stroke="#0e2029" stroke-width="1.5"/><text x="11" y="14.5" text-anchor="middle" font-family="Barlow, sans-serif" font-size="8" font-weight="800" fill="#0e2029">${state}</text></svg>`;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c] as string));
const FLOW_BBOX = { south: O.south - 0.15, north: O.north + 0.15, west: O.west - 0.15, east: O.east + 0.15 };   // physics runs a little past the tile bbox so comets never stop on a hard line
const LOOP = { wind: 30, swell: 52 };   // points between particle heads on one streamline
const TRAIL = { wind: 5, swell: 14 };   // wind waves: short fast dashes · groundswell: longer smooth trails
const GS_STOPS: Array<[number, string]> = [[6, "#7FF6FF"], [9, "#00E5FF"], [12, "#2F8CFF"], [16, "#3B4CFF"]];   // groundswell trail colour by period: cyan (short) → blue (long)
const groundswellColor = (tpS: number) => ramp(GS_STOPS, Math.max(6, Math.min(16, tpS)));
interface Comet extends Streamline { shift: number; times: number[] }
/**
 * Emit each streamline in LOOP-spaced copies: as currentTime wraps, copy j's head lands exactly where copy j+1's was → seamless
 * flow. `clock(lon, lat)` returns the time one path step takes there (1 in deep water); for swell it is c_deep / c(h), the
 * shoaling slow-down from the dispersion relation, so heads decelerate over the shallows.
 */
function comets(lines: Streamline[], loop: number, trail: number, clock: (lon: number, lat: number) => number = () => 1): Comet[] {
  const out: Comet[] = [];
  for (const l of lines) {
    const times: number[] = [0]; for (let i = 1; i < l.path.length; i++) times.push(times[i - 1] + clock(l.path[i][0], l.path[i][1]));
    const total = times[times.length - 1], copies = Math.ceil((total + trail) / loop) + 1;
    for (let j = 0; j < copies; j++) out.push({ ...l, times, shift: l.phase * loop - j * loop });
  }
  return out;
}
/** Snell-refract a deep-water swell field on the depth grid inside `maxDepth`: sin θ₂ = (c₂ / c₁) sin θ₁ about the up-slope normal. */
function refractSwell(field: FlowField, g: DepthGrid, tpS: number, maxDepth = 45): FlowField {
  const c1 = phaseSpeed(2000, tpS), dl = 400 / 110540;
  return { at: (lat, lon) => {
    const a = field.at(lat, lon); if (!a || !inGrid(g, lat, lon)) return a;
    const h = depthAt(g, lat, lon); if (h <= 0 || h >= maxDepth) return a;
    const kx = Math.cos((lat * Math.PI) / 180);
    const gx = depthAt(g, lat, lon + dl / kx) - depthAt(g, lat, lon - dl / kx), gy = depthAt(g, lat + dl, lon) - depthAt(g, lat - dl, lon);
    const gm = Math.hypot(gx, gy); if (gm < 0.5) return a;
    const nx = -gx / gm, ny = -gy / gm;
    const cos1 = a.u * nx + a.v * ny; if (cos1 <= 0) return a;
    const sin1 = a.u * ny - a.v * nx;
    const s2 = Math.max(-1, Math.min(1, (phaseSpeed(h, tpS) / c1) * sin1)), c2 = Math.sqrt(1 - s2 * s2);
    return { u: nx * c2 + ny * s2, v: ny * c2 - nx * s2, speed: a.speed };
  } };
}

export default function MarineMap({ forecastTime=null, forecastBase="/cache", forecastCycle=null, spots, buoys, wind, swell, wavefield, depth, ribbon, onHover, selectedId, onSelect, flyTo, drawerOpen, onOverview }: Props) {
  const {chart,packets,error:wideError}=useSwellChart(forecastBase,forecastTime,forecastCycle);
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<MLMap | null>(null);
  const overlay = useRef<MapboxOverlay | null>(null);
  const markers = useRef<Map<string, Marker>>(new Map());
  const [ready, setReady] = useState(false);
  const [view, setView] = useState("offshore");
  const overviewZoom = useRef(0);
  const fitRegionRef = useRef<(() => void) | null>(null);
  const [animationPaused, setAnimationPaused] = useState(false);
  const [legendOpen, setLegendOpen] = useState(true);
  useEffect(() => {
    const narrow = window.matchMedia("(max-width: 600px)");
    const adapt = () => setLegendOpen(!narrow.matches);
    adapt(); narrow.addEventListener("change", adapt);
    return () => narrow.removeEventListener("change", adapt);
  }, []);
  const swellLines = useRef<Streamline[]>([]);
  const swellComets = useRef<Comet[]>([]);
  const thin = useRef({ key: -1, swell: [] as Comet[] });
  const tpRef = useRef(9);
  const [geometry, setGeometry] = useState<{ ocean: FeatureCollection; offshoreBounds: [number, number, number, number]; beachViews: Record<string, [number, number, number, number]>; shorePaths: ShorePath[]; contours: DepthContour[]; regionalContours: DepthContour[]; contourLabels: DepthContour[] } | null>(null);
  useEffect(() => {
    let live = true;
    const read = async (file: string) => { const r = await fetch(`/data/${REGION_ID}/${file}?v=${O.version}`); if (!r.ok) throw Error(file); return r.json(); };
    Promise.all([read("ocean-mask.geojson"), read("beach-views.json"), read("ribbon-paths.geojson"), read("depth-contours.geojson"), read("offshore-depth.json"), read("offshore-contours.geojson").catch(() => ({ features: [] }))]).then(([ocean, beachViews, paths, contours, offshore, regionalContours]) => {
      if (live) setGeometry({ ocean, offshoreBounds: offshore.bounds, beachViews, shorePaths: paths.features, contours: contours.features, regionalContours: regionalContours.features,
        contourLabels: contours.features.filter((f: DepthContour) => f.properties.label) });
    }).catch(() => {});
    return () => { live = false; };
  }, []);
  const perfEl = useRef<HTMLOutputElement>(null);
  const raf = useRef(0);
  const animationTime = useRef(0);
  const propsRef = useRef({ spots, buoys, ribbon, wind, wavefield, selectedId, onHover, onSelect });
  useEffect(() => { propsRef.current = { spots, buoys, ribbon, wind, wavefield, selectedId, onHover, onSelect }; });

  useEffect(() => {
    if (!el.current || map.current) return;
    const m = new MLMap({ container: el.current, style: STYLE, bounds: BOUNDS, fitBoundsOptions: FIT, pitch: 0, bearing: 0, maxPitch: 0, dragRotate: false, pitchWithRotate: false, touchPitch: false, minZoom: 0, maxZoom: 15, maxBounds: [[-78, 35], [-55, 50]], dragPan: false, keyboard: false, boxZoom: false, renderWorldCopies: false, attributionControl: { compact: true, customAttribution: `${TERRAIN_CREDIT} · Depth NOAA ETOPO1 + CRM · <a href="https://www.openstreetmap.org/copyright">© OpenStreetMap contributors</a>` } });
    // Set the minimum from the constrained fit, never from an arbitrary zoom.
    let framing = false;
    const fitRegion = () => {
      framing = true;
      m.setMinZoom(0);
      m.setPadding({ top: 0, bottom: 0, left: 0, right: 0 });
      m.fitBounds(BOUNDS, { ...FIT, duration: 0 });
      overviewZoom.current = m.getZoom();
      m.setMinZoom(overviewZoom.current);
      setView("offshore");
      framing = false;
    };
    fitRegionRef.current = fitRegion;
    fitRegion();
    const resized = () => { if (m.getZoom() <= overviewZoom.current + .01) fitRegion(); };
    m.on("resize", resized);
    m.on("load", () => {
      // deck.gl 9.4's interleaved integration reads map.transform; MapLibre 6 no longer exposes it on Map
      const mm = m as unknown as { transform?: unknown; _camera?: { transform?: unknown }; painter?: { transform?: unknown } };
      if (mm.transform === undefined) Object.defineProperty(m, "transform", { get: () => mm._camera?.transform ?? mm.painter?.transform, configurable: true });
      overlay.current = new MapboxOverlay({ interleaved: false, useDevicePixels: Math.min(window.devicePixelRatio || 1, 1.5), layers: [] }); m.addControl(overlay.current); setReady(true);
      m.touchZoomRotate.disableRotation();
    });
    m.on("click", () => propsRef.current.onSelect(null));
    m.on("movestart", () => propsRef.current.onHover(null));
    m.on("zoomend", () => {
      if (!framing && m.getZoom() <= overviewZoom.current + .01) fitRegion();
      else if (!framing) setView("custom");
    });
    map.current = m;
    if (process.env.NODE_ENV !== "production") (window as unknown as { __map?: MLMap }).__map = m;
    const mk = markers.current;
    return () => { cancelAnimationFrame(raf.current); mk.forEach((k) => k.remove()); mk.clear(); fitRegionRef.current = null; m.remove(); map.current = null; overlay.current = null; setReady(false); };
  }, []);

  useEffect(() => {
    if (!flyTo || !map.current || !ready || !geometry) return;
    setView("beach");
    const spot = propsRef.current.spots.find((s) => s.lon === flyTo.lon && s.lat === flyTo.lat);
    const b = (spot && geometry.beachViews[spot.id]) || [flyTo.lon - .006, flyTo.lat - .004, flyTo.lon + .006, flyTo.lat + .004];
    const wide = window.innerWidth >= 900, height = el.current?.clientHeight ?? window.innerHeight;
    // MapLibre adds existing camera padding to fit padding; clear prior drawer
    // offsets before framing a different area.
    map.current.setPadding({ top: 0, bottom: 0, left: 0, right: 0 });
    map.current.fitBounds([[b[0], b[1]], [b[2], b[3]]], {
      maxZoom: 14.2, padding: { top: 140, bottom: !wide && drawerOpen ? Math.max(216, height * .64) : 216, left: 30, right: wide && drawerOpen ? 420 : 30 },
      duration: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 750,
    });
  }, [flyTo, ready, geometry, drawerOpen]);

  const swellPeriod = wavefield?.step.tp_s ?? 9;
  // L1 precompute per time step: swell streamlines and ray fields (crests)
  useEffect(() => {
    if (!depth) return;
    const isOcean = (lat: number, lon: number) => (inGrid(depth, lat, lon) ? depthAt(depth, lat, lon) > 0 : !isLand(lat, lon));
    const tp = swellPeriod; tpRef.current = tp;
    swellLines.current = swell ? integrateStreamlines(refractSwell(swell, depth, tp), FLOW_BBOX, isOcean, { seedsAcross: 28, stepM: 220, maxSteps: 80, seed: 11 }) : [];
    thin.current.key = -1;
    const cDeep = phaseSpeed(2000, tp);
    swellComets.current = comets(swellLines.current, LOOP.swell, TRAIL.swell, (lon, lat) => { if (!inGrid(depth, lat, lon)) return 1; const h = depthAt(depth, lat, lon); return h <= 0 ? 1 : Math.min(3, cDeep / phaseSpeed(h, tp)); });

  }, [swell, depth, swellPeriod]);

  // Label collision: the selected break first, then by score; a label (with its callout) is shown only when its screen
  // rect does not overlap an already-placed one. Re-run on every camera move. Widths are estimated from the text
  // (11 px Barlow uppercase ≈ 6.6 px/char) because hidden spans cannot be measured.
  const layoutLabels = () => {
    const m = map.current; if (!m) return;
    const { spots: S, selectedId: sel } = propsRef.current;
    const visibleSpots = S.filter(s => m.getZoom() >= 7.5 || s.id === (sel ?? "wells-me"));
    for (const s of S) { const marker = markers.current.get(s.id); if (marker) marker.getElement().style.display = visibleSpots.includes(s) ? "" : "none"; }
    const order = [...visibleSpots].sort((a, b) => (a.id === sel ? -1 : b.id === sel ? 1 : b.score - a.score));
    const kept: Array<[number, number, number, number]> = [];
    const hits = (r: [number, number, number, number]) => kept.some((k) => r[0] < k[2] && r[2] > k[0] && r[1] < k[3] && r[3] > k[1]);
    const at = new Map(order.map((s) => [s.id, m.project([s.lon, s.lat])]));
    for (const s of order) { const pt = at.get(s.id)!; kept.push([pt.x - 11, pt.y - 28, pt.x + 11, pt.y]); }   // pins always draw: labels must clear every pin
    for (const s of order) {
      const el = markers.current.get(s.id)?.getElement(); if (!el) continue;
      const lab = el.querySelector<HTMLElement>("[data-label]"), co = el.querySelector<HTMLElement>("[data-callout]");
      const pt = at.get(s.id)!, short = s.name.split(" (")[0];
      const labRect: [number, number, number, number] = [pt.x + 15, pt.y - 25, pt.x + 27 + 6.6 * short.length, pt.y - 3];
      const coRect: [number, number, number, number] = [pt.x + 15, pt.y - 26, pt.x + 35 + 5.6 * (short.length + 2 + (s.callout?.length ?? 0)), pt.y - 2];
      const showCo = !!co && !hits(coRect), showLab = !showCo && !hits(labRect);   // the callout carries the name, so it replaces the label
      if (co) co.style.display = showCo ? "" : "none";
      if (lab) lab.style.display = showLab ? "" : "none";
      if (showCo) kept.push(coRect); else if (showLab) kept.push(labRect);
    }
  };
  // L4 HTML pins + callouts
  useEffect(() => {
    const m = map.current; if (!m || !ready) return;
    const seen = new Set<string>();
    for (const s of spots) {
      seen.add(s.id);
      let k = markers.current.get(s.id);
      if (!k) {
        const root = document.createElement("div"); root.style.cursor = "pointer"; root.tabIndex = 0; root.setAttribute("role", "button");
        root.addEventListener("keydown", (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); propsRef.current.onSelect(s.id); } });
        root.addEventListener("click", (ev) => { ev.stopPropagation(); propsRef.current.onSelect(s.id); });
        k = new Marker({ element: root, anchor: "bottom-left", offset: [-11, 0] }).setLngLat([s.lon, s.lat]).addTo(m); markers.current.set(s.id, k);   // pin tip on the point; label + callout grow to the right
      }
      const sel = selectedId === s.id;
      k.getElement().innerHTML = `<div style="display:flex;align-items:center;gap:4px">${pin(s.tier, s.state)}<span data-label style="padding:3px 6px;border-radius:4px;background:${sel ? "#4798b7" : "rgba(14,33,42,.78)"};font:700 11px 'Barlow',sans-serif;letter-spacing:.04em;text-transform:uppercase;color:${sel ? "#0e2029" : "#fff"}">${esc(s.name.split(" (")[0])}</span>${s.callout ? `<span data-callout style="height:24px;padding:0 8px;border-radius:4px;background:#0e212a;box-shadow:0 3px 10px rgba(0,0,0,.4);display:flex;align-items:center;gap:4px;white-space:nowrap;font:500 10px 'Barlow',sans-serif;color:#fff"><b style="color:${TIER[s.tier]};letter-spacing:.02em">${esc(s.name.split(" (")[0].toUpperCase())}:</b>${esc(s.callout)}</span>` : ""}</div>`;
      k.getElement().setAttribute("aria-label", `${s.name}, score ${s.score}, select forecast`);
      k.getElement().style.zIndex = sel ? "5" : "4";
    }
    for (const [id, k] of markers.current) if (!seen.has(id)) { k.remove(); markers.current.delete(id); }
    layoutLabels();
  }, [spots, ready, selectedId]);

  useEffect(() => { const m = map.current; if (!m || !ready) return; m.on("move", layoutLabels); return () => { m.off("move", layoutLabels); }; }, [ready]);

  // deck.gl frame loop: update animated layers at up to 30 fps (animation state lives here)
  useEffect(() => {
    if (!ready) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    let last = 0, paused = performance.now();
    let cachedLayers: Layer[] | null = null, cachedZoom = -1;
    const samples: number[] = [];
    const profiling = process.env.NODE_ENV !== "production" && new URLSearchParams(location.search).has("perf");
    const tick = () => {
      if (document.hidden) return;
      const animate = !reduced.matches && !animationPaused;
      raf.current = animate ? requestAnimationFrame(tick) : 0;
      const now = performance.now();
      if (animate && now-last < 1000/30) return;
      if (animate) animationTime.current += Math.min(0.1, Math.max(0, (now-paused)/1000));
      paused = now; last = animate ? now - ((now-last) % (1000/30)) : now;
      const ov = overlay.current; if (!ov) return;
      const { ribbon: R, wind: Wf, spots: S, buoys: Bu, wavefield: WF, onHover: hov } = propsRef.current;
      const t = animationTime.current;
      const zoom = map.current?.getZoom() ?? 12;
      const coastBlend = Math.max(0,Math.min(1,(zoom-7)/2));
      const keep = Math.round(Math.min(1, Math.pow(3, zoom - 11.5)) * 40) / 40;   // density follows zoom
      if (keep !== thin.current.key) thin.current = { key: keep, swell: swellComets.current.filter((c) => c.rank < keep) };
      let out: Layer[];
      if (cachedLayers && cachedZoom === zoom) {
        out = cachedLayers.map((layer) => layer.id === "wide-swell" ? (layer as PathLayer).clone({data:packetCrests(packets,t,WF?coastBlend:0,chart?.grid)}) : layer.id === "wavefronts" ? (layer as RollingWavefrontsLayer).clone({time:t})
          : layer.id === "groundswell" ? (layer as TripsLayer).clone({currentTime:(t*4.5)%LOOP.swell})
          : layer);
      } else {
      out = [];
      if (geometry) {
        out.push(new GeoJsonLayer({ id: "ocean-mask", data: geometry.ocean, operation: "mask", filled: true, stroked: false }));
        {
          out.push(new GeoJsonLayer({id:"terrain-land-mask",data:"/data/terrain/coastal-land.geojson",operation:"mask",filled:true,stroked:false}));
          out.push(new GeoJsonLayer({id:"terrain-land-base",data:"/data/terrain/coastal-land.geojson",filled:true,stroked:false,getFillColor:[230,235,225,255]}));
          out.push(...terrainLayers("terrain-land-mask"));
          out.push(new GeoJsonLayer({id:"terrain-borders", data:"/data/terrain/borders.geojson", filled:false, stroked:true,getLineColor:[103,120,114,150],getLineWidth:1,lineWidthUnits:"pixels"}));
          out.push(new TextLayer<{name:string;position:[number,number];minZoom:number}>({id:"terrain-towns",data:"/data/terrain/towns.json",extensions:[contourCollision],getPosition:d=>d.position,getText:d=>zoom>=d.minZoom?d.name:"",updateTriggers:{getText:zoom},getSize:12,getColor:[53,76,74,255],background:true,getBackgroundColor:[238,242,232,210],backgroundPadding:[3,2],fontFamily:"Arial, sans-serif",pickable:false}));
        }
        const wideClip={extensions:[maskExtension],maskId:"terrain-land-mask",maskInverted:true,maskByInstance:false};
        out.push(new BitmapLayer({id:"wide-seabed",...wideClip,image:"/data/wide-ocean/depth.png",bounds:[-78-1/120,35-1/120,-55+1/120,50+1/120],_imageCoordinateSystem:"lnglat",textureParameters:{minFilter:"linear",magFilter:"linear"}}));
        out.push(new GeoJsonLayer({id:"wide-isobaths",...wideClip,data:"/data/wide-ocean/contours.geojson",filled:false,stroked:true,getLineColor:[115,179,190,90],getLineWidth:.8,lineWidthUnits:"pixels",pickable:false}));
        // The detailed coastline defines water independently of the coarse depth grid.
        // A faint water tint plus shore-faded depth shading preserves sand and rock imagery.
        out.push(new GeoJsonLayer({ id: "ocean-tint", data: geometry.ocean, filled: true, stroked: false,
          opacity:coastBlend,getFillColor: [12, 38, 49, 28] }));
        out.push(new BitmapLayer({ id: "offshore-depth", ...oceanClip, opacity:coastBlend, image: `/data/${REGION_ID}/offshore-depth.png?v=${O.version}`,
          bounds: geometry.offshoreBounds, _imageCoordinateSystem: "lnglat", textureParameters: { minFilter: "linear", magFilter: "linear" } }));
        out.push(new PathLayer<DepthContour>({ id: "regional-depth-contours", ...oceanClip, data: geometry.regionalContours,
          getPath: (f) => f.geometry.coordinates, getColor: [106,157,178,100], getWidth: 1,
          widthUnits: "pixels", capRounded: true, jointRounded: true, antialiasing: true,
          opacity: Math.min(.65, Math.max(0, (zoom-7)/2)) }));
        // Actual depth isolines, not polygon outlines: never double-stroke adjacent bands.
        out.push(new PathLayer<DepthContour>({ id: "depth-contours", ...oceanClip, data: geometry.contours,
          getPath: (f) => f.geometry.coordinates, getColor: (f) => f.properties.major ? [126, 179, 192, 205] : [93, 151, 173, 150],
          getWidth: (f) => f.properties.major ? 1.6 : 1, widthUnits: "pixels", capRounded: true, jointRounded: true, antialiasing: true,
          opacity: Math.min(1, Math.max(0, (zoom-10)/2)) }));
      }
      if(chart?.imageUrl) out.push(new BitmapLayer({id:"forecast-height",extensions:[maskExtension],maskId:"terrain-land-mask",maskInverted:true,maskByInstance:false,image:chart.imageUrl,bounds:[chart.grid.lon0-.125,chart.grid.lat0-.125,chart.grid.lon0+(chart.grid.shape[1]-.5)*.25,chart.grid.lat0+(chart.grid.shape[0]-.5)*.25],_imageCoordinateSystem:"lnglat",opacity:.10*(1-.8*coastBlend),textureParameters:{minFilter:"linear",magFilter:"linear"}}));
      if(chart) out.push(new PathLayer({id:"wide-swell",extensions:[maskExtension],maskId:"terrain-land-mask",maskInverted:true,maskByInstance:false,data:packetCrests(packets,t,WF?coastBlend:0,chart?.grid),getPath:d=>d.path,getColor:d=>d.color,getWidth:d=>d.width,widthUnits:"pixels",jointRounded:true,capRounded:true,pickable:false,parameters:{depthCompare:"always"}}));
      const beforeId = "deck-anchor";
      // L1 groundswell: the Rolling Wavefronts shader over the backend wave field; particle trails only while no field is loaded
      if (geometry && WF) out.push(new RollingWavefrontsLayer({ id: "wavefronts", beforeId, ...oceanClip, image: WF.image, geometry: WF.geometry, bounds: WF.bounds, _imageCoordinateSystem: "lnglat", time: t, omega: WF.omega, speed: DISPLAY_SPEED, tScale: WF.tScale, hMax: WF.hMax, crestEvery: 3*Math.max(1,2**(12.5-zoom)), crestWidth: 0.025, opacity: 0.94*coastBlend, textureParameters: { minFilter: "nearest", magFilter: "nearest" } }));
      else if (!chart && geometry && thin.current.swell.length) out.push(new TripsLayer({ id: "groundswell", beforeId, ...oceanClip, data: thin.current.swell,
        getPath: (d: Comet) => d.path, getTimestamps: (d: Comet) => d.times.map((t) => t + d.shift), getColor: () => { const c = groundswellColor(tpRef.current); return [c[0], c[1], c[2], 230]; }, updateTriggers: { getColor: tpRef.current },
        widthUnits: "pixels", getWidth: 2, capRounded: true, jointRounded: true, trailLength: TRAIL.swell, currentTime: (t * 4.5) % LOOP.swell, fadeTrail: true, opacity: 0.9 }));
      if (geometry) out.push(new TextLayer<DepthContour>({ id: "depth-labels", data: geometry.contourLabels,
        visible: zoom >= 12, extensions: [contourCollision],
        getPosition: (f) => f.properties.label!, getText: (f) => `${f.properties.depth_m} m`,
        getSize: 11, getColor: [174,209,219,240], fontFamily: "sans-serif", characterSet: "0123456789 m",
        background: true, getBackgroundColor: [10,34,47,225], backgroundPadding: [4,2],
        getTextAnchor: "middle", getAlignmentBaseline: "center" }));
      if (geometry) out.push(new PathLayer<ShorePath>({ id: "ribbon", data: geometry.shorePaths, getPath: (f) => f.geometry.coordinates,
        getColor: (f): Color[] => f.geometry.coordinates.map(([lon,lat], i): Color => {
          const w = Wf?.at(lat,lon); if (!w) return [180,180,180,160];
          const c = ribbonColor(Math.atan2(w.u,w.v)*180/Math.PI, w.speed*1.944, f.properties.normals[i]);
          return [c[0],c[1],c[2],245];
        }),
        updateTriggers: { getColor: [Wf] }, widthUnits: "pixels", getWidth: 2, capRounded: true, jointRounded: true, antialiasing: true }));
      // A stable selection ring avoids suggesting a physical wave or radar pulse.
      out.push(new ScatterplotLayer({ id: "selection", data: S.filter((s) => s.id === selectedId),
        getPosition: (s: MapSpot) => [s.lon,s.lat], radiusUnits: "pixels", getRadius: 20,
        stroked: true, filled: false, getLineColor: [202,240,255,180], lineWidthUnits: "pixels", getLineWidth: 1.5 }));
      out.push(new ScatterplotLayer({ id: "buoys", beforeId: "deck-top", data: Bu, getPosition: (b: MapBuoy) => [b.lon, b.lat], radiusUnits: "pixels", getRadius: 5, stroked: true, filled: true, lineWidthUnits: "pixels", getLineWidth: 1.5,
        getFillColor: (b: MapBuoy) => (b.ok ? [65, 199, 118, 230] : [156, 158, 161, 200]), getLineColor: [14, 32, 41, 255], pickable: true, updateTriggers: { getFillColor: [Bu] },
        onHover: (info) => { if (!info.object) { hov(null); return; } hov({ kind: "buoy", buoy: info.object as MapBuoy, x: info.x, y: info.y }); } }));
      out.push(new ScatterplotLayer({ id: "spot-hit", beforeId: "deck-top", data: S, getPosition: (s: MapSpot) => [s.lon, s.lat], radiusUnits: "pixels", getRadius: 18, getFillColor: [0, 0, 0, 0], pickable: true,
        onHover: (info) => { if (!info.object) { hov(null); return; } const s = info.object as MapSpot; let best: RibbonFeature | null = null, bd = Infinity;
          for (const f of R) { const dx = (f.properties.m[0] - s.lon) * Math.cos((s.lat * Math.PI) / 180), dy = f.properties.m[1] - s.lat; const d = dx * dx + dy * dy; if (d < bd) { bd = d; best = f; } }
          const w = best ? Wf?.at(best.properties.m[1], best.properties.m[0]) : null; const toward = w ? (Math.atan2(w.u, w.v) * 180) / Math.PI : null;
          const ang = best && toward !== null ? Math.abs((((toward - best.properties.n) + 540) % 360) - 180) : null;
          const rt = best && toward !== null ? windTier(windAlignment(toward, best.properties.n), (w?.speed ?? 0) * 1.944) : null;
          hov({ kind: "spot", spot: s, x: info.x, y: info.y, ribbonAngle: ang, ribbonTier: rt }); } }));
      cachedLayers = out; cachedZoom = zoom;
      }
      ov.setProps({ layers: out });
      if (profiling) {
        samples.push(performance.now() - now);
        if (samples.length === 120 && perfEl.current) {
          const sorted = [...samples].sort((a,b) => a-b);
          perfEl.current.hidden = false;
          perfEl.current.textContent = `Layer update CPU: mean ${(samples.reduce((a,b)=>a+b,0)/120).toFixed(2)} ms · p95 ${sorted[113].toFixed(2)} ms (120 updates; excludes GPU)`;
          samples.length = 0;
        }
      }
    };
    const resume = () => { cancelAnimationFrame(raf.current); paused = performance.now(); last = 0; if (!document.hidden) tick(); };
    const cameraChanged = () => { if (reduced.matches || animationPaused) tick(); };
    document.addEventListener("visibilitychange", resume); reduced.addEventListener("change", resume); map.current?.on("move", cameraChanged);
    resume();
    return () => { cancelAnimationFrame(raf.current); document.removeEventListener("visibilitychange", resume); reduced.removeEventListener("change", resume); map.current?.off("move", cameraChanged); };
  }, [ready, geometry, wavefield, wind, spots, selectedId, buoys, animationPaused, chart, packets]);

  const frame = () => { onOverview(); fitRegionRef.current?.(); };
  return <div className="nesurf-map absolute inset-0" style={{ zIndex: 0, isolation: "isolate" }}><div ref={el} className="h-full w-full" />
<div className="nesurf-map-tools">
      <div role="group" aria-label="Map view" className="nesurf-map-buttons">
        <button aria-pressed={view === "offshore"} onClick={frame}>New England</button>
        <button aria-label="Zoom in on New England" onClick={() => map.current?.zoomIn({duration: 250})}>+</button>
        <button aria-label="Zoom out to region" disabled={view === "offshore"} onClick={() => map.current?.zoomOut({duration: 250})}>−</button>
        <button aria-pressed={animationPaused} aria-label={animationPaused ? "Play swell animation" : "Pause swell animation"} onClick={() => setAnimationPaused((p)=>!p)}>{animationPaused ? "▶" : "Ⅱ"}</button>
      </div>
      <details className="nesurf-swell-key" open={legendOpen} onToggle={(e) => setLegendOpen(e.currentTarget.open)}>
        <summary>Wave height · ft <span>Hs</span></summary>
        <div className="nesurf-swell-note">New England · scroll or pinch to zoom</div>
        <svg viewBox="0 0 220 28" role="img" aria-label="Crest width and color show significant component wave height: 3, 6, 10 and 16 feet">
          {[{ft:3,c:"#3dcdd7"},{ft:6,c:"#78e8ef"},{ft:10,c:"#a8ccff"},{ft:16,c:"#d3aeff"}].map(({ft,c},i) => <g key={ft} transform={`translate(${i*55},0)`}><line x1="3" x2="42" y1="6" y2="6" stroke={c} strokeWidth={1.1+1.04*Math.sqrt(ft)} strokeLinecap="round"/><text x="22" y="26" textAnchor="middle" fill="#d9e9f3" fontSize="11">{ft}{ft===16?"+":""}</text></g>)}
        </svg>
        <div className="nesurf-swell-note">Tint: total Hs · crests: dominant component</div>
        <div className="nesurf-swell-note">{wavefield ? `Boundary ~${(wavefield.step.hs0_m*3.28084).toFixed(1)} ft · ${wavefield.step.tp_s.toFixed(0)} s` : "Coastal refraction field loading"}</div>
        <div className="nesurf-swell-note">{wavefield ? "Coastal primary swell · not surf face height" : "Crests: dominant component · tint: total wave height"}</div>
        <div className="nesurf-swell-note">Motion {DISPLAY_SPEED}× · zoom in to see movement</div>
        <div className="nesurf-swell-note">{wideError??(chart?`Offshore NOAA 0.25° · ${new Date(chart.validTime).toLocaleString("en-US",{timeZone:"UTC",month:"short",day:"numeric",hour:"numeric",hour12:false})} UTC`:"Loading offshore swell…")}</div>
        <div className="nesurf-swell-note">Offshore crests follow local dominant-wave direction and dispersion speed. Crest length and spacing are illustrative, not resolved waves.</div>
        {chart&&<div className="nesurf-swell-note">{chart.stale?"STALE RUN · ":"Run · "}{new Date(chart.cycle).toLocaleString("en-US",{timeZone:"UTC",month:"short",day:"numeric",hour:"numeric",hour12:false})} UTC</div>}
        <div className="nesurf-swell-note">NOAA ETOPO1 offshore · detailed CRM near shore</div>
      </details>
    </div><output ref={perfEl} hidden style={{position:"absolute",top:374,left:12,zIndex:6,background:"#071a27",color:"#fff",fontSize:11,padding:8,maxWidth:300}} /></div>;
}
