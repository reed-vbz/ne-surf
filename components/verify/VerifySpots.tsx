"use client";
/**
 * Owner tool behind /verify-spots (dev only): every spot in file order on the left, one satellite map on the right. The selected
 * spot's pin is draggable (arrows nudge 1 m, shift 10 m); the other spots sit as small grey dots and every webcam within 2 km
 * shows where the camera stands and (when known) the shore point it films, so a camera that the app would hang on the wrong
 * beach is visible. "Confirm position" POSTs to /api/verify-spots, which rewrites only that spot in data/spots.json.
 */
import { Map as MLMap, Marker, NavigationControl, ScaleControl, setWorkerUrl, type StyleSpecification } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import "./verify.css";
import { useCallback, useEffect, useRef, useState } from "react";

setWorkerUrl("/vendor/maplibre/maplibre-gl-worker.mjs");

export interface VerifySpot {
  id: string; name: string; state: string; area?: string;
  location: { lat: number; lon: number };
  confidence: "verified" | "approximate";
  verification?: Record<string, string>;
}
export interface VerifyCam { id: string; name: string; town: string; lat: number; lon: number; shore?: [number, number] }
type LL = { lat: number; lon: number };

const ESRI = "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}";
const OSM = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
const STYLE: StyleSpecification = {
  version: 8,
  sources: {
    esri: { type: "raster", tiles: [ESRI], tileSize: 256, maxzoom: 19, attribution: "Esri, Maxar, Earthstar Geographics, and the GIS User Community" },
    osm: { type: "raster", tiles: [OSM], tileSize: 256, maxzoom: 19, attribution: "© OpenStreetMap contributors" },
  },
  layers: [
    { id: "esri", type: "raster", source: "esri" },
    { id: "osm", type: "raster", source: "osm", layout: { visibility: "none" }, paint: { "raster-opacity": 0.6 } },
  ],
};
const SPOT_ZOOM = 16;
const CAM_RADIUS_M = 2000;

export function metres(a: LL, b: LL): number {
  const R = 6371008.8, r = Math.PI / 180;
  const dLat = (b.lat - a.lat) * r, dLon = (b.lon - a.lon) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
/** Move a point `north` and `east` metres (small offsets, flat-earth). */
const nudge = (p: LL, north: number, east: number): LL => ({ lat: p.lat + north / 111320, lon: p.lon + east / (111320 * Math.cos((p.lat * Math.PI) / 180)) });
const f5 = (n: number) => n.toFixed(5);
const fm = (m: number) => (m < 0.5 ? "0 m" : m < 10 ? `${m.toFixed(1)} m` : `${Math.round(m)} m`);

/** The 44 px draggable pin: a ring with a 1 px crosshair meeting at the exact coordinate. */
function pinElement(): HTMLElement {
  const el = document.createElement("div");
  el.className = "vs-pin"; el.setAttribute("role", "img"); el.setAttribute("aria-label", "Selected spot: drag to move");
  const h = document.createElement("span"), v = document.createElement("span");
  h.className = "vs-pin-h"; v.className = "vs-pin-v";
  el.append(h, v);
  return el;
}
function camElement(label: string, sub: string): HTMLElement {
  const el = document.createElement("div");
  el.className = "vs-cam"; el.title = `${label} · ${sub}`;
  el.innerHTML = `<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path fill="currentColor" d="M2 4.5A1.5 1.5 0 0 1 3.5 3h5A1.5 1.5 0 0 1 10 4.5V5l3.2-1.9a.5.5 0 0 1 .8.4v9a.5.5 0 0 1-.8.4L10 11v.5A1.5 1.5 0 0 1 8.5 13h-5A1.5 1.5 0 0 1 2 11.5z"/></svg>`;
  const tag = document.createElement("span"); tag.className = "vs-cam-tag"; tag.textContent = label;
  const dist = document.createElement("b"); dist.textContent = ` ${sub}`; tag.append(dist);
  el.append(tag);
  return el;
}
function shoreElement(label: string): HTMLElement {
  const el = document.createElement("div");
  el.className = "vs-shore"; el.title = `${label} — shore point the camera films`;
  const tag = document.createElement("span"); tag.className = "vs-cam-tag"; tag.textContent = "shore";
  el.append(tag);
  return el;
}

type Status = { kind: "idle" | "saving" | "saved" | "error"; text: string };
const IDLE: Status = { kind: "idle", text: "" };

export default function VerifySpots({ spots: initial, cams }: { spots: VerifySpot[]; cams: VerifyCam[] }) {
  const [spots, setSpots] = useState(initial);
  const [selectedId, setSelectedId] = useState<string>(() => initial[0]?.id ?? "");
  /** unsaved pin positions per spot id */
  const [drafts, setDrafts] = useState<Record<string, LL>>({});
  const [osm, setOsm] = useState(false);
  const [status, setStatus] = useState<Status>(IDLE);
  const [start] = useState<LL>(() => initial[0]?.location ?? { lat: 42.5, lon: -70.8 });

  const selected = spots.find((s) => s.id === selectedId) ?? null;
  const current: LL | null = selected ? drafts[selected.id] ?? selected.location : null;
  const movedM = selected && current ? metres(selected.location, current) : 0;
  const dirty = movedM >= 0.05;
  const verifiedCount = spots.filter((s) => s.confidence === "verified").length;

  const container = useRef<HTMLDivElement>(null);
  const map = useRef<MLMap | null>(null);
  const pin = useRef<Marker | null>(null);

  // the map and the one draggable pin, once
  useEffect(() => {
    const el = container.current;
    if (!el) return;
    const m = new MLMap({
      container: el, style: STYLE, center: [start.lon, start.lat], zoom: SPOT_ZOOM, minZoom: 5, maxZoom: 19,
      dragPan: true, scrollZoom: true, doubleClickZoom: true, keyboard: false, dragRotate: false, pitchWithRotate: false, touchPitch: false,
      attributionControl: { compact: false },
    });
    m.addControl(new NavigationControl({ showCompass: false }), "top-right");
    m.addControl(new ScaleControl({ maxWidth: 160, unit: "metric" }), "bottom-left");
    const mk = new Marker({ element: pinElement(), draggable: true, anchor: "center" }).setLngLat([start.lon, start.lat]).addTo(m);
    map.current = m; pin.current = mk;
    return () => { mk.remove(); m.remove(); map.current = null; pin.current = null; };
  }, [start]);

  // OSM street/beach names over the imagery
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    const apply = () => { if (m.getLayer("osm")) m.setLayoutProperty("osm", "visibility", osm ? "visible" : "none"); };
    if (m.isStyleLoaded()) apply(); else m.once("load", apply);
    return () => { m.off("load", apply); };
  }, [osm]);

  // the pin follows the selected spot's current (draft or saved) position
  useEffect(() => { if (pin.current && current) pin.current.setLngLat([current.lon, current.lat]); }, [current]);

  // a drag becomes a draft for the selected spot
  useEffect(() => {
    const mk = pin.current;
    if (!mk || !selectedId) return;
    const onEnd = () => { const ll = mk.getLngLat(); setDrafts((d) => ({ ...d, [selectedId]: { lat: ll.lat, lon: ll.lng } })); setStatus(IDLE); };
    mk.on("dragend", onEnd);
    return () => { mk.off("dragend", onEnd); };
  }, [selectedId]);

  // arrow keys nudge the pin by 1 m (shift: 10 m)
  useEffect(() => {
    if (!selectedId) return;
    const saved = spots.find((s) => s.id === selectedId)?.location;
    if (!saved) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
      const step = e.shiftKey ? 10 : 1;
      let north = 0, east = 0;
      if (e.key === "ArrowUp") north = step; else if (e.key === "ArrowDown") north = -step; else if (e.key === "ArrowLeft") east = -step; else if (e.key === "ArrowRight") east = step; else return;
      e.preventDefault();
      setDrafts((d) => ({ ...d, [selectedId]: nudge(d[selectedId] ?? saved, north, east) }));
      setStatus(IDLE);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [selectedId, spots]);

  const select = useCallback((id: string) => {
    setSelectedId(id); setStatus(IDLE);
    const s = spots.find((x) => x.id === id);
    const to = s ? drafts[id] ?? s.location : null;
    if (to && map.current) map.current.flyTo({ center: [to.lon, to.lat], zoom: SPOT_ZOOM });
  }, [spots, drafts]);

  // the other spots, small and grey, each a button that selects it
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    const made = spots.filter((s) => s.id !== selectedId).map((s) => {
      const b = document.createElement("button");
      b.type = "button"; b.className = "vs-ctx"; b.dataset.c = s.confidence;
      b.title = `${s.name} (${s.state})`; b.setAttribute("aria-label", `Select ${s.name}`);
      b.addEventListener("click", (e) => { e.stopPropagation(); select(s.id); });
      return new Marker({ element: b, anchor: "center" }).setLngLat([s.location.lon, s.location.lat]).addTo(m);
    });
    return () => made.forEach((mk) => mk.remove());
  }, [spots, selectedId, select]);

  // webcams within 2 km of the pin: the camera itself, and the shore point it films when known
  useEffect(() => {
    const m = map.current;
    if (!m || !current) return;
    const made: Marker[] = [];
    for (const c of cams) {
      const shore: LL | null = c.shore ? { lon: c.shore[0], lat: c.shore[1] } : null;
      const dCam = metres(current, c), dShore = shore ? metres(current, shore) : Infinity;
      if (dCam > CAM_RADIUS_M && dShore > CAM_RADIUS_M) continue;
      made.push(new Marker({ element: camElement(c.name, fm(dCam)), anchor: "center" }).setLngLat([c.lon, c.lat]).addTo(m));
      if (shore && metres(shore, c) >= 1) made.push(new Marker({ element: shoreElement(c.name), anchor: "center" }).setLngLat([shore.lon, shore.lat]).addTo(m));
    }
    return () => made.forEach((mk) => mk.remove());
  }, [cams, current]);

  const confirm = async () => {
    if (!selected || !current || status.kind === "saving") return;
    setStatus({ kind: "saving", text: "Saving…" });
    try {
      const res = await fetch("/api/verify-spots", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: selected.id, lat: current.lat, lon: current.lon, verified: true }) });
      const j = (await res.json()) as { ok?: boolean; error?: string; spot?: VerifySpot };
      if (!res.ok || !j.spot) throw new Error(j.error ?? `HTTP ${res.status}`);
      const spot = j.spot;
      setSpots((list) => list.map((s) => (s.id === spot.id ? { ...s, location: spot.location, confidence: spot.confidence, verification: spot.verification } : s)));
      setDrafts((d) => { const n = { ...d }; delete n[spot.id]; return n; });
      setStatus({ kind: "saved", text: `Saved ${spot.name}: ${spot.verification?.location ?? "kept"}, written to data/spots.json` });
    } catch (e) { setStatus({ kind: "error", text: e instanceof Error ? e.message : "Save failed" }); }
  };
  const reset = () => { if (selected) { setDrafts((d) => { const n = { ...d }; delete n[selected.id]; return n; }); setStatus(IDLE); } };
  const nextUnverified = () => {
    const i = Math.max(0, spots.findIndex((s) => s.id === selectedId));
    for (let k = 1; k <= spots.length; k++) { const s = spots[(i + k) % spots.length]; if (s.confidence === "approximate") { select(s.id); return; } }
    setStatus({ kind: "saved", text: "Every spot is verified." });
  };

  return (
    <div className="vs">
      <header className="vs-head nesurf-glass">
        <h1 className="vs-title">Verify spots</h1>
        <span className="vs-count" data-testid="verified-count">{verifiedCount} of {spots.length} verified</span>
        <button type="button" className="nesurf-glass-btn vs-osm" aria-pressed={osm} onClick={() => setOsm((v) => !v)}>
          <span>OSM names</span>
        </button>
        <span className="vs-hint">Drag the pin onto the peak · arrow keys nudge 1 m, shift 10 m · dev only, writes data/spots.json</span>
      </header>

      <ol className="vs-list" aria-label="Spots in file order">
        {spots.map((s) => {
          const d = drafts[s.id];
          const mv = d ? metres(s.location, d) : 0;
          return (
            <li key={s.id}>
              <button type="button" className="vs-row" aria-pressed={s.id === selectedId} onClick={() => select(s.id)} data-spot={s.id}>
                <span className="vs-row-name">{s.name}</span>
                <span className="vs-row-state">{s.state}</span>
                <span className="vs-badge" data-c={s.confidence}>{s.confidence}</span>
                {d && mv >= 0.05 ? <span className="vs-row-moved" title="moved from the saved position">{fm(mv)}</span> : null}
              </button>
            </li>
          );
        })}
      </ol>

      <div className="vs-map-wrap">
        <div ref={container} className="vs-map" aria-label="Satellite map" />
      </div>

      <section className="vs-panel nesurf-glass" aria-label="Selected spot">
        {selected && current ? (
          <>
            <div className="vs-panel-head">
              <h2 className="vs-panel-name">{selected.name}</h2>
              <span className="vs-panel-sub">{selected.state}{selected.area ? ` · ${selected.area}` : ""} · <code>{selected.id}</code></span>
              <span className="vs-badge" data-c={selected.confidence}>{selected.confidence}</span>
            </div>
            <dl className="vs-coords">
              <div><dt>Saved</dt><dd data-testid="saved">{f5(selected.location.lat)}, {f5(selected.location.lon)}</dd></div>
              <div><dt>Current</dt><dd data-testid="current">{f5(current.lat)}, {f5(current.lon)}</dd></div>
              <div><dt>Moved</dt><dd data-testid="moved">{fm(movedM)}</dd></div>
            </dl>
            <dl className="vs-verif">
              {selected.verification && Object.keys(selected.verification).length
                ? Object.entries(selected.verification).map(([k, v]) => (<div key={k}><dt>{k}</dt><dd>{v}</dd></div>))
                : <div><dt>verification</dt><dd>none recorded</dd></div>}
            </dl>
            <div className="vs-actions">
              <button type="button" className="vs-btn vs-btn-primary" onClick={confirm} disabled={status.kind === "saving"}>Confirm position</button>
              <button type="button" className="vs-btn" onClick={reset} disabled={!dirty}>Reset</button>
              <button type="button" className="vs-btn" onClick={nextUnverified}>Next unverified</button>
              <span className="vs-status" data-kind={status.kind} role="status">{status.text}</span>
            </div>
          </>
        ) : <p className="vs-empty">No spots in data/spots.json.</p>}
      </section>
    </div>
  );
}
