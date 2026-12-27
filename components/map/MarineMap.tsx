"use client";
/** Client map: one continuous Deck.gl crest layer over land terrain and ocean bathymetry.
 * Phase fields are computed off-thread from the active forecast; no streamlines or particle fallbacks.
 * Refraction is a representative travel-time solution, not reconstructed individual ocean waves.
 */
import { platform } from "@/lib/platform";
import { Map as MLMap, Marker, setWorkerUrl, type LngLatBoundsLike, type StyleSpecification } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import "./map.css";
import { swanStatus, useSwanPreview } from "@/lib/useSwanPreview";
import { useSwellChart } from "@/lib/useSwellChart";
import { useSwellField } from "@/lib/useSwellField";
import { useWideWavefield } from "@/lib/useWideWavefield";
import { decodeTravelTime, decodeGeometry } from "@/lib/wideWavefield";
import { useOceanFrame } from "@/lib/useOceanFrame";
import { cropOceanFrame } from "@/lib/swellTrains";
import { gridBounds, sampleGrid, tieredStreamlines, type FlowSampler, type SwellLine } from "@/lib/swellField";
import { TripsLayer } from "@deck.gl/geo-layers";
import MapExplorer from "./MapExplorer";
import ExplorerCameras from "./ExplorerCameras";
import { indexCameras } from "@/lib/mapDiscovery";
import { BOUNDS, PITCH_REGION, REGION, fitsRegion } from "./regionalCamera";
import type { ExplorerNav } from "./ExplorerMenu";
import { useMapViews } from "./useMapViews";
import { frameRegion, useExplorerCamera } from "./useExplorerCamera";
import { useSection, useTerrainProbe, type Tap } from "./useSection";
import { explorerView, explorerViewport, terrainRay, type Target } from "./elevatedView";
import { sectionLayers, type Inspection } from "./sectionLayers";
import { trailSection, trailChoices, type Position } from "./sections";
import { matchingScan, mountainAmounts } from "./explorerReadings";
import { crestLod } from "@/lib/crestDisplay";
import { DISPLAY_SPEED } from "@/lib/swellChart";
import { hexRgb, LAND_PALETTES, lakeLabels, onLakeLabels, overlayPixelRatio, reliefExaggeration, setLandCoverage, stylizedTerrain, TERRAIN_CREDIT_DEM, type LandPaletteId } from "./StylizedTerrainLayer";
import type { LakeLabel } from "./terrainTile.worker";
import { TERRAIN_CREDIT } from "@/lib/basemaps";
import { MapboxOverlay } from "@deck.gl/mapbox";
import { BitmapLayer, GeoJsonLayer, IconLayer, PathLayer, ScatterplotLayer, TextLayer } from "@deck.gl/layers";
import CamViewer from "./CamViewer";
import WeatherBar from "./WeatherBar";
import MountainsSheet from "./MountainsSheet";
import Glyph from "@/components/ui/Glyph";
import { swellLayer, clampSnowTime, mountainBounds, snowPlayNext, snowRunRange, SNOW_PLAY_MS } from "./snowMode";
import { useSnowField } from "@/lib/useSnowField";
import { snowSourceBase, type SnowIndex, type SnowView } from "@/lib/snow";
import { relief } from "@/lib/atlasRelief";
import { loadMountains, type Mountain } from "@/lib/mountains";
import { detachSnowDevice, setSnowFrame, subscribeSnow, snowDisplayed, snowGpuSupported } from "./snowGpu";
import { fadeOpacities, shiftBounds, RADAR_FRAME_MS, RADAR_HOLD_FRAMES, RADAR_OPACITY } from "@/lib/radarMotion";
import { faceLayers, floorHour, forecastStepMs, roundHour, HOUR_MS, SWELL_PLAY_MS, type Face } from "@/lib/faces";
import { snowSummary, type SnowSummary } from "@/lib/snowSummary";
import type { PickingInfo } from "@deck.gl/core";
import { buildSnowChips, placePoiChips, placeSummitLabels, regionalSummits, snowChipCharacterSet, snowChipLayer, snowDryLine, snowLabelSize, snowNameLayer, stableSnowChips, SNOW_CHIP_STYLES, type MapMark, type SnowChip, type SnowChipStyle } from "./snowChips";
import { RADAR_STALE_MIN, useRadar } from "@/lib/useRadar";
import { useWebcams } from "@/lib/useWebcams";
import { useMountainCams } from "@/lib/useMountainCams";
import { groupMountainCams, isMountainGroup, mountainIdOf, MOUNTAIN_CAM_ZOOM, MOUNTAIN_GROUP_PREFIX } from "@/lib/mountainCams";
import MountainPanel, { MountainPeek } from "./MountainPanel";
import BeachPanel, { BeachPeek, type BeachPlace } from "./BeachPanel";
import { OPEN_MOUNTAIN_EVENT } from "@/components/screen/SpotList";
import { useMountainSnow } from "@/components/mountains/useMountainSnow";
import { groupCams, groupPlays, type CamGroup, type Webcam } from "@/lib/webcams";
import { radar3dLayers, useRadar3d, RADAR3D_MAX_LIFT, RADAR3D_SYNC_MS } from "./radar3d";
import { useWeather, useWeatherPlanes } from "@/lib/useWeather";
import { tempAt, weatherFrameAt } from "@/lib/weatherGrid";
import { windFlow, type WindFlow, type WindTrip } from "./windFlow";
import FeatheredBitmapLayer from "./FeatheredBitmapLayer";
import { depthLift } from "./seafloorMesh";
import { seafloorLayer } from "./SeafloorLayer";
import RollingWavefrontsLayer from "./RollingWavefrontsLayer";
import { arcColor, cachedHeightImage, hsPeaks, PALETTES, type Contour, type HsPeak, type PaletteId } from "./swellChartLook";
import {cameraSites,type Site} from "@/lib/cameraSites";
import { setShelterLand } from "./shelter";
import { setSurfCoast } from "./surfZone";
import { FlowParticles, type DepthRaster, type FlowTrail, type RegionalWaves } from "./swellFlow";
import { arrowPaths, arrowSeeds, boxInside, flowLines, linePulses, padBox, LINE_GAP_S, LINE_PULSE_S, type ArrowPath, type ArrowSeed, type Box, type FlowLine, type Pulse } from "./swellStyles";
import { useSwellFlow } from "./useSwellFlow";
import { openStorm } from "@/lib/stormLink";
import type { Wavefield } from "@/lib/wavefield";
import { CollisionFilterExtension, MaskExtension, type CollisionFilterExtensionProps } from "@deck.gl/extensions";
import { declutter, mercX, mercY, type LabelBox, type WorldBox } from "./labelDeclutter";
import type { FeatureCollection } from "geojson";
import { loadOutline, loadShore, type OutlineData } from "./outlineData";
import { chunkShore, type RibbonChunk } from "./shoreChunks";
import type { Color, Layer } from "@deck.gl/core";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import DLayers, { DMapButtons } from "@/components/d/DLayers";
import { useSheetSlot } from "@/components/d/slot";
import { NE_RANGES } from "@/lib/answers";
import { ribbonColor, windAlignment, windTier, TIER, TIER_WORD, type Tier } from "@/lib/colors";
import { dayLabel } from "../mountains/mountainData";
import { snowDay, type Place } from "@/components/feed/model";
import { faceLabel, tempLabel, forecastTime as whenWord, heightNumber } from "@/lib/display";
import type { Unit } from "@/lib/units";
import { OCEAN_BBOX, REGION_ID, loadDepth, type DepthGrid, type RibbonFeature } from "@/lib/region";
import type { FlowField } from "@/lib/streamlines";

/** A region data file (public/data/<region>/), versioned by the ocean domain so a rebuilt file is never served stale. */
const readRegion = async (file: string) => { const r = await fetch(`/data/${REGION_ID}/${file}?v=${O.version}`); if (!r.ok) throw Error(file); return r.json(); };
const RADAR_ID = "radar-f:";   // radar layer ids: this prefix and the frame's scan time (or "ground", the 3D demo)
/**
 * The frame loop rebuilds its layers up to 30 times a second (every frame of a zoom): a layer handed a new data array, or a new
 * update trigger, lays out every row again (text, paths, icons). `keep(slot, deps, make)` returns the slot's last value while
 * its deps are the same values (by identity), so each layer's data only changes when what it shows does.
 */
function keeper() {
  const slots = new Map<string, { deps: unknown[]; v: unknown }>();
  return <T,>(slot: string, deps: unknown[], make: () => T): T => {
    const s = slots.get(slot);
    if (s && s.deps.length === deps.length && s.deps.every((d, i) => d === deps[i])) return s.v as T;
    const v = make(); slots.set(slot, { deps, v }); return v;
  };
}
const NO_GROUPS: CamGroup[] = [];
const NO_PINS: MapSpot[] = [];
/** how many of the ascending `zs` are at or below `z` */
/** a town in public/data/terrain/towns.json: rank 0 is the biggest, minZoom the zoom its name first shows */
interface TownLabel { name: string; position: [number, number]; minZoom: number; rank?: number }
/** a town's and a lake's key in the name layout (two towns can share a name: Manchester, NH and VT) */
const townKey = (d: { name: string; position: [number, number] }) => `t:${d.name}@${d.position[0]},${d.position[1]}`;
const lakeKey = (l: LakeLabel) => `l:${l.name}@${l.lon},${l.lat}`;
/** decimetres to metres: a plain loop (Float32Array.from with a map function calls it once per cell, 750,000 times) */
const tenths = (d: ArrayLike<number>) => { const out = new Float32Array(d.length); for (let k = 0; k < d.length; k++) out[k] = d[k] / 10; return out; };

export interface MapSpot { id: string; name: string; state: string; lat: number; lon: number; tier: Tier; score: number; face_ft: number; tp: number | null; dp: number | null; hs_m: number; windKts: number | null; windFrom: number | null; callout?: string }
export interface MapBuoy { id: string; lat: number; lon: number; ok: boolean; label: string }
interface DepthContour { geometry: { coordinates: [number, number][] }; properties: { depth_m: number; major: boolean; label: [number, number] | null } }
export type MapHover = { kind: "spot"; spot: MapSpot; x: number; y: number; ribbonAngle: number | null; ribbonTier: string | null } | { kind: "buoy"; buoy: MapBuoy; x: number; y: number };
interface Props {
  explorer?: ExplorerNav;
  forecastTime?: string | null; forecastBase?: string; forecastCycle?:string|null;
  spots: MapSpot[]; buoys: MapBuoy[]; wind: FlowField | null; windSea: FlowField | null; swell: FlowField | null; waves?: RegionalWaves | null; wavefield: Wavefield | null; ribbon: RibbonFeature[];
  /** swell chart colour ramp (PALETTES id), chosen in the top widget */
  palette?: string;
  readingPlace?: Place;
  onReading?: (reading: { id: string; time: string; face: Face; value: string } | null) => void;
  snowTarget?: string | null;
  onMountainFocus?: (id: string) => void;
  onHover: (h: MapHover | null) => void; selectedId: string | null; onSelect: (id: string | null) => void; flyTo: { lon: number; lat: number; key: number } | null; drawerOpen: boolean; onOverview: () => void;
  /** the break the top widget features (the selected one, else the day's best): the one pin named at the overview zoom */
  featuredId?: string | null;
  /** the viewer's unit: the size inside every pin */
  unit?: Unit;
  /** the viewer's position (Near me): a blue dot; a new key eases the map to it */
  here?: { lat: number; lon: number; key: number } | null;
  /** the rail's Near me button (the page asks the browser for the position) */
  onNearMe?: () => void;
  /** open this break's webcams once its cameras are known (the spot page's camera mark links here with ?cams=1) */
  openCamsFor?: string | null;
  /** the app's face (lib/faces.ts): a change applies the face's starting layers; the rail's switches stay free afterwards */
  face?: Face;
  onFace: (face: Face) => void;
  onRadarLabel: (label: string | null) => void;
  snowView: SnowView;
  setSnowView: React.Dispatch<React.SetStateAction<SnowView>>;
  /** the one clock ("B", Reed 2026-10-14): the hour the page has the swell and the pins on (ISO); the bar's forecast side shows
   *  it and asks for a new one through onPickTime (a whole hour) */
  clockTime?: string | null;
  onPickTime?: (t: number) => void;
  /** the swell run's span (epoch ms): the forecast side's track when the snow run is not on screen */
  swellRange?: { start: number; end: number } | null;
  /** the place sheet for the selected break (BeachPanel.tsx; the page builds it): drawn here in the mountain panel's place */
  place?: BeachPlace | null;
  onPlace?: { close: () => void; open: () => void; hours: () => void; charts: () => void; pickDay: (key: string) => void };
  /** a break's camera mark (on the map, in the top card, or ?cams=1): the sheet opens on that camera without moving the map */
  onOpenPlace?: (id: string, camId: string | null) => void;
  /** the snow headline for the top card (lib/snowSummary.ts) while snow is on and its run is in; null otherwise */
  onSnowSummary?: (s: SnowSummary | null) => void;
  /** the phone layout (components/d, D · "A + C", Reed 2026-10-18): Layers and Locate instead of the rail, the time bar in the
   *  sheet, quiet marks with the answer's breaks lit by name */
  phoneD?: boolean;
  /** the breaks the phone sheet's answer names at the shown hour: lit on the map */
  litIds?: ReadonlySet<string> | null;
  /** swell colours picked in the Layers sheet (the page keeps the pick) */
  onPalette?: (id: string) => void;
}
type Rect = [number, number, number, number];
/** One webcam marker: a beach, or below zoom 9 the beaches that sit closer than CAM_CLUSTER_PX on screen, led by one of them. */
interface CamMark { lon: number; lat: number; lead: CamGroup; groups: CamGroup[]; cams: number }

const O = OCEAN_BBOX;

/** The forecast breaks' own stretch of coast (this region's spots, data/spots.json): the first framing, and the rail's "Coast"
 *  fit. Before the spots arrive, the region's whole surf coast. */
const COAST_FALLBACK: LngLatBoundsLike = [[-71.95, 41.15], [-69.65, 43.85]];
const coastBounds = (spots: MapSpot[]): LngLatBoundsLike => {
  if (!spots.length) return COAST_FALLBACK;
  let w = Infinity, e = -Infinity, s = Infinity, n = -Infinity;
  for (const x of spots) { w = Math.min(w, x.lon); e = Math.max(e, x.lon); s = Math.min(s, x.lat); n = Math.max(n, x.lat); }
  return [[w - .06, s - .04], [e + .06, n + .04]];
};
/** Pins whose 44 px circles would overlap share one pin (layoutLabels). */
const CLUSTER_PX = 48;
/** Height of the app header (OverviewScreen measures it into --nesurf-top): the map fits below it. */
const headerTop = () => { const v = typeof document !== "undefined" ? parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--nesurf-top")) : NaN; return Number.isFinite(v) ? v : 107; };
/** What the phone sheet covers at the bottom of the window (components/d/DPhone.tsx publishes --d-foot), else 0: framing clears it. */
const dFoot = () => { const v = typeof document !== "undefined" ? parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--d-foot")) : NaN; return Number.isFinite(v) ? v : 0; };
const fitOpts = () => ({ padding: { top: headerTop() + 13, bottom: Math.max(64, dFoot() + 12), left: 8, right: 8 } });
/** Chrome over the map that pins and names must clear; the top widget is the whole band above --nesurf-top. */
const CHROME = ".d-top, .d-sheet:not([data-away]), .d-tabs, .d-mapbtns, .nesurf-rail, .nesurf-cam, .nesurf-drawer[aria-hidden='false'], .nesurf-spots[aria-hidden='false'], .nesurf-dock-toggle, .nesurf-dock > *, .nesurf-map .maplibregl-ctrl-attrib, .nesurf-radar, .nesurf-mpanel, .nesurf-mpeek[data-sheet]";
/** Width in CSS px of a line of text in a canvas font, cached: the map tags are sized without being shown. The cache clears
 *  whenever a web font finishes loading (text measured in the fallback font is wider or narrower). */
const textWidth = (() => {
  const cache = new Map<string, number>(); let ctx: CanvasRenderingContext2D | null = null;
  return (font: string, text: string, letterSpacing = 0) => {
    const k = `${font}|${text}`; let w = cache.get(k);
    if (w === undefined) {
      if (!ctx) { ctx = document.createElement("canvas").getContext("2d"); document.fonts?.addEventListener("loadingdone", () => cache.clear()); }
      if (!ctx) return text.length * 7;
      ctx.font = font; w = ctx.measureText(text).width + letterSpacing * text.length; cache.set(k, w);
    }
    return w;
  };
})();
/** deck.gl draws text from a glyph atlas it builds once per font and never rebuilds (font-atlas-manager.js keys it on the family
 *  string alone): built before Geist arrives, every name on the map stays in the fallback font for the visit. So the map's text
 *  waits for the stylesheet and the three weights it uses, 3 s at most (then the fallback it is). */
function barlowLoaded(): Promise<void> {
  if (typeof document === "undefined" || !document.fonts) return Promise.resolve();
  const link = document.querySelector<HTMLLinkElement>('link[rel="stylesheet"][href*="fonts.googleapis.com"]');
  const sheet = !link || link.sheet ? Promise.resolve() : new Promise<void>((r) => { link.addEventListener("load", () => r(), { once: true }); link.addEventListener("error", () => r(), { once: true }); });
  const faces = () => Promise.all(["600 12px Geist", "700 12px Geist", "800 12px Geist"].map((f) => document.fonts.load(f))).then(() => undefined);
  return Promise.race([sheet.then(faces), new Promise<void>((r) => setTimeout(r, 3000))]).catch(() => undefined);
}
/** Chrome that is on screen: not hidden, faded out, or inside a closed popover (a closed <details> keeps its layout box). Safari
 *  before 17.4 has no checkVisibility (calling it threw on every frame there): its layout boxes, visibility and opacity instead. */
const onScreen = (el: Element) => {
  if (typeof el.checkVisibility === "function") return el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  const s = getComputedStyle(el);
  return el.getClientRects().length > 0 && s.visibility !== "hidden" && s.opacity !== "0";
};
/** The right edge of the spot list when it stands at the left of the map (not the phone sheet), else 0: framing clears it. */
const leftPanelEdge = () => {
  const p = document.querySelector<HTMLElement>(".nesurf-spots[aria-hidden='false']"); if (!p || !onScreen(p)) return 0;
  const r = p.getBoundingClientRect(); return r.width < window.innerWidth * .6 ? r.right : 0;
};
/** The top of what stands along the foot of the map (the time bar, the Places/Charts pills), else the map's foot. */
const footTop = (h: number) => {
  let y = h;
  for (const el of document.querySelectorAll<HTMLElement>(".nesurf-radar, .nesurf-pills, .d-sheet:not([data-away]), .d-tabs")) { if (!onScreen(el)) continue; const r = el.getBoundingClientRect(); if (r.height) y = Math.min(y, r.top); }
  return y;
};
/** The part of the map no panel covers: below the top widget, left of the rail and the side drawer, right of the webcam
 *  panel, above a bottom sheet (a panel wider than 60 % of the map). */
function openBand(w: number, h: number) {
  if (document.querySelector(".ne-explorer")) return { left:0, top:58, right:w - 52, bottom:h - 48 };
  const b = { left: 0, top: headerTop(), right: w, bottom: h };
  for (const el of document.querySelectorAll<HTMLElement>(".nesurf-rail, .nesurf-cam, .nesurf-drawer[aria-hidden='false'], .nesurf-spots[aria-hidden='false'], .d-sheet:not([data-away]), .d-tabs")) {
    const r = el.getBoundingClientRect(); if (!r.width || !onScreen(el)) continue;
    if (r.width > w * .6) b.bottom = Math.min(b.bottom, r.top);
    else if (r.left > w / 2) b.right = Math.min(b.right, r.left);
    else b.left = Math.max(b.left, r.right);
  }
  return b;
}
const maskExtension = new MaskExtension();
const contourCollision = new CollisionFilterExtension();
// fixed glyph set for town names (ASCII + the accents in towns.json): "auto" builds a 0-px-tall atlas before the data loads
const TOWN_CHARS = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)).join("") + "éèêëàâçôûüîïœÉÈÊÀÂÇÔÛÎ’";
/** Video-camera glyph for the webcam markers (white, tinted by the layer). */
const CAM_PATH = "M3.5 7h10a2 2 0 0 1 2 2v1.3l4.3-2.7a.6.6 0 0 1 .9.5v7.8a.6.6 0 0 1-.9.5l-4.3-2.7V15a2 2 0 0 1-2 2h-10a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2z";
const CAM_ICON = { url: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' width='64' height='64' viewBox='0 0 24 24'><path fill='white' d='${CAM_PATH}'/></svg>`)}`, width: 64, height: 64, mask: true };
/** View cone: a soft fan with its apex at the bottom centre and a faint rim, laid flat on the water in the direction the camera
 *  looks. A mask (alpha only, tinted by the layer): a coloured icon's edges come out premultiplied, so its warm tint read as olive. */
const CAM_CONE = { url: `data:image/svg+xml;charset=utf-8,${encodeURIComponent("<svg xmlns='http://www.w3.org/2000/svg' width='128' height='128' viewBox='0 0 128 128'><defs><radialGradient id='g' cx='64' cy='128' r='124' gradientUnits='userSpaceOnUse'><stop offset='0' stop-color='#fff' stop-opacity='.55'/><stop offset='.45' stop-color='#fff' stop-opacity='.22'/><stop offset='1' stop-color='#fff' stop-opacity='0'/></radialGradient></defs><path d='M64 128 L14 24 A118 118 0 0 1 114 24 Z' fill='url(#g)'/><path d='M14 24 A118 118 0 0 1 114 24' fill='none' stroke='#fff' stroke-opacity='.5'/></svg>")}`, width: 128, height: 128, anchorY: 128, mask: true };
const CAM_CLUSTER_PX = 28;
/** phone-width screens: the mountain peek card sits at the foot of the screen instead of on the map */
const NARROW_MQ = "(max-width: 700px)";
const subscribeNarrow = (cb: () => void) => { const mq = window.matchMedia(NARROW_MQ); mq.addEventListener("change", cb); return () => mq.removeEventListener("change", cb); };
/** Webcam markers for this zoom. Below zoom 9, beaches closer than CAM_CLUSTER_PX (in world pixels, so panning never
 *  regroups them) share one marker, led by the open beach, else the one with the most cameras that play here. */
function camMarks(groups: CamGroup[], zoom: number, openId: string | null): CamMark[] {
  const world = 512 * 2 ** zoom;
  const px = (g: CamGroup) => { const s = Math.sin((g.lat * Math.PI) / 180); return [((g.lon + 180) / 360) * world, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * world]; };
  const rank = (g: CamGroup) => (g.cams.some(c=>c.id===openId) ? 2e3 : 0) + (groupPlays(g) ? 1e3 : 0) + g.cams.length;
  const out: Array<CamMark & { at: number[] }> = [];
  for (const g of [...groups].sort((a, b) => rank(b) - rank(a))) {
    const at = px(g), near = zoom < 15 ? out.find((c) => Math.hypot(c.at[0] - at[0], c.at[1] - at[1]) < (zoom<9 ? CAM_CLUSTER_PX : 20)) : undefined;
    if (near) { near.groups.push(g); near.cams += g.cams.length; }
    else out.push({ lon: g.lon, lat: g.lat, lead: g, groups: [g], cams: g.cams.length, at });
  }
  return out;
}
const camChip = (g: CamGroup, open: boolean) => `<button class="nesurf-spot-cam" data-cam="${esc(g.id)}" aria-pressed="${open}" aria-label="${esc(`Live webcams at ${g.title} (${g.cams.length})`)}"><svg width="13" height="13" viewBox="0 0 24 24"><path fill="currentColor" d="${CAM_PATH}"/></svg>${g.cams.length > 1 ? g.cams.length : ""}</button>`;
const OCEAN_CLIP = { extensions: [maskExtension], maskByInstance: false };
/** Model matrix that scales z only: lake labels carry the water surface height in metres and follow the relief lift. */
const zScale = (s: number) => new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, s, 0, 0, 0, 0, 1]);
const TERRAIN_CLIP = { extensions: [maskExtension], maskInverted: true, maskByInstance: false };
// Mask outline detail per zoom (workers/build_mask_lods.py). deck re-renders a mask on every camera frame once it is larger
// than twice the view, drawing all of its triangles; the full land + ocean outlines (576 k points) halved the tilted
// view's frame rate while panning. The lighter copies stay under a pixel of error where they are used.
const MASK_LODS = ["lo", "mid", "full"] as const;
type MaskLod = (typeof MASK_LODS)[number];
const maskLodFor = (zoom: number): MaskLod => (zoom < 9 ? "lo" : zoom < 11.5 ? "mid" : "full");
/** The wanted detail if loaded, else the nearest loaded one (finer first). */
function pickLod(set: Partial<Record<MaskLod, unknown>>, want: MaskLod): MaskLod | null {
  const i = MASK_LODS.indexOf(want);
  for (const k of [...MASK_LODS.slice(i), ...MASK_LODS.slice(0, i).reverse()]) if (set[k]) return k;
  return null;
}
// Base map: background only. Everything visible is drawn by deck.gl on top (land, seabed, swell), which covers the whole
// map extent; the former region vector tiles and the MapLibre hillshade were fully hidden underneath yet still downloaded
// tiles and re-rendered the hillshade on every camera frame.
const STYLE: StyleSpecification = {
  version: 8, glyphs: "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf",
  sources: {},
  layers: [
    { id: "bg", type: "background", paint: { "background-color": "#142c3b" } },
    { id: "deck-anchor", type: "background", paint: { "background-opacity": 0 } },   // L1 + L2 (deck.gl) interleave before this
    { id: "deck-top", type: "background", paint: { "background-opacity": 0 } },      // L4 deck layers interleave before this
  ],
};
setWorkerUrl("/vendor/maplibre/maplibre-gl-worker.mjs");

/** Video-camera glyph on a pin's badge (a beach with webcams). */
const CAM_BADGE = `<svg width="11" height="11" viewBox="0 0 24 24" aria-hidden="true"><path fill="#1c1204" d="${CAM_PATH}"/></svg>`;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c] as string));
const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const STREAK_LOOP = 36, STREAK_TRAIL = 7;   // points between streak heads on one line · streak length in points
type Comet<T extends { path: [number, number][]; phase: number }> = T & { shift: number; times: number[] };
/** Emit each line in LOOP-spaced copies so streaks flow seamlessly as currentTime wraps (a copy's head lands where the next started). */
function comets<T extends { path: [number, number][]; phase: number }>(lines: T[], loop: number, trail: number): Comet<T>[] {
  const out: Comet<T>[] = [];
  for (const l of lines) {
    const times: number[] = l.path.map((_, i) => i), total = times[times.length - 1], copies = Math.ceil((total + trail) / loop) + 1;
    for (let j = 0; j < copies; j++) out.push({ ...l, times, shift: l.phase * loop - j * loop });
  }
  return out;
}
/** Streak colour: the legend's Hs anchors (3 / 6 / 10 / 16 ft). */
const streakColor = (hsM: number): [number, number, number] => { const ft = hsM * 3.28084; return ft < 3 ? [61, 205, 215] : ft < 6 ? [120, 232, 239] : ft < 10 ? [168, 237, 247] : [224, 250, 255]; };
/** Metres per CSS pixel at this zoom and latitude (512 px tiles). */
const metresPerPixel = (zoom: number, lat: number) => (40075016.686 * Math.cos((lat * Math.PI) / 180)) / (512 * Math.pow(2, zoom));
const clockFmt = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" });
const clockNY = (t: number) => clockFmt.format(new Date(t));
/** Ping cycle for the buoy network: ring radius grows 6 → 30 px and fades out; each station is offset by a hash of its id so they do not blink in unison. */
const PING_S = 2.4;
const pingPhase = (id: string, t: number) => { let h = 0; for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0; return ((t / PING_S) + (h % 97) / 97) % 1; };
const pingProps = (t: number) => ({
  getRadius: (b: MapBuoy) => 6 + 24 * pingPhase(b.id, t),
  getLineColor: (b: MapBuoy): Color => { const p = pingPhase(b.id, t); return [92, 255, 150, Math.round(220 * (1 - p) * (1 - p))]; },
});
/** Per-train tint by period class: wind sea white, mid-period cyan, long-period groundswell blue (mixed 40 % into the Hs colour). */
const trainTint = (tp: number): [number, number, number, number] => tp < 7 ? [0.96, 0.98, 1.0, 0.4] : tp < 11 ? [0.2, 0.9, 1.0, 0.35] : [0.45, 0.6, 1.0, 0.45];

export default function MarineMap({ explorer, readingPlace, onReading, snowTarget, onMountainFocus, palette: paletteProp, forecastTime=null, forecastBase="/cache", forecastCycle=null, spots, buoys, wind, swell, waves=null, wavefield, ribbon, onHover, selectedId, onSelect, flyTo, drawerOpen, onOverview, featuredId=null, unit="ft", here=null, onNearMe, openCamsFor=null, face="surf", snowView, setSnowView, onFace, onRadarLabel, clockTime=null, onPickTime, swellRange=null, place=null, onPlace, onOpenPlace, onSnowSummary, phoneD = false, litIds = null, onPalette }: Props) {
  const unified = !!explorer;
  const { view: preference, change:changeView } = useMapViews(face);
  // Framing the whole Northeast is a temporary, north-up overview. A tilted
  // camera's narrower safe bounds cannot show the shoreline and mountains at once.
  const [overview, setOverview] = useState(false);
  const beyondRegion = unified && !!readingPlace && !fitsRegion(readingPlace);
  const flatOnly = unified && !!readingPlace && !fitsRegion(readingPlace,true);
  const display = overview || flatOnly ? { ...preference, tilted:false } : preference;
  const change: typeof changeView = patch => {
    if (patch.tilted != null) setOverview(false);
    changeView(patch);
  };
  const profile = unified && display.layout === "profile";
  const [terrainOnly, setTerrainOnly] = useState(false);
  // The explorer's layer buttons are temporary. Preserve saved preferences for the legacy map.
  const [depthOn, setBathy] = useState(() => !unified && platform.preferences.get("ne-surf-bathy") === "on");
  const [showTrails, setShowTrails] = useState(true);
  const [runIndex,setRunIndex] = useState<number | null>(null);
  const [cameras, setCameras] = useState(true);
  const [swellOn, setSwellOn] = useState(() => faceLayers(face).swell && (unified || platform.preferences.get("ne-surf-swell") !== "off"));
  const seabed = unified && face === "surf" && depthOn && !swellOn;
  const [tap, setProbe] = useState<Tap | null>(null);
  const [fraction, setFraction] = useState(.5);
  const [inspectionKey, setInspectionKey] = useState("");
  const currentKey = face + "/" + (readingPlace?.id ?? "");
  if (inspectionKey !== currentKey) {
    setInspectionKey(currentKey);
    setOverview(false);
    setRunIndex(null);
    setProbe(null);
    setFraction(.5);
  }
  const terrainSample = useTerrainProbe(face === "snow" || seabed ? tap : null, seabed);
  const probe = terrainSample?.point ?? tap?.point ?? null;
  const { chart } = useSwellChart(forecastBase, face === "surf" ? forecastTime : null, forecastCycle);
  // Overview look: "chart" (default) = Hs colour field + flowing swell trails refracted over the bathymetry, as on surf charts;
  // "streaks" (?look=streaks) = the earlier direction streaks over the bathymetry.
  const [look] = useState<"chart" | "streaks">(() => (typeof window !== "undefined" && new URLSearchParams(window.location.search).get("look") === "streaks" ? "streaks" : "chart"));
  // Crest phase source: "local" = per-cell plane waves blended as phasors (raw NOAA dp/tp/hs, no refraction);
  // "eikonal" (?phase=eikonal) = level sets of the backend travel-time field.
  // Default: the single backend eikonal field with the coastal continuation — one clean crest system. Trains and the
  // per-cell plane-wave mode stay reachable in development (?phase=trains, ?phase=local) but are not the default: they read as clutter.
  const [phaseMode] = useState<"trains" | "local" | "eikonal">(() => { const q = typeof window !== "undefined" && process.env.NODE_ENV !== "production" ? new URLSearchParams(window.location.search).get("phase") : null; return q === "trains" || q === "local" ? q : "eikonal"; });
  // The coastal crest solve (useSwellField, with its SWAN and travel-time inputs) feeds only the crest layers of the streaks look
  // and the development phase modes: the default chart look never draws it, so there it is not fetched, decoded or solved
  const needField = face === "surf" && (look !== "chart" || phaseMode !== "eikonal");
  const swan = useSwanPreview(needField);
  const swanUse = useMemo(() => swanStatus(swan, chart?.reference ? null : forecastTime, forecastCycle), [swan, chart?.reference, forecastTime, forecastCycle]);
  const ANIMS = { still: "Height", arrows: "Swell arrows", lines: "Flow lines", trails: "Slow trails" } as const;
  type AnimId = keyof typeof ANIMS;
  const [flowStyle,setFlowStyle] = useState<AnimId | "auto">(() => {
    const q = typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("anim") : null;
    return q && Object.hasOwn(ANIMS,q) ? q as AnimId : "auto";
  });
  const anim = flowStyle === "auto" ? (unified && display.tilted ? "arrows" : "still") : flowStyle;

  // The 90 m depth grid feeds only the optional refraction solvers. The normal
  // height chart and the independent seabed overlay both use rendered tiles.
  const [depth, setDepth] = useState<DepthGrid | null>(null);
  const needDepth = needField || (face === "surf" && swellOn && anim !== "still");
  useEffect(() => {
    if (!needDepth || depth) return;
    let live = true;
    loadDepth().then(grid => { if (live) setDepth(grid); }).catch(() => {});
    return () => { live = false; };
  }, [needDepth, depth]);
  const depthData = useMemo(() => depth ? { lat0: depth.lat0, lon0: depth.lon0, res: depth.res, nlat: depth.nlat, nlon: depth.nlon, data: depth.data } : null, [depth]);
  // Offshore source of truth: the backend metric eikonal (workers/nesurf/wide_wavefield.py) — plane waves injected from the
  // deep-ocean boundary along NOAA's swell direction, so crests propagate from the open sea toward the coast and no level set
  // can close on itself. The client worker now solves only the coastal nest (wantWide: false).
  const { field: wideWavefield } = useWideWavefield(forecastBase, needField || (face === "surf" && process.env.NEXT_PUBLIC_OCEAN_CACHE_BASE) ? forecastTime : null);
  // The backend travel time, decoded once per frame, is the coastal solver's boundary condition: the nest and the CRM
  // refinement continue the same wavefronts the offshore texture draws, so the collar blend joins one field to itself.
  const boundary = useMemo(() => { if (!needField || !wideWavefield) return null; const d = decodeTravelTime(wideWavefield.image, wideWavefield.tScale); return d ? { ...d, bounds: wideWavefield.bounds } : null; }, [needField, wideWavefield]);
  // Wave trains: every NOAA partition of the global frame, cropped to the offshore domain; the ETOPO geometry (depth + shoreline distance) decoded once
  const ocean = useOceanFrame(face === "surf" && phaseMode === "trains" ? forecastTime : null);   // root cache: the global frames are swapped in after each publish
  const etopo = useMemo(() => { if (phaseMode !== "trains" || !wideWavefield?.geometry) return null; const g = decodeGeometry(wideWavefield.geometry); return g ? { ...g, bounds: wideWavefield.bounds } : null; }, [phaseMode, wideWavefield]);
  const trainsInput = useMemo(() => (phaseMode === "trains" && ocean.frame && etopo ? { etopo, trains: cropOceanFrame(ocean.frame, etopo.bounds) } : null), [phaseMode, ocean.frame, etopo]);
  const fieldInput = useMemo(() => ({
    key: `${chart?.file ?? "-"}|${chart?.cycle ?? "-"}|${swanUse.usable && swan ? swan.validTime : "none"}|${depthData ? 1 : 0}|${wideWavefield?.step.file ?? "-"}|${phaseMode}|${trainsInput ? ocean.frame?.step.file : "-"}`,
    wide: chart?.grid ?? null, child: swanUse.usable && swan ? swan.child : null, parent: swanUse.usable && swan ? swan.parent : null, depth: depthData, wantWide: false, boundary, wantLocal: phaseMode === "local", trains: trainsInput,
  }), [chart?.file, chart?.cycle, chart?.grid, swan, swanUse.usable, depthData, boundary, wideWavefield?.step.file, phaseMode, trainsInput, ocean.frame?.step.file]);
  const { field } = useSwellField(boundary && (phaseMode !== "trains" || trainsInput) ? fieldInput : { ...fieldInput, wide: null });
  const coastal = field?.coastal ?? null;
  // Direction streaks: NOAA's propagation direction per cell for the selected hour. Inside the ocean domain the regional
  // 3-hourly WW3 field (`swell`, primary partition); outside it the global 0.25° chart (dominant component). Evenly spaced
  // streamlines in two density tiers; the renderer thins by zoom. Motion shows direction only, not wave speed.
  const flow = useMemo<FlowSampler | null>(() => {
    const g = chart?.grid; if (!g) return null;
    const wideAt = (lat: number, lon: number) => sampleGrid(g, lat, lon, 1);
    const inDomain = (lat: number, lon: number) => Math.min(lon - O.west, O.east - lon, lat - O.south, O.north - lat);
    const field: FlowSampler = { at(lat, lon) {
      const d = inDomain(lat, lon), w = swell ? clamp01(d / 0.2) : 0;
      const r = w > 0 ? swell!.at(lat, lon) : null, c = wideAt(lat, lon);
      if (!r && !c) return null;
      if (r && (!c || w >= 1)) return { u: r.u, v: r.v, hs: r.speed, tp: c?.tp ?? 9, res: 0.05 };
      if (!r) return c;
      const u = r.u * w + c!.u * (1 - w), v = r.v * w + c!.v * (1 - w), m = Math.hypot(u, v) || 1;
      return { u: u / m, v: v / m, hs: r.speed * w + c!.hs * (1 - w), tp: c!.tp, res: 0.05 * w + 0.25 * (1 - w) };
    } };
    return field;
  }, [chart?.grid, swell]);
  const chartGrid = chart?.grid ?? null;
  // Colour ramp for the swell chart: the top widget's colour option (page.tsx), so the widget and the map always match
  const palette: PaletteId = paletteProp && paletteProp in PALETTES ? paletteProp : "forecast";   // chosen in the top widget, shared with it
  // Land colours: ?land=<id> (URL only)
  const [landId] = useState<LandPaletteId>(() => { const q = typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("land") : null; return q && q in LAND_PALETTES ? (q as LandPaletteId) : "graphite"; });
  const land = LAND_PALETTES[landId] as (typeof LAND_PALETTES)[LandPaletteId] & { dark?: boolean };
  const stops = PALETTES[palette].stops;
  // Height shading is the default. Legacy ?anim=fronts also uses this clean view.
  // Flow direction: NOAA's direction offshore, refracted over the bathymetry by averaged rays (see swellFlow.ts).
  // Fine = the NH CRM 90 m grid; coarse = the backend ETOPO geometry over the New England window.
  const fineRaster = useMemo<DepthRaster | null>(() => depth ? { x0: depth.lon0, y0: depth.lat0, res: depth.res, nx: depth.nlon, ny: depth.nlat, depth: tenths(depth.data) } : null, [depth]);
  const wideGeometry = wideWavefield?.geometry ?? null, wideBounds = wideWavefield?.bounds ?? null;
  const coarseRaster = useMemo<DepthRaster | null>(() => {
    if (!wideGeometry || !wideBounds) return null; const g = decodeGeometry(wideGeometry); if (!g) return null;
    const [w, s, e] = wideBounds, res = (e - w) / g.nx, out = new Float32Array(g.nx * g.ny);
    for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) out[j * g.nx + i] = g.sdf[(g.ny - 1 - j) * g.nx + i] < 0 ? 0 : g.depth[(g.ny - 1 - j) * g.nx + i];
    return { x0: w + res / 2, y0: s + res / 2, res, nx: g.nx, ny: g.ny, depth: out };
  }, [wideGeometry, wideBounds]);
  // Drawn flow: the dominant train everywhere (regional WW3 partitions inside its grid, chart outside), refracted near shore in a worker
  const swellFlow = useSwellFlow(face === "surf" && swellOn && look === "chart" && anim !== "still", waves, chartGrid, fineRaster, coarseRaster);
  const flowAt = swellFlow?.at ?? null;
  const chartFile = chart ? `${chart.cycle}/${chart.file}` : null;
  const heightField = useMemo(() => (look === "chart" && chartGrid && chartFile ? cachedHeightImage(`${chartFile}|${palette}`, chartGrid, stops) : null), [look, chartGrid, chartFile, palette, stops]);
  const peaks = useMemo<HsPeak[]>(() => (look === "chart" && chartGrid ? hsPeaks(chartGrid) : []), [look, chartGrid]);
  const streaks = useMemo<SwellLine[]>(() => {
    const g = chart?.grid; if (!g || !flow || look !== "streaks") return [];
    const inDomain = (lat: number, lon: number) => Math.min(lon - O.west, O.east - lon, lat - O.south, O.north - lat);
    const field = flow;
    const PAD = 1.2;   // the dense tier extends this far beyond the domain, thinning with distance
    const lines = tieredStreamlines(field, [
      { bounds: gridBounds(g), spacingDeg: 0.42, separationDeg: 0.42, maxLenM: 260000, rank: [0, 0.5], tier: 0 },
      { bounds: [O.west - PAD, O.south - PAD, O.east + PAD, O.north + PAD], spacingDeg: 0.09, separationDeg: 0.09, maxLenM: 60000, rank: [0.5, 1], tier: 1 },
    ], 23);
    // outside the domain keep a fraction of the dense lines that falls off with distance (stable per line, so the set does not flicker between frames)
    return lines.filter((l, i) => {
      if (l.tier !== 1) return true;
      const m = l.path[Math.floor(l.path.length / 2)], d = -inDomain(m[1], m[0]);
      if (d <= 0) return true;
      const h = ((i * 2654435761) >>> 0) / 4294967296;
      return h < Math.pow(1 - Math.min(1, d / PAD), 1.5);
    });
  }, [chart?.grid, flow, look]);
  const streakComets = useMemo(() => comets(streaks, STREAK_LOOP, STREAK_TRAIL), [streaks]);
  const incoming = useMemo<[number, number]>(() => { const a = ((wideWavefield?.step.dir_from_deg ?? 0) * Math.PI) / 180; return [-Math.sin(a), -Math.cos(a)]; }, [wideWavefield?.step.dir_from_deg]);
  // the layers start from the face (lib/faces.ts): Surf = the swell, Snow = the mountain snow, Weather = the wind. The radar starts
  // with none of them: it comes on only when the viewer turns it on (Reed 2026-10-15: "it needs to only be turned on when clicked")
  const [radarOn, setRadarOn] = useState(() => faceLayers(face).radar);
  // the Weather face's wind (comets along the 10 m wind) and temperature (2 m, coloured) — workers/nesurf/fetch_weather.py
  const [windOn, setWindOn] = useState(() => faceLayers(face).wind);
  const [tempOn, setTempOn] = useState(() => faceLayers(face).temp);
  // Snow mode (F-C; docs/snow-design.md 5.1-5.5): the Snow face, or `?snow=1` (old links); `&m=<id>` flies to a mountain.
  // Its clock is the app's one clock (clockTime / onPickTime), clamped into the run for the field.
  const snowOn = face === "snow";
  // F7: snow has its own manifest under /cache/snow (never the wave run's folder that `forecastBase` names)
  const [snowBase] = useState(() => snowSourceBase(typeof window !== "undefined" ? new URLSearchParams(window.location.search) : null));
  // how dry mountains read (snowChips.ts SnowChipStyle): "poi" = one mark per mountain, a dot or its camera pin on the summit with
  // the short name beside it (Reed, 2026-10-13: names, then "less cluttered"); `?chips=` still shows the others
  const [chipStyle] = useState<SnowChipStyle>(() => { const v = new URLSearchParams(window.location.search).get("chips"); return v && (SNOW_CHIP_STYLES as readonly string[]).includes(v) ? (v as SnowChipStyle) : "poi"; });
  // the forecast side's own clock (epoch ms) while this bar is scrubbing or playing ahead of the page; null = the page's clock
  const [snowPick, setSnowPick] = useState<number | null>(null);
  const [mtnsOpen, setMtnsOpen] = useState(false);
  // Radar overlay: NOAA MRMS in Nor’easter’s colours, a frame every 2 minutes for the last 2 hours (workers/nesurf/fetch_radar.py).
  // Frames are preloaded; the newest shows unless the loop plays or a frame is picked.
  const { radar, failed: radarFailed } = useRadar(radarOn);
  const radarLive = radar && radar.frames.length > 0 && radar.ageMin <= RADAR_STALE_MIN ? radar : null;   // fresh frames, or null
  const radarShown = radarLive !== null;
  const [radarPick, setRadarPick] = useState<number | null>(null);   // null = follow the newest frame
  const [radarImages, setRadarImages] = useState<Map<string, HTMLImageElement>>(() => new Map());
  const radarRequested = useRef(new Set<string>());
  const redrawRef = useRef<() => void>(() => {});
  const [legacyTilt, setTilted] = useState(false);
  const tilted = unified ? display.tilted : legacyTilt;
  const [wxPlaying, setWxPlaying] = useState(false);   // Play runs whichever side the thumb is on
  // development only: a past storm (radar3d.ts) in place of the live scan, with that scan's own flat radar under it:
  // ?r3dsrc=demo a summer thunderstorm, ?r3dsrc=snow a winter snowstorm
  const [r3dDemo] = useState<string | null>(() => {
    if (process.env.NODE_ENV === "production" || typeof window === "undefined") return null;
    const v = new URLSearchParams(window.location.search).get("r3dsrc");
    return v === "demo" || v === "snow" ? `radar3d-${v}` : null;
  });
  const radar3dFeed = useRadar3d(radarOn && (tilted || (profile && face === "weather")), r3dDemo ?? "radar3d");
  const radar3d = radar3dFeed.vol;
  const [forceLatest,setForceLatest] = useState(false);
  const scanIndex = unified && radarLive && radar3dFeed.staleAt == null && (tilted || (profile && face === "weather"))
    ? matchingScan(radarLive.frames,radar3d?.validTime) : -1;
  const follow3D = !forceLatest && !wxPlaying && radarPick == null && scanIndex >= 0;
  const radarIndex = follow3D ? scanIndex : radar ? Math.min(radarPick ?? radar.frames.length - 1, radar.frames.length - 1) : -1;
  const radarFrameT = radarLive ? radarLive.frames[radarIndex].t : null;
  // One timeline for the radar and the snow forecast (WeatherBar.tsx, lib/weatherTimeline.ts; "B · One timeline, one Now", Reed
  // 2026-10-14): "now" is the newest radar frame while the radar shows, else the wall clock to the minute. The thumb is on one side
  // at a time: the radar side paints the radar (with snow on, the snow-level line only), the forecast side paints the forecast snow.
  const [clockNow, setClockNow] = useState(() => Date.now());
  useEffect(() => { if (!snowOn && !unified) return; const id = window.setInterval(() => setClockNow(Date.now()), 60_000); return () => window.clearInterval(id); }, [snowOn, unified]);
  const nowT = radarLive ? radarLive.frames[radarLive.frames.length - 1].t : clockNow;
  // the side the thumb starts on: the forecast when the page opens on an hour ahead (a shared link's ?t=), else the radar
  const [wxSide, setWxSide] = useState<"radar" | "forecast">(() => (clockTime && Date.parse(clockTime) - Date.now() > 30 * 60_000 ? "forecast" : "radar"));
  const side: "radar" | "forecast" = radarShown ? wxSide : "forecast";

  useEffect(() => {
    onRadarLabel(side === "radar" && radarFrameT !== null ? "Radar · " + clockNY(radarFrameT) : null);
  }, [side, radarFrameT, onRadarLabel]);
  const radarPlaying = wxPlaying && side === "radar", fcPlaying = wxPlaying && side === "forecast";
  // A decoded full-size frame is tens of MB. Start with the selected scan, and
  // keep only its neighbours and a short look-ahead for a playing loop.
  useEffect(() => {
    const frames = radarLive && side === "radar" ? radarLive.frames : [];
    const offsets = radarPlaying ? [0,1,2,3,4,-1] : [0,1,-1];
    const wanted = new Set(offsets.flatMap(offset => {
      const f = frames[(radarIndex + offset + frames.length) % frames.length];
      return f ? [f.url] : [];
    }));
    for (const u of radarRequested.current) if (!wanted.has(u)) radarRequested.current.delete(u);
    // Batch evictions with image arrivals and release the last window on switch-off.
    queueMicrotask(()=>setRadarImages(prev=>[...prev.keys()].every(u=>wanted.has(u))?prev:new Map([...prev].filter(([u])=>wanted.has(u)))));
    for (const url of wanted) {
      if (radarRequested.current.has(url)) continue;
      radarRequested.current.add(url);
      const img = new Image(); img.crossOrigin = "anonymous"; img.decoding = "async"; img.src = url;
      const arrived = () => {
        if (radarRequested.current.has(url)) setRadarImages(prev => new Map(prev).set(url,img));
      };
      img.decode().then(arrived, () => {
        if (img.complete && img.naturalWidth > 0) arrived();
        else radarRequested.current.delete(url);
      });
    }
  }, [radarLive, radarIndex, side, radarPlaying]);

  // The one clock ("B · One clock for everything", Reed 2026-10-14). The page owns it (clockTime: the hour the swell and the pins are
  // on); this bar's forecast side shows it and sets it (onPickTime). While scrubbing or playing, snowPick is the thumb's own
  // hour so the picture never waits for the round trip; the hour this bar sent up is not taken back from the echo, and any
  // other change of the page's clock (the top card's days, the drawer's hours) takes the thumb along.
  const pageT = clockTime ? Date.parse(clockTime) : NaN;
  const [sent, setSent] = useState<number | null>(null);   // the hour this bar last sent up
  const [prevClock, setPrevClock] = useState(clockTime);
  if (clockTime !== prevClock) {
    setPrevClock(clockTime);
    if (Number.isFinite(pageT) && pageT !== sent) { setSnowPick(null); if (pageT - nowT > 30 * 60_000) setWxSide("forecast"); }   // an hour ahead: the thumb goes to it
  }
  const fcPick = snowPick ?? (Number.isFinite(pageT) ? pageT : nowT);
  const fcPickRef = useRef(fcPick), onPickTimeRef = useRef(onPickTime);
  useEffect(() => { fcPickRef.current = fcPick; onPickTimeRef.current = onPickTime; });
  const sendClock = (h: number) => { setSent(h); onPickTimeRef.current?.(h); };
  // While the bar is dragged its thumb and this map follow every frame, and the page (pins, swell, drawer, the address) follows
  // at most every 120 ms, landing on the last hour: one page render per hour crossed was most of a drag's cost
  const clockSend = useRef({ timer: 0, last: 0, next: null as number | null });
  const sendClockSoon = (h: number) => {
    const c = clockSend.current, now = performance.now();
    if (now - c.last >= 120) { window.clearTimeout(c.timer); c.timer = 0; c.next = null; c.last = now; sendClock(h); return; }
    c.next = h;
    if (!c.timer) c.timer = window.setTimeout(() => { c.timer = 0; const v = c.next; c.next = null; if (v !== null) { c.last = performance.now(); sendClock(v); } }, 120 - (now - c.last));
  };
  useEffect(() => {
    const clock = clockSend.current;
    return () => { window.clearTimeout(clock.timer); clock.timer = 0; clock.next = null; };
  }, [face]);
  // a new run (or the first), kept as state so the field can be asked for the radar side's hour below
  const [prevSnowIndex, setPrevSnowIndex] = useState<SnowIndex | null>(null);
  // on the radar side the field follows the radar frame's hour (clamped into the run) and paints only the snow-level line
  const [snowRetry, setSnowRetry] = useState(0);
  const targetTime = side === "radar" && radarFrameT !== null ? radarFrameT : fcPick;
  const snowFieldTime = prevSnowIndex ? clampSnowTime(prevSnowIndex, targetTime) : targetTime;
  const snowField = useSnowField(snowOn, snowBase, snowFieldTime, { ...snowView, playing: fcPlaying && snowOn, paintOn: !terrainOnly && side === "forecast" }, snowRetry);
  const snowReady = useSyncExternalStore(subscribeSnow, snowDisplayed, () => null);
  const snowPending = snowOn && !terrainOnly && (!snowReady || snowReady.t !== snowFieldTime || snowReady.show !== snowView.show);
  const snowFailed = snowField.error || snowGpuSupported() === false ||
    (snowView.show === "ground" && snowField.frame?.show === "ground" && !snowField.frame.ground);
  const snowIndex = snowField.index, snowPoints = snowField.points;
  if (snowIndex !== prevSnowIndex) setPrevSnowIndex(snowIndex);
  // Never use the swell timeline as a placeholder while snow is loading.
  const snowRange = snowOn && snowIndex ? snowRunRange(snowIndex) : null;
  const fcRange = useMemo(() => {
    if (snowOn) return snowRange ? { start: snowRange[0], end: snowRange[1] } : null;
    return swellRange ? { start: Math.floor(nowT / HOUR_MS) * HOUR_MS, end: swellRange.end } : null;
  }, [snowOn, snowRange?.[0], snowRange?.[1], swellRange?.end, nowT]);   // eslint-disable-line react-hooks/exhaustive-deps -- the tuple's values, not the tuple
  // the thumb's hour on the forecast side: inside the track, and never before Now while the radar owns everything earlier
  const fcT = fcRange ? Math.min(fcRange.end, Math.max(radarShown ? nowT : fcRange.start, fcPick)) : fcPick;
  // temperature and wind follow the one clock: the radar frame's hour on the radar side, the thumb's hour on the forecast side
  const { weather, failed: weatherFailed } = useWeather(windOn || tempOn);
  const wxT = side === "radar" ? (radarFrameT ?? nowT) : fcT;
  const wxFrame = weatherFrameAt(weather, wxT);
  const wxPlanes = useWeatherPlanes(weather, wxFrame);
  // Use the same grids already drawn by the map. Label the local
  // calendar-day total separately from the regional accumulation layer.
  useEffect(() => {
    if (unified) return;
    if (!readingPlace || !clockTime || face === "surf" || side === "radar") {
      onReading?.(null);
      return;
    }
    const { id, lon, lat } = readingPlace;
    let value = "";
    if (face === "weather" && wxPlanes) {
      const f = tempAt(wxPlanes, lon, lat);
      if (f !== null) value = tempLabel(f, unit);
    }
    if (face === "snow" && snowPoints) {
      const day = snowDay(snowPoints, id, Date.parse(clockTime), readingPlace.mountain?.tz);
      const n = day?.newIn[0];
      if (day && n != null) value = Math.round(n * (unit === "m" ? 25.4 : 10)) / 10 + (unit === "m" ? " cm" : " in") + " · " + dayLabel(day.date) + (day.clippedStart || day.clippedEnd ? " partial" : "");
    }
    onReading?.(value ? { id, time: clockTime, face, value } : null);
  }, [unified, readingPlace, clockTime, face, side, onReading, unit, wxPlanes, snowPoints]);
  const tempUrl = tempOn && weather && wxFrame >= 0 ? weather.frames[wxFrame].pic : null;
  // what the radar and the weather say when they cannot show (the bar's notice, or on their own when the bar is not up): a Radar or
  // Wind switch that is on and draws nothing says why
  const radarNote = !radarOn ? null
    : radar && radar.frames.length > 0 && !radarLive ? `radar paused · newest scan ${Math.round(radar.ageMin)} min old`
    : (!radar && radarFailed) || (radar && radar.frames.length === 0) ? "radar unavailable right now"
    : null;
  const wxLast = weather?.frames.at(-1)?.t ?? null;
  const wxNote = !(windOn || tempOn) ? null
    : !weather ? (weatherFailed ? "wind and temperature unavailable right now" : null)
    : wxFrame >= 0 ? null
    : wxLast !== null && wxT > wxLast ? `wind and temperature run to ${whenWord(new Date(wxLast).toISOString())}`
    : "no wind or temperature for this hour";
  const mapNote = [radarNote, wxNote].filter(Boolean).join(" · ") || null;
  // the towns the map names, for their temperatures under the names (the same list the town labels draw)
  const [towns, setTowns] = useState<TownLabel[] | null>(null);
  const [fontsReady, setFontsReady] = useState(false);
  useEffect(() => { let live = true; barlowLoaded().then(() => { if (live) setFontsReady(true); }); return () => { live = false; }; }, []);
  // the towns (a 10 KB list): the name layout needs them at once, the temperature reads under their names
  useEffect(() => {
    if (towns) return;
    let live = true;
    fetch("/data/terrain/towns.json").then((r) => (r.ok ? r.json() : null)).then((j) => { if (live && Array.isArray(j)) setTowns(j); }).catch(() => {});
    return () => { live = false; };
  }, [towns]);
  const snowTime = snowIndex ? clampSnowTime(snowIndex, fcT) : null;
  const fcAtEnd = !!fcRange && fcT >= fcRange.end;
  if (fcPlaying && (fcAtEnd || (snowOn && (snowFailed || snowView.show === "ground")))) setWxPlaying(false);   // Play stops at the end of the track
  const snowPlaying = fcPlaying && snowOn && !!snowIndex;
  useEffect(() => {   // Play with snow on screen: 12 forecast hours a second, the snow frames only; the page's clock catches up when it stops
    if (!snowPlaying || !snowIndex || fcAtEnd || snowPending || snowFailed) return;
    const id = window.setInterval(() => setSnowPick((cur) => snowPlayNext(snowIndex, cur ?? fcPickRef.current) ?? cur), SNOW_PLAY_MS);
    return () => window.clearInterval(id);
  }, [snowPlaying, snowIndex, fcAtEnd, snowPending, snowFailed]);
  const wasSnowPlaying = useRef(false);
  useEffect(() => {   // the snow loop stopped (Pause, the end, a layer switch): the page's clock goes where the thumb is
    if (wasSnowPlaying.current && !snowPlaying && snowOn) sendClock(roundHour(fcPickRef.current));
    wasSnowPlaying.current = snowPlaying;
  }, [snowPlaying, snowOn]);
  useEffect(() => {   // Play with the swell alone: the shared clock steps 3 hours at a time, slowly enough for each step's fields to load
    if (!fcPlaying || snowPlaying || !fcRange || fcAtEnd) return;
    const end = fcRange.end;
    const id = window.setInterval(() => { const next = Math.min(end, roundHour(fcPickRef.current) + forecastStepMs(false)); setSnowPick(next); sendClock(next); }, SWELL_PLAY_MS);
    return () => window.clearInterval(id);
  }, [fcPlaying, snowPlaying, fcRange, fcAtEnd]);
  // Play, radar side ("C · Motion-matched", lib/radarMotion.ts): RADAR_FRAME_MS a frame, each pair cross-faded while both slide along
  // the worker's storm vector (radarLayers below), a hold on the newest frame, then over again from the oldest
  const radarPosRef = useRef<{ i: number; f: number }>({ i: 0, f: 0 });
  const radarIndexRef = useRef(radarIndex);
  useEffect(() => { radarIndexRef.current = radarIndex; if (!radarPlaying) { radarPosRef.current = { i: radarIndex, f: 0 }; redrawRef.current(); } }, [radarIndex, radarPlaying]);
  useEffect(() => {
    if (!radarPlaying || !radar || radar.frames.length < 2) return;
    const n = radar.frames.length;
    let i = radarIndexRef.current < 0 || radarIndexRef.current >= n - 1 ? 0 : radarIndexRef.current, f = 0, holdUntil = 0, last = performance.now();
    radarPosRef.current = { i, f }; setRadarPick(i);
    let raf = 0;
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      if (holdUntil) { if (now < holdUntil) return; holdUntil = 0; last = now; i = 0; f = 0; setRadarPick(0); }
      else {
        f += (now - last) / RADAR_FRAME_MS; last = now;
        if (f >= 1) {
          i += Math.floor(f); f -= Math.floor(f);
          if (i >= n - 1) { i = n - 1; f = 0; holdUntil = now + RADAR_FRAME_MS * RADAR_HOLD_FRAMES; }
          setRadarPick(i >= n - 1 ? null : i);
        }
      }
      radarPosRef.current = { i, f }; redrawRef.current();
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [radarPlaying, radar]);
  // what the layers draw: every loaded frame in order, the worker's motion per frame, and the image size for the slide; nothing
  // on the forecast side (the live radar under a snow forecast for Monday would say two times at once)
  const radarDrawRef = useRef<{ frames: Array<HTMLImageElement | null>; times: number[]; motion: Array<[number, number] | null>; bounds: [number, number, number, number]; w: number; h: number } | null>(null);
  useEffect(() => {
    const first = radarLive && side === "radar" ? radarLive.frames.map((f) => radarImages.get(f.url)).find((im) => im) : undefined;
    radarDrawRef.current = radarLive && first
      ? { frames: radarLive.frames.map((f) => radarImages.get(f.url) ?? null), times: radarLive.frames.map((f) => f.t), motion: radarLive.frames.map((f) => f.motion), bounds: radarLive.bounds, w: first.naturalWidth, h: first.naturalHeight }
      : null;
    redrawRef.current();
  }, [radarLive, radarImages, side]);
  const scrubWx = (t: number) => {
    setWxPlaying(false);
    if (radarLive && t <= nowT) {   // the radar side: the frame nearest the time; the newest follows live
      let k = 0;
      for (let j = 1; j < radarLive.frames.length; j++) if (Math.abs(radarLive.frames[j].t - t) < Math.abs(radarLive.frames[k].t - t)) k = j;
      setForceLatest(k === radarLive.frames.length - 1);
      setWxSide("radar"); setRadarPick(k >= radarLive.frames.length - 1 ? null : k);
      sendClockSoon(floorHour(radarLive.frames[k].t));   // the pins and the swell go to the hour the scan falls in: one clock
    } else {   // the forecast side: a whole hour, shown at once here and sent up as the app's clock
      const h = roundHour(fcRange ? Math.min(fcRange.end, Math.max(fcRange.start, t)) : t);
      setWxSide("forecast"); setSnowPick(h); sendClockSoon(h);
    }
  };
  const playWx = () => {
    if (wxPlaying) { setWxPlaying(false); return; }
    if (side === "forecast" && fcAtEnd) { const h = roundHour(Math.max(nowT, fcRange?.start ?? nowT)); setSnowPick(h); sendClock(h); }   // at the end: over again from Now
    setWxPlaying(true);
  };
  // the GPU side (snowGpu.ts) follows the frame; nothing stays resident once snow mode is off
  useEffect(() => { setSnowFrame(snowOn ? snowField.frame : null); }, [snowOn, snowField.frame]);
  const mountainCams = useMountainCams();
  // Elevations anchor camera pins to the terrain in every mode.
  const [mountains, setMountains] = useState<Mountain[] | null>(null);
  // the mountain the peek card / panel shows (MountainPanel.tsx); the catalogue loads for it even outside snow mode
  const [mtnSel, setMtnSel] = useState<{ id: string; stage: "peek" | "panel"; cam: string | null } | null>(null);
  useEffect(() => {
    if ((!snowOn && !mtnSel && !mtnsOpen && !mountainCams.length && !new URLSearchParams(window.location.search).has("m")) || mountains) return;
    let live = true;
    loadMountains().then((ms) => { if (live) setMountains(ms); }).catch(() => { /* chips and the list stay empty; the paint still shows */ });
    return () => { live = false; };
  }, [snowOn, mtnSel, mtnsOpen, mountains, mountainCams.length]);
  const chipChars = useMemo(() => (mountains ? snowChipCharacterSet(mountains) : ""), [mountains]);
  // every mountain dry at the shown time → the bar says so once ("Dry through Sat 2 AM" / "Dry now · first snow Thu 7 PM at …")
  // (over the curated headline set: that is what the overview chips show, and "first snow at Mont du Lac à Foin" helps no one)
  const curatedMountains = useMemo(() => mountains?.filter((m) => m.curated) ?? null, [mountains]);
  const snowDry = useMemo(() => (snowOn && snowPoints && curatedMountains && snowTime !== null && snowView.show === "new" ? snowDryLine(snowPoints, curatedMountains, snowTime) : null), [snowOn, snowPoints, curatedMountains, snowTime, snowView.show]);
  // the Snow face's card headline (the same points and the same curated set as the chips), sent up to the page
  const snowSum = useMemo(() => (snowOn && snowPoints && curatedMountains ? snowSummary(snowPoints, curatedMountains, clockNow) : null), [snowOn, snowPoints, curatedMountains, clockNow]);
  const onSnowSummaryRef = useRef(onSnowSummary);
  useEffect(() => { onSnowSummaryRef.current = onSnowSummary; });
  useEffect(() => { onSnowSummaryRef.current?.(snowSum); }, [snowSum]);

  const chipRef = useRef<SnowChip[]>([]);
  // Swell, Snow, Radar and Depth are independent switches (Reed, 2026-10-13): any of them on or off together
  const storm = () => openStorm(readingPlace?.id, clockTime ? Date.parse(clockTime) : undefined);
  const toggleSnow = () => { onFace(snowOn ? "surf" : "snow"); setLayersOpen(false); };
  // turning the radar on shows it now: the bar's thumb goes to the radar side, on the newest frame
  const toggleRadar = () => { if (!radarOn) { setForceLatest(false); setWxSide("radar"); setRadarPick(null); } setRadarOn(!radarOn); setWxPlaying(false); };
  const toggleSwell = () => {
    if (face !== "surf") { onFace("surf"); setLayersOpen(false); return; }
    if (!unified) platform.preferences.set("ne-surf-swell", swellOn ? "off" : "on");
    setSwellOn(!swellOn);
  };
  // a face change (the top card's Surf · Snow · Weather) sets that face's starting layers; nothing else moves (lib/faces.ts)
  const [camSel, setCamSel] = useState<{ g: string; c: string } | null>(null);

  const [layersOpen, setLayersOpen] = useState(false);
  const [prevFace, setPrevFace] = useState(face);
  if (face !== prevFace) {
    setPrevFace(face); setMtnSel(null); setCamSel(null); setLayersOpen(false);
    setTerrainOnly(false);
    if (unified) setBathy(false);
    setForceLatest(false); setTilted(false); setSnowPick(null); setSent(null); setRadarPick(null); setWxSide("forecast");
    const L = faceLayers(face);
    setSwellOn(L.swell); setRadarOn(L.radar); setWindOn(L.wind); setTempOn(L.temp); setWxPlaying(false); setMtnsOpen(false);
  }
  // Ocean depth (Reed, 2026-10-12): the bathymetry brought to the front — the CRM shaded relief at full strength, the swell colour
  // thinned over it, isobaths and their depths from the region zoom down. Remembered per viewer.

  const bathy = depthOn && (!unified || face === "surf");
  const toggleBathy = () => {
    if (!unified) platform.preferences.set("ne-surf-bathy", bathy ? "off" : "on");
    setBathy(!bathy);
  };
  // Beach and surf webcams (public/data/webcams.json): always shown, the viewer opens on a click
  const cams = useWebcams();
  // one group per beach; a camera at a forecast spot rides on that spot's name chip instead of a second marker beside it
  const spotKey = spots.map((s) => `${s.id}@${s.lat},${s.lon}`).join("|");
  // eslint-disable-next-line react-hooks/exhaustive-deps -- regroup only when the spots move, not on every score update
  const camGroups = useMemo(() => groupCams(cams, spots), [cams, spotKey]);
  const freeCamGroups = useMemo(() => camGroups.filter((g) => !g.spotId), [camGroups]);
  const spotCamGroups = useMemo(() => new Map(camGroups.filter((g) => g.spotId).map((g) => [g.spotId!, g])), [camGroups]);
  // Mountain webcams: one marker per site, every camera at a mountain a tab in
  // the same viewer; drawn in snow mode at every zoom and on the surf map from MOUNTAIN_CAM_ZOOM, once the hills are in view
  const mountainGroups = useMemo(() => groupMountainCams(mountainCams, mountains ?? []), [mountainCams, mountains]);
  const mountainSites=useMemo(()=>mountains ? cameraSites(mountainGroups,mountains) : [],[mountainGroups,mountains]);
  const beachSites=useMemo(()=>cameraSites(freeCamGroups),[freeCamGroups]);
  const allCamGroups = useMemo(() => [...camGroups, ...mountainGroups], [camGroups, mountainGroups]);
  const cameraIndex = useMemo(() => indexCameras(unified ? allCamGroups : []),[unified, allCamGroups]);
  const stationIndex = useMemo(() => new Map(spots.map(spot => [spot.id,spot])), [spots]);
  // The mountain panel (MountainPanel.tsx; mtnSel is declared with the catalogue above): a chip, a cam mark or a Mountains row
  // opens the PEEK on the mountain's point; Open (or the list's camera mark) brings the full PANEL. The map never moves for either.
  const mtnSnow = useMountainSnow(mtnSel?.id ?? null);
  const mtnSelM = mtnSel && mountains ? mountains.find((x) => x.id === mtnSel.id) ?? null : null;
  useEffect(() => {
    if (mtnSelM?.page) onMountainFocus?.(mtnSelM.id);
  }, [mtnSelM, onMountainFocus]);
  const mtnSelGroup = mtnSel ? mountainGroups.find((g) => g.id === `${MOUNTAIN_GROUP_PREFIX}${mtnSel.id}`) ?? null : null;
  const mtnSelCam = mtnSelGroup ? mtnSelGroup.cams.find((c) => c.id === mtnSel?.cam) ?? mtnSelGroup.cams[0] : null;
  const closeMtn = useCallback(() => setMtnSel(null), []);
  const closeMtnRef = useRef(closeMtn);
  useEffect(() => { closeMtnRef.current = closeMtn; }, [closeMtn]);
  // the beach sheet (BeachPanel.tsx) and the mountain panel share one slot: opening either closes the other
  const [beachCam, setBeachCam] = useState<string | null>(null);
  const [prevPlaceId, setPrevPlaceId] = useState<string | null>(null);
  if ((place?.id ?? null) !== prevPlaceId) { setPrevPlaceId(place?.id ?? null); setBeachCam(null); if (place) { setMtnSel(null); setMtnsOpen(false); } }
  // …and the forecast drawer takes the same side: opening it (the Charts pill, a day's hours) closes a mountain's panel
  const [prevDrawer, setPrevDrawer] = useState(drawerOpen);
  if (drawerOpen !== prevDrawer) { setPrevDrawer(drawerOpen); if (drawerOpen && mtnSel?.stage === "panel") setMtnSel(null); }
  const onPlaceRef = useRef(onPlace);
  useEffect(() => { onPlaceRef.current = onPlace; });
  const mtnOpenId = mtnSel?.id ?? null;
  useEffect(() => { if (mtnOpenId) onPlaceRef.current?.close(); }, [mtnOpenId]);
  const placeGroup = place ? spotCamGroups.get(place.id) ?? null : null;
  const placeCam = placeGroup ? placeGroup.cams.find((c) => c.id === (beachCam ?? place?.cam)) ?? placeGroup.cams[0] : null;
  const onOpenPlaceRef = useRef(onOpenPlace);
  useEffect(() => { onOpenPlaceRef.current = onOpenPlace; });
  // the Places pill on the Snow face (OverviewScreen): the mountains list
  useEffect(() => {
    const on = () => setMtnsOpen((o) => !o);
    window.addEventListener("nesurf-open-mountains", on);
    return () => window.removeEventListener("nesurf-open-mountains", on);
  }, []);
  // a mountain picked from the Places search (SpotList OPEN_MOUNTAIN_EVENT): fly there and open its peek, on any face
  const flyToMountainRef = useRef<(mt: Mountain) => void>(() => {});
  useEffect(() => {
    const on = (e: Event) => {
      const id = (e as CustomEvent<{ id: string }>).detail?.id; if (!id) return;
      loadMountains().then((ms) => {
        const mt = ms.find((x) => x.id === id); if (!mt) return;
        setMountains((cur) => cur ?? ms); setMtnsOpen(false); onPlaceRef.current?.close();
        flyToMountainRef.current(mt); setMtnSel({ id, stage: "peek", cam: null });
      }).catch(() => { /* the catalogue did not load: nothing to fly to */ });
    };
    window.addEventListener(OPEN_MOUNTAIN_EVENT, on);
    return () => window.removeEventListener(OPEN_MOUNTAIN_EVENT, on);
  }, []);
  // the peek card's host: a MapLibre marker (mounted below) carries it above the mountain's point, so it follows the map
  const [peekHost] = useState<HTMLDivElement | null>(() => {
    if (typeof document === "undefined") return null;
    const d = document.createElement("div"); d.style.zIndex = "9";
    // the card sits inside the map's canvas container: its taps must not reach the map (which would close it or pan)
    for (const t of ["click", "dblclick", "mousedown", "pointerdown", "touchstart", "wheel", "contextmenu"]) d.addEventListener(t, (e) => e.stopPropagation());
    return d;
  });
  const selGroup = camSel ? allCamGroups.find((g) => g.id === camSel.g) ?? null : null;
  const selCam = selGroup ? selGroup.cams.find((c) => c.id === camSel!.c) ?? selGroup.cams[0] : null;
  const camId = selGroup?.id ?? null;
  const activeCamera = selCam?.id ?? mtnSelCam?.id ?? null;
  const closeCam = useCallback(() => setCamSel(null), []);
  const pickCam = useCallback((g: CamGroup, c: Webcam) => setCamSel({ g: g.id, c: c.id }), []);
  const [camTip, setCamTip] = useState<{ x: number; y: number; mark: CamMark } | null>(null);
  const openGroupRef = useRef<(id: string, siteCam?:string) => void>(() => {});
  useEffect(() => { openGroupRef.current = (id, siteCam) => {
    setCamTip(null); const g = allCamGroups.find((x) => x.id === id); if (!g) return;
    if (unified) {
      const selected = g.cams.find(c => c.id === siteCam) ?? g.cams.find(c => c.status !== "offline") ?? g.cams[0];
      if (selected) { setWxPlaying(false); setCamSel({g:id,c:selected.id}); }
      return;
    }
    const mid = isMountainGroup(g) ? mountainIdOf(g) : null;   // a mountain's cameras open its peek; a break's open its sheet; pass cameras keep the viewer
    if(mid && siteCam){setMtnSel({id:mid,stage:"panel",cam:siteCam ?? g.cams[0].id});return;}
    if (mid) { setMtnSel((cur) => (cur?.id === mid && cur.stage === "peek" ? null : { id: mid, stage: "peek", cam: g.cams[0].id })); return; }
    if (g.spotId && onOpenPlaceRef.current) { onOpenPlaceRef.current(g.spotId, g.cams[0].id); return; }
    setCamSel((cur) => (cur?.g === id && (!siteCam || siteCam===cur.c) ? null : { g: id, c: siteCam??g.cams[0].id }));
  }; }, [allCamGroups, unified]);
  // ?m=<id>&cams=1 (the mountain page's camera mark): open that mountain's panel on its first camera once the cameras are in
  // (decided once, in render, the first time the groups exist: the URL is read on the client only)
  const [deepLinked, setDeepLinked] = useState(false);
  if (!deepLinked && mountainGroups.length && typeof window !== "undefined") {
    setDeepLinked(true);
    const p = new URLSearchParams(window.location.search), id = p.get("m") ?? "";
    const g = id && p.get("cams") === "1" ? mountainGroups.find((x) => x.id === `${MOUNTAIN_GROUP_PREFIX}${id}`) : null;
    if (g && unified) setCamSel({ g:g.id,c:(g.cams.find(c=>c.status!=="offline") ?? g.cams[0]).id });
    else if (g) setMtnSel({ id, stage: "panel", cam: g.cams[0].id });
  }
  // the camera mark beside a break's name (top card, drawer) opens its webcams; the spot page links here with ?cams=1
  useEffect(() => {
    const on = (e: Event) => { const id = (e as CustomEvent<{ spotId: string }>).detail?.spotId; const g = id ? spotCamGroups.get(id) : null; if (g) openGroupRef.current(g.id); };
    window.addEventListener("nesurf-open-cams", on);
    return () => window.removeEventListener("nesurf-open-cams", on);
  }, [spotCamGroups]);
  const openedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!openCamsFor || openedFor.current === openCamsFor) return;
    const g = spotCamGroups.get(openCamsFor); if (!g) return;
    openedFor.current = openCamsFor; openGroupRef.current(g.id);
  }, [openCamsFor, spotCamGroups]);
  // the layers list (shared with the phone's Layers sheet): on desktop it closes on a click anywhere outside it and the rail
  useEffect(() => {
    if (!layersOpen || phoneD) return;
    const off = (e: PointerEvent) => { if (!(e.target as Element).closest?.(".nesurf-rail")) setLayersOpen(false); };
    document.addEventListener("pointerdown", off);
    return () => document.removeEventListener("pointerdown", off);
  }, [layersOpen, phoneD]);

  // the 3D volume is one scan: it stands only over the flat radar frame of that scan's time (the newest frames), never over an
  // earlier frame of the loop or the forecast (a demo's past storm brings its own flat radar)
  const r3dSync = r3dDemo !== null || (side === "radar" && radarFrameT !== null && radar3d !== null &&
    (unified ? !radarPlaying && radarIndex === scanIndex : Math.abs(radarFrameT - radar3d.validTime) <= RADAR3D_SYNC_MS));
  // why the 3D radar is not drawing, in 3D with the radar on (nothing while it draws; the flat radar's own notice covers a paused radar)
  const r3dNote = !(radarOn && (tilted || (profile && face === "weather"))) ? null
    : radar3dFeed.staleAt !== null ? `3D radar paused · newest 3D scan ${clockNY(radar3dFeed.staleAt)}`
    : !radar3d ? (radar3dFeed.failed ? "3D radar unavailable right now" : "Loading the 3D radar…")
    : !r3dSync && radarShown ? radarPlaying ? null : scanIndex < 0 ? "Waiting for a matching 3D scan" : "Echo tops available at " + clockNY(radar3d.validTime)
    : null;
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<MLMap | null>(null);
  const overlay = useRef<MapboxOverlay | null>(null);
  const markers = useRef<Map<string, Marker>>(new Map());
  const pinHtml = useRef<Map<string, string>>(new Map());
  /** clusters at the current camera: the lead pin's id → every break it stands for (layoutLabels) */
  const clusters = useRef<Map<string, MapSpot[]>>(new Map());
  /** the pins' hover reading (wind against the beach from the ribbon), set with the deck layers */
  const spotHoverRef = useRef<((s: MapSpot, x: number, y: number) => void) | null>(null);
  const fitCoastRef = useRef<((animate: boolean, onlyWhileCoast?: boolean) => void) | null>(null);
  const coastFramedForSpots = useRef(false);
  /** what the camera is framing: the region (offshore), the breaks' coast, or wherever the viewer or a pick has taken it */
  const modeRef = useRef<"offshore" | "coast" | "custom">("offshore");
  /** snow mode, read by the map's own handlers (zoom-out and resize never snap back to the overview there) */
  const snowRef = useRef(false);
  const hereMarker = useRef<Marker | null>(null);
  const submittedLand = useRef(false);
  const [ready, setReady] = useState(false);
  const { camera, reset, rotate, frameTrail } = useExplorerCamera(map, unified && ready, face, readingPlace, tilted, overview, face === "surf" ? flyTo?.key : undefined);
  const local3d = unified && face === "snow" && tilted;
  const { section: baseSection, paths, pending, grid } = useSection(face, readingPlace, profile,
    unified && showTrails && face === "snow" && (profile || (camera?.zoom ?? 0) > 9.8),
    r3dSync && radar3dFeed.staleAt == null ? radar3d : null, probe, local3d && (camera?.zoom ?? 0) > 9.8);
  const focusMt = unified && face === "snow" ? readingPlace?.mountain : undefined;
  const anchor = useMemo<Target | null>(() => focusMt ? {
    mountain:focusMt, grid, cap: radarOn ? RADAR3D_MAX_LIFT : Infinity,
  } : null, [focusMt,grid,radarOn]);
  const anchorRef = useRef(anchor);
  useEffect(() => {
    anchorRef.current = anchor;
    // MapboxOverlay._getViews accepts a custom "mapbox" MapView but
    // DeckProps defaults its view generic to null in the wrapper's types.
    if (unified && ready) overlay.current?.setProps({
      views: explorerView(anchor),
    } as unknown as Parameters<MapboxOverlay["setProps"]>[0]);
  }, [unified,ready,anchor]);
  const choices = useMemo(() => trailChoices(paths),[paths]);
  const selectedRun = runIndex !== null && profile ? paths?.[runIndex] : null;
  const runLine = useMemo(() => selectedRun ? trailSection(selectedRun) : null,[selectedRun]);
  const section = runLine ?? baseSection;
  const lastSample = Math.max(0, (section?.samples.length ?? 0) - 1);
  const cursor = Math.round(fraction * lastSample);
  const inspection = useMemo<Inspection>(() => ({ seabed, runs: paths, selected:!!runLine, line: section, cursor,
    probe: probe && (!tap?.ray || terrainSample) ? probe : null, metres: terrainSample?.metres ?? 0,
  }), [paths, runLine, section, cursor, probe, terrainSample, tap, seabed]);
  const inspectRef = useRef(inspection);
  useEffect(() => { inspectRef.current = inspection; redrawRef.current(); }, [inspection]);
  const windFlowRef = useRef<WindFlow | null>(null);
  useEffect(() => {
    const m = map.current;
    if (!ready || !m || !windOn || !wxPlanes) { windFlowRef.current = null; redrawRef.current(); return; }
    const build = () => {
      const b = m.getBounds(), c = m.getCanvas(), padLon = (b.getEast() - b.getWest()) * 0.08, padLat = (b.getNorth() - b.getSouth()) * 0.08;
      windFlowRef.current = windFlow(wxPlanes, { west: b.getWest() - padLon, south: b.getSouth() - padLat, east: b.getEast() + padLon, north: b.getNorth() + padLat },
        metresPerPixel(m.getZoom(), m.getCenter().lat), { w: c.clientWidth * 1.16, h: c.clientHeight * 1.16 });
      redrawRef.current();
    };
    build();
    m.on("moveend", build);
    return () => { m.off("moveend", build); };
  }, [ready, windOn, wxPlanes]);
  const [view, setView] = useState("offshore");
  const overviewZoom = useRef(0);
  const fitRegionRef = useRef<(() => void) | null>(null);
  // the last framing, repeated while the chrome settles from the same tap (below 744 px the hourly graph folds away as the
  // forecast sheet opens, so the top widget shrinks after the fly has started); a drag or pinch cancels it
  const reframe = useRef<{ run: () => void; until: number } | null>(null);
  const [animationPaused, setAnimationPaused] = useState(false);
  // Framing uses a 1.6 KB index. A late or missing bathymetry file must
  // never prevent the initial camera from going to the selected break.
  const [beachViews, setBeachViews] = useState<Record<string, [number, number, number, number]> | null>(null);
  useEffect(() => {
    let live = true;
    readRegion("beach-views.json").then(v => { if (live) setBeachViews(v); })
      .catch(() => { if (live) setBeachViews({}); });
    return () => { live = false; };
  }, []);
  const needsOcean = face === "surf" || bathy;
  const [oceanGeometry, setGeometry] = useState<{ offshoreBounds: [number, number, number, number]; depthDisplay: [number, number, number, number] | null; regionalLabels: DepthContour[]; contours: DepthContour[]; regionalContours: DepthContour[]; contourLabels: DepthContour[] } | null>(null);
  const geometry = needsOcean ? oceanGeometry : null;
  useEffect(() => {
    if (!needsOcean || oceanGeometry) return;
    let live = true;
    Promise.all([readRegion("depth-contours.geojson"), readRegion("offshore-depth.json"), readRegion("offshore-contours.geojson").catch(() => ({ features: [] })), readRegion("depth-display.json").catch(() => null)]).then(([contours, offshore, regionalContours, depthDisplay]) => {
      if (live) setGeometry({ offshoreBounds: offshore.bounds, depthDisplay: depthDisplay?.bounds ?? null, regionalLabels: regionalContours.features.filter((f: DepthContour) => f.properties.label), contours: contours.features, regionalContours: regionalContours.features,
        contourLabels: contours.features.filter((f: DepthContour) => f.properties.label) });
    }).catch(() => {});
    return () => { live = false; };
  }, [needsOcean, oceanGeometry]);
  // Land polygons at three levels of detail (the full file is 7.8 MB), each fetched once and shared by the land mask and the
  // land fill. Every ocean-only layer waits for a land mask, else the swell colour paints over the land for the first
  // seconds while it loads. The ocean mask's full outline arrives with the shore (below); its lighter copies load here.
  // (as drawn: triangulated in a worker, outline.worker.ts; on the main thread the full outline froze a zoom-in for 0.7 s)
  // Decode the same shaded relief as the feed while the worker prepares the masks.
  // A missing preview must never hold up a usable chart.
  const [preview, setPreview] = useState<HTMLImageElement | null | undefined>();
  useEffect(() => {
    let live = true;
    const image = new Image();
    const timeout = window.setTimeout(() => setPreview(null), 1800);
    image.src = relief.url;
    image.decode().then(() => { if (live) setPreview(image); }, () => {
      if (live) setPreview(null);
    }).finally(() => clearTimeout(timeout));
    return () => { live = false; clearTimeout(timeout); };
  }, []);

  const [attempt, setAttempt] = useState(0);
  const [delayed, setDelayed] = useState(false);
  useEffect(() => {
    if (el.current?.hasAttribute("data-chart-ready")) return;
    const timer = window.setTimeout(() => setDelayed(true), 3800);
    const done = () => { clearTimeout(timer); setDelayed(false); };
    window.addEventListener("noreast-chart-ready", done);
    return () => { clearTimeout(timer); window.removeEventListener("noreast-chart-ready", done); };
  }, [attempt]);
  const [landLods, setLandLods] = useState<Partial<Record<MaskLod, OutlineData>>>({});
  const [oceanLods, setOceanLods] = useState<Partial<Record<MaskLod, OutlineData>>>({});
  // The detailed land outlines (0.6 MB mid, 2.1 MB full) are fetched only once the view is close enough to need them
  // (2026-10-12 critique: a 12 MB first load); the overview draws from the light outline. Each file is fetched once.
  const [lodNeed, setLodNeed] = useState<MaskLod>("lo");
  const lodFetched = useRef<Set<MaskLod>>(new Set());
  const oceanFullAsked = useRef(false);
  useEffect(() => {
    let live = true;
    const get = (url: string, put: (g: FeatureCollection) => void) => fetch(url).then((r) => (r.ok ? r.json() : Promise.reject(r.status))).then((g) => { if (live) put(g); }).catch(() => {});
    // the first land outline to arrive also tells the relief loader which tiles are open sea (never fetched) and gives the
    // swell its land shelter (shelter.ts: island shadows, sheltered harbours and bays)
    lodFetched.current.add("lo");
    get("/data/terrain/coastal-land-lo.geojson", (g) => { setLandCoverage(g); setShelterLand(g); });
    // Retry a transient failure once. A persistent failure exposes a manual retry
    // without rebuilding the GL context or discarding the camera and forecast.
    const retries: number[] = [];
    const draw = (url: string, put: (d: OutlineData) => void, retry = true) => {
      loadOutline(url).then((d) => { if (live) put(d); }).catch(() => {
        if (live && retry) retries.push(window.setTimeout(() => draw(url, put, false), 650));
      });
    };
    draw("/data/terrain/coastal-land-lo.geojson", (d) => setLandLods((s) => ({ ...s, lo: d })));
    draw(`/data/${REGION_ID}/ocean-mask-lo.geojson?v=${O.version}`, (d) => setOceanLods((s) => ({ ...s, lo: d })));
    draw(`/data/${REGION_ID}/ocean-mask-mid.geojson?v=${O.version}`, (d) => setOceanLods((s) => ({ ...s, mid: d })));
    return () => { live = false; retries.forEach(id => clearTimeout(id)); };
  }, [attempt]);
  useEffect(() => {
    const get = (url: string, put: (g: FeatureCollection) => void) => fetch(url).then((r) => (r.ok ? r.json() : Promise.reject(r.status))).then(put).catch(() => {});
    const draw = (url: string, put: (d: OutlineData) => void) => loadOutline(url).then(put).catch(() => {});
    // the mid outline also gives the surf zone its coast (surfZone.ts); crests need it from zoom 9.5, so it comes in at 8
    if (lodNeed !== "lo" && !lodFetched.current.has("mid")) { lodFetched.current.add("mid"); get("/data/terrain/coastal-land-mid.geojson", (g) => { setLandCoverage(g); setShelterLand(g); setSurfCoast(g); }); draw("/data/terrain/coastal-land-mid.geojson", (d) => setLandLods((s) => ({ ...s, mid: d }))); }
    // (the full outline is only drawn: the relief loader and the shelter already have the light one, and theirs is the first to arrive)
    if (lodNeed === "full" && !lodFetched.current.has("full")) { lodFetched.current.add("full"); draw("/data/terrain/coastal-land.geojson", (d) => setLandLods((s) => ({ ...s, full: d }))); }
    // the ocean's full outline as drawn; the ribbon reads the same file as GeoJSON below
    if (needsOcean && lodNeed !== "lo" && !oceanFullAsked.current) { oceanFullAsked.current = true; loadOutline(`/data/${REGION_ID}/ocean-mask.geojson?v=${O.version}`).then((d) => setOceanLods((s) => ({ ...s, full: d }))).catch(() => { oceanFullAsked.current = false; }); }   // tried again at the next zoom
  }, [lodNeed, needsOcean]);
  // The shore close up: the ocean's full outline (6.5 MB) and the wind ribbon's paths (11 MB, chunked against that outline) are
  // drawn from zoom 9 (the ribbon) and 11.5 (the outline), so they load as the view nears the coast, not with the first map
  // (on a phone they were most of the first visit's download and a second of its startup)
  const [loadedShore, setShore] = useState<{ chunks: RibbonChunk[] } | null>(null);
  const shore = face === "surf" ? loadedShore : null;
  const shoreFetched = useRef(false);
  useEffect(() => {
    if (face !== "surf" || lodNeed === "lo" || shoreFetched.current) return;
    shoreFetched.current = true;
    loadShore(`/data/${REGION_ID}/ocean-mask.geojson?v=${O.version}`, `/data/${REGION_ID}/ribbon-paths.geojson?v=${O.version}`)
      // (no worker, or no canvas in it, as on Safari before 16.4: the same work on the main thread, as it was)
      .catch(async () => { const [ocean, paths] = await Promise.all([readRegion("ocean-mask.geojson"), readRegion("ribbon-paths.geojson")]); return chunkShore(paths.features, ocean); })
      .then((chunks) => setShore({ chunks }))
      .catch(() => { shoreFetched.current = false; });   // tried again at the next zoom
  }, [lodNeed, face]);
  // The finer mask outlines are triangulated (deck.gl, on the main thread) once the first map is up and the page is idle,
  // not with it: only the outline in use is built at startup, and the others are ready before a zoom needs them
  const [lodsWarm, setLodsWarm] = useState(false);
  useEffect(() => {
    if (!ready || lodsWarm) return;
    const w = window as Window & { requestIdleCallback?: (f: () => void, o?: { timeout: number }) => number; cancelIdleCallback?: (id: number) => void };
    if (w.requestIdleCallback) { const id = w.requestIdleCallback(() => setLodsWarm(true), { timeout: 4000 }); return () => w.cancelIdleCallback?.(id); }
    const id = window.setTimeout(() => setLodsWarm(true), 2500); return () => window.clearTimeout(id);
  }, [ready, lodsWarm]);
  // Lake names from the OpenStreetMap water tiles as the land tiles load them (StylizedTerrainLayer), kept for the session.
  // Lakes and rivers themselves are painted by the land shader from the same tiles (exact shorelines, lifted in 3D).
  const [lakeNames, setLakeNames] = useState<LakeLabel[]>([]);
  useEffect(() => {
    let t = 0;
    const up = () => { clearTimeout(t); t = window.setTimeout(() => setLakeNames([...lakeLabels.values()]), 250); };
    up(); const off = onLakeLabels(up);
    return () => { off(); clearTimeout(t); };
  }, []);
  const perfEl = useRef<HTMLOutputElement>(null);
  const waterMatrix = useRef<{ z: number; m: Float32Array }>({ z: 0, m: zScale(0) });
  const raf = useRef(0);
  const animationTime = useRef(0);
  const particles = useRef(new FlowParticles());
  useEffect(() => { if (process.env.NODE_ENV !== "production") (window as unknown as { __flow?: unknown }).__flow = { flowAt, flow, particles: particles.current, refractMs: swellFlow?.ms, style: styleCache.current }; }, [flowAt, flow, swellFlow?.ms]);
  const lastFlowT = useRef(0);
  // per-zoom-bucket geometry of the static styles (flow lines, arrows, crest seeds); rebuilt when the view or hour changes
  // Style geometry, kept per zoom LEVEL over a padded box so zooming never re-seeds: arrows per integer level (nested
  // lattice, next level fading in), flow lines per half level and only once the camera has settled.
  const styleCache = useRef<{ at: unknown; anim: string; level: number; box: Box | null; seeds: ArrowSeed[]; arrows: ArrowPath[]; arrowZoom: number; lines: FlowLine[] | null; pulses: Pulse[]; pulseZoom: number }>(
    { at: null, anim: "", level: NaN, box: null, seeds: [], arrows: [], arrowZoom: NaN, lines: null, pulses: [], pulseZoom: NaN });
  const lastZoom = useRef(NaN), lastMoveAt = useRef(0);
  // The frame loop caches derived data across restarts caused by a
  // new lake name, buoy reading or camera selection causes
  const keepRef = useRef(keeper());
  const settledRevision = useRef(0);
  const namedRef = useRef<Set<string> | null>(null);   // the last name layout (labelDeclutter.ts), reused while it is unchanged
  const offshoreSeen = useRef(false);
  const visibleSpots = unified && face !== "surf" && !swellOn ? NO_PINS : spots;
  const propsRef = useRef({ spots:visibleSpots, seabed, buoys, ribbon, wind, wavefield, selectedId, onHover, onSelect, featuredId, freeCams: freeCamGroups, spotCams: spotCamGroups, camId, unit, litIds, phoneD });
  useEffect(() => { propsRef.current = { spots:visibleSpots, seabed, buoys, ribbon, wind, wavefield, selectedId, onHover, onSelect, featuredId, freeCams: freeCamGroups, spotCams: spotCamGroups, camId, unit, litIds, phoneD }; });

  // Label placement, re-run on every camera move and whenever the chrome over the map changes. Every beach is always on the
  // map (Reed, 2026-09-29): a pin is never dropped for a neighbour, only where a panel covers it; below zoom 9.75 pins shrink to
  // rating-coloured dots. Names then take the room there is: the callout or the name, always to the right of the pin, else the
  // pin alone (with an amber camera dot when the beach has webcams); zooming in makes room for more. The selected break, the
  // forecast callouts and beaches with webcams claim room first. Webcam markers count as
  // obstacles, so a name never lands on one. Tag widths come from text metrics (a hidden span cannot be measured).
  // The panels over the map are measured (getBoundingClientRect: a forced layout, right after MapLibre has moved every pin)
  // only when a layout is asked for outside a camera move. Panels do not move with the map, so every frame of a pan or pinch
  // reuses the measure taken when the gesture started. Writes go to the DOM only when a value changes.
  const chromeCache = useRef<{ top: number; chrome: Rect[] } | null>(null);
  // the peek card on the map (the peek effect below): its point, lift, side and measured size. It rides the map, so its box is
  // worked out from its point on every layout rather than measured (a read per frame of a pan would force a reflow)
  const peekBox = useRef<{ at: [number, number]; up: number; flip: boolean; w: number; h: number } | null>(null);
  const layoutLabels = useCallback((during?: "move") => {
    const m = map.current; if (!m) return;
    const { spots: S, selectedId: sel, freeCams, spotCams, unit: u, litIds: lit, phoneD: dMode } = propsRef.current;
    // the phone layout: the answer's breaks lead and carry names; a group led by one says so ("Ogunquit + 2"), else "4 breaks"
    const isLit = (x: MapSpot) => !!lit?.has(x.id);
    const groupWord = (lead: MapSpot, n: number) => ((dMode && isLit(lead)) || lead.id === sel ? `${lead.name.split(" (")[0]} + ${n - 1}` : `${n} breaks`);
    const css = (e: HTMLElement, k: "display" | "visibility" | "zIndex" | "height", v: string) => { if (e.style[k] !== v) e.style[k] = v; };
    const text = (e: HTMLElement, v: string) => { if (e.textContent !== v) e.textContent = v; };
    const attr = (e: Element, k: string, v: string) => { if (e.getAttribute(k) !== v) e.setAttribute(k, v); };
    const tier = (e: HTMLElement, v: string) => { if (e.style.getPropertyValue("--tier") !== v) e.style.setProperty("--tier", v); };
    // who leads a cluster and gets name room first: the selected break, then the forecast callouts, then beaches with webcams, then by score
    const rank = (x: MapSpot) => (x.id === sel ? 0 : (dMode ? isLit(x) : !!x.callout) ? 1 : spotCams.has(x.id) ? 2 : 3);
    const order = [...S].sort((a, b) => rank(a) - rank(b) || b.score - a.score);
    const box = m.getContainer(), W = box.clientWidth, H = box.clientHeight;
    let cc = during === "move" ? chromeCache.current : null;
    if (!cc) {
      // the top widget: its glass pieces (and everything above them), else the whole band above --nesurf-top
      const top = unified ? 54 : headerTop(), card = [...document.querySelectorAll(".nesurf-glass")].filter(onScreen).map((e) => e.getBoundingClientRect()).filter((r) => r.width && r.top < top);
      const ch: Rect[] = card.length ? card.map((r) => [r.left - 6, -1e5, r.right + 6, r.bottom + 6]) : [[-1e5, -1e5, 1e5, top + 6]];
      if (unified) {
        const origin = m.getContainer().getBoundingClientRect();
        for (const c of document.querySelectorAll(".ex-tools > *, .ex-legend, .ex-probe, .ex-notice")) {
          const r = c.getBoundingClientRect();
          if (r.width && r.height) ch.push([r.left - origin.left - 4, r.top - origin.top - 4, r.right - origin.left + 4, r.bottom - origin.top + 4]);
        }
      } else for (const c of document.querySelectorAll(CHROME)) { const r = c.getBoundingClientRect(); if (r.width && r.height && onScreen(c)) ch.push([r.left - 6, r.top - 6, r.right + 6, r.bottom + 6]); }
      cc = chromeCache.current = { top, chrome: ch };
    }
    const chrome = cc.chrome;
    const overlap = (r: Rect, k: Rect) => r[0] < k[2] && r[2] > k[0] && r[1] < k[3] && r[3] > k[1];
    const kept: Rect[] = [...chrome];
    const pb = peekBox.current;
    if (pb) { const p = m.project(pb.at), y0 = pb.flip ? p.y + pb.up - 2 : p.y - pb.up - pb.h; kept.push([p.x - pb.w / 2 - 6, y0 - 6, p.x + pb.w / 2 + 6, y0 + pb.h + 6]); }   // names step aside from the card
    const hits = (r: Rect) => kept.some((k) => overlap(r, k));
    const fits = (r: Rect) => r[0] >= 4 && r[2] <= W - 8 && r[1] >= 0 && r[3] <= H - 4 && !hits(r);
    // Every pin sits on its break's exact coordinates. Pins whose circles would overlap share one pin, led by the best-ranked
    // of them (still on its own coordinates), that shows how many breaks it stands for in the best rating's colour; a tap on it
    // zooms until they separate. Nothing is ever dropped for a neighbour; a pin hides only under a panel.
    const pts = new Map(order.map((s) => [s.id, m.project([s.lon, s.lat])]));
    const groups: Array<{ lead: MapSpot; members: MapSpot[]; pt: { x: number; y: number } }> = [];
    for (const s of order) {
      const el = markers.current.get(s.id)?.getElement(); if (!el) continue;
      const pt = pts.get(s.id)!;
      const g = groups.find((g) => Math.hypot(g.pt.x - pt.x, g.pt.y - pt.y) < CLUSTER_PX);
      if (g) { g.members.push(s); css(el, "display", "none"); continue; }
      groups.push({ lead: s, members: [s], pt });
    }
    clusters.current = new Map(groups.filter((g) => g.members.length > 1).map((g) => [g.lead.id, g.members]));
    const shown: typeof groups = [];
    for (const g of groups) {
      const el = markers.current.get(g.lead.id)!.getElement(), s = g.lead, n = g.members.length;
      css(el, "display", "");
      const row = el.querySelector<HTMLElement>(".nesurf-spot-row"), btn = el.querySelector<HTMLElement>(".nesurf-spot-btn"), count = el.querySelector<HTMLElement>(".nesurf-spot-count"), name = el.querySelector<HTMLElement>(".nesurf-spot-label");
      if (row && btn && count && name) {
        if (n > 1) {
          const best = g.members.reduce((a, b) => (b.score > a.score ? b : a));
          attr(row, "data-cluster", String(n)); tier(row, TIER[s.id === sel ? s.tier : best.tier]); text(count, String(n));
          row.toggleAttribute("data-anycam", g.members.some((x) => spotCams.has(x.id)));
          text(name, groupWord(s, n));
          attr(btn, "aria-label", s.id === sel ? `${s.name}, ${faceLabel(s.face_ft, u)}, ${n} breaks here, zoom in` : `${n} breaks here, best ${best.name} ${faceLabel(best.face_ft, u)} ${TIER_WORD[best.tier]}, zoom in`);
        } else {
          row.removeAttribute("data-cluster"); tier(row, TIER[s.tier]); row.removeAttribute("data-anycam");
          text(name, name.dataset.name ?? ""); attr(btn, "aria-label", btn.dataset.label ?? s.name);
        }
      }
      if (row) row.toggleAttribute("data-lit", dMode && g.members.some(isLit));
      // the room a pin takes from the names: its 44 px circle; on a phone what is drawn (the 28 px halo, the open break's 46 px pin)
      const pr = dMode ? (s.id === sel ? 23 : 14) : 22;
      const pt = g.pt, pinRect: Rect = [pt.x - pr, pt.y - pr, pt.x + pr, pt.y + pr];
      const covered = chrome.some((k) => overlap(pinRect, k));   // under a panel: the glass hides it anyway
      css(el, "visibility", covered ? "hidden" : "");
      if (!covered) { kept.push(pinRect); shown.push(g); }
    }
    for (const g of freeCams) { const p = m.project([g.lon, g.lat]); kept.push([p.x - 11, p.y - 11, p.x + 11, p.y + 11]); }
    for (const g of shown) {
      const el = markers.current.get(g.lead.id)!.getElement(), s = g.lead, pt = g.pt, cluster = g.members.length > 1;
      const lab = el.querySelector<HTMLElement>(".nesurf-spot-label"), co = el.querySelector<HTMLElement>(".nesurf-spot-callout");
      const cam = el.querySelector<HTMLElement>(".nesurf-spot-cam");
      // widths from the tags' fonts (map.css): name 12 px bold caps, callout 11 px, camera chip 29 px plus its count
      const text = cluster ? groupWord(s, g.members.length) : s.name.split(" (")[0], short = dMode ? text : text.toUpperCase(), count = cam?.textContent ?? "";
      const chipW = cam && !cluster ? 29 + (count ? 3 + textWidth("700 11px Geist, sans-serif", count) : 0) + (dMode ? 6 : 0) : 0;   // the camera chip rides on the name
      const labW = dMode ? 20 + textWidth("700 13px Geist, sans-serif", short) + chipW : 18 + textWidth("700 12px Geist, sans-serif", short, .48) + chipW;
      const coW = 26 + textWidth("700 11px Geist, sans-serif", short, .22) + (co ? textWidth("500 11px Geist, sans-serif", co.lastChild?.textContent ?? "") : 0) + chipW;
      const tagX = dMode ? (s.id === sel ? 30 : 20) : 27;
      const side = (w: number, h: number): Rect => [pt.x + tagX, pt.y - h / 2 - 1, pt.x + tagX + w, pt.y + h / 2 + 1];
      // every name sits the same way: to the right of its pin (Reed, 2026-09-29); no room there, no name until the zoom makes room.
      // On a phone only the answer's breaks, a group and the open break carry names; the rest stay quiet dots
      const tries: Array<{ kind: "co" | "lab"; r: Rect }> = dMode
        ? (cluster || isLit(s) || s.id === sel || (unified && W >= 720) ? [{ kind: "lab", r: side(labW, 24) }] : [])
        : [...(co && !cluster ? [{ kind: "co" as const, r: side(coW, 26) }] : []), { kind: "lab", r: side(labW, 22) }];
      const pick = tries.find((t) => fits(t.r)) ?? null;
      if (co) css(co, "display", pick?.kind === "co" ? "" : "none");
      if (lab) css(lab, "display", pick?.kind === "lab" ? "" : "none");
      // no room for the name (or, on a phone, a break that carries none): the camera chip still stands on its own beside the pin,
      // so every beach with webcams keeps a tappable camera at any zoom (Reed, 2026-11-29: "not all the surf cams showed")
      const solo = cam && !cluster && !pick ? side(chipW - (dMode ? 6 : 0), dMode ? 24 : 22) : null, soloFits = !!solo && fits(solo);
      if (cam) { css(cam, "display", (pick || soloFits) && !cluster ? "" : "none"); css(cam, "height", pick?.kind === "co" ? "26px" : dMode ? "24px" : "22px"); cam.toggleAttribute("data-solo", soloFits); }
      if (pick) kept.push(pick.r);
      if (soloFits) kept.push(solo!);
      css(el, "zIndex", s.id === sel ? "6" : pick ? "5" : "3");   // a bare pin never covers a named one
    }
  }, [unified]);

  useEffect(() => {
    if (!el.current || map.current) return;
    // pixelRatio 1: this canvas only paints the background colour (deck draws the map over it), so it gains nothing from the
    // screen's 2-3× but its size: a full-screen buffer to clear and composite on every camera frame
    const m = new MLMap({ container: el.current, style: STYLE, pixelRatio: 1, bounds: BOUNDS, fitBoundsOptions: unified ? { padding: 8 } : fitOpts(), pitch: 0, bearing: 0, maxPitch: 60, dragRotate: false, pitchWithRotate: unified, touchPitch: false, minZoom: 0, maxZoom: 15, maxBounds: REGION, dragPan: true, keyboard: unified, boxZoom: false, renderWorldCopies: false, attributionControl: { compact: true, customAttribution: `<a href="https://www.openstreetmap.org/copyright">© OpenStreetMap contributors</a> · Water: OpenFreeMap © OpenMapTiles <span class="atlas-credits-extra">· ${TERRAIN_CREDIT_DEM}; Canada terrain data contains information licensed under the Open Government Licence – Canada · ${TERRAIN_CREDIT} · Depth: NOAA ETOPO1, ETOPO 2022, CRM · Lake depth: NOAA NCEI, CHS (not for navigation), NYSDEC, UVM/VCGI, MA DCR, NHDES, Maine IF&W · Radar: NOAA MRMS, Environment and Climate Change Canada, NOAA RAP · Wind and temperature: NOAA HRRR, GFS · Snow: NOAA NBM, SNODAS, ECCC · Spot heights: <a href="https://open-meteo.com/">Weather data by Open-Meteo.com</a> (ECMWF WAM, <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>, blended with NOAA GFS-Wave) </span>· <a href="/about#sources">All sources</a>` } });
    // The credits open in full at every width, then fold behind the (i) after five seconds or at the first pan, zoom or tap (the
    // OSM Foundation's attribution guidelines: shown to anyone who views the map, collapsed only on interaction or after five
    // seconds; folded from the start, as before, they were never shown). Every source is also on /about#sources.
    const credits = m.getContainer().querySelector(".maplibregl-ctrl-attrib");
    // Keep the opening attribution readable without covering the timeline.
    // The full interactive source list remains available via the info button.
    if (!unified) {
      credits?.classList.add("atlas-credit-intro");
      credits?.classList.add("maplibregl-compact-show"); credits?.setAttribute("open", "");
    } else {
      // The explorer keeps an attribution line on the map at all times.
      credits?.classList.remove("maplibregl-compact-show"); credits?.removeAttribute("open");
    }
    let creditsFolded = false, creditsTimer = 0;
    // the viewer's own pan or zoom (an event with the input that caused it), not the map framing itself on load
    const onViewerMove = (e: { originalEvent?: unknown }) => { if (e.originalEvent) foldCredits(); };
    const foldCredits = () => {
      if (creditsFolded) return;
      creditsFolded = true; window.clearTimeout(creditsTimer); m.off("movestart", onViewerMove);
      credits?.classList.remove("maplibregl-compact-show","atlas-credit-intro"); credits?.removeAttribute("open");
      requestAnimationFrame(() => layoutLabels());   // the pins and names the open credits covered come back
    };
    credits?.querySelector("summary")?.addEventListener("click", () => {
      credits.classList.remove("atlas-credit-intro");
      creditsFolded = true;
      window.clearTimeout(creditsTimer);
      m.off("movestart", onViewerMove);
    }, {once:true});
    if (!unified) {
      creditsTimer = window.setTimeout(foldCredits, 5000);
      m.on("movestart", onViewerMove); m.once("click", foldCredits);
    }
    // Set the minimum from the constrained fit, never from an arbitrary zoom.
    let framing = false;
    const mode = modeRef;
    const fitRegion = () => {
      framing = true;
      if (!unified) m.setMinZoom(0);
      m.setPadding({ top: 0, bottom: 0, left: 0, right: 0 });
      if (unified) {
        frameRegion(m, !!overlay.current);
      } else m.fitBounds(BOUNDS, { ...fitOpts(), duration: 0 });
      overviewZoom.current = m.getZoom();
      if (!unified) m.setMinZoom(overviewZoom.current);
      mode.current = "offshore"; setView("offshore");
      framing = false;
    };
    fitRegionRef.current = fitRegion;
    // the breaks' stretch of coast, clear of the top widget and the spot list (the coast is the hero; the swell field stays a step out)
    const fitCoast = (animate: boolean, onlyWhileCoast = false) => {
      if (onlyWhileCoast && mode.current !== "coast") return;   // the spots arrived, but the viewer has already moved the map
      const cv = m.getCanvas();
      if (cv.clientWidth < 240 || cv.clientHeight < 240) { mode.current = "coast"; setView("coast"); return; }   // a collapsed pane: fit once it has room (resized)
      framing = true;
      m.setPadding({ top: 0, bottom: 0, left: 0, right: 0 });
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      m.fitBounds(coastBounds(propsRef.current.spots), { padding: unified ? { top:60, bottom:56, left:20, right:55 } : { top: headerTop() + 28, bottom: Math.max(84, dFoot() + 24), left: leftPanelEdge() + 24, right: dFoot() ? 84 : 64 }, duration: animate && !reduced ? 600 : 0 });
      mode.current = "coast"; setView("coast");
      if (animate && !reduced) m.once("moveend", () => { framing = false; }); else framing = false;
    };
    fitCoastRef.current = fitCoast;
    fitRegion();
    if (!unified) fitCoast(false);
    let lastTop = headerTop();
    const resized = () => {
      const top = headerTop(), prevTop = lastTop; lastTop = top;
      layoutLabels();
      if (unified) return;
      if (snowRef.current) { /* the viewer is wherever they went */ }
      else if (m.getZoom() <= overviewZoom.current + .01) fitRegion();
      else if (mode.current === "coast") fitCoast(false);
      else if (reframe.current && performance.now() < reframe.current.until) reframe.current.run();
      else if (top > prevTop) {
        // the top widget grew (the hourly graph unfolding): the selected beach, if it was in view, moves down with its edge
        const { spots: S, selectedId: sel } = propsRef.current, s = sel ? S.find((x) => x.id === sel) : null; if (!s) return;
        const p = m.project([s.lon, s.lat]), clear = top + 40;
        if (p.y >= prevTop && p.y < clear && p.x > 0 && p.x < m.getContainer().clientWidth) m.panBy([0, p.y - clear], { duration: 0 });
      }
    };
    m.on("resize", resized);
    window.addEventListener("nesurf-top", resized);   // the header grew or shrank (hourly graph shown/hidden)
    const coastAgain = () => fitCoast(true);   // the phone sheet's Back from a break: the coast, with the answer's breaks lit
    window.addEventListener("nesurf-fit-coast", coastAgain);
    m.on("load", () => {
      // deck.gl 9.4's interleaved integration reads map.transform; MapLibre 6 no longer exposes it on Map
      const mm = m as unknown as { transform?: unknown; _camera?: { transform?: unknown }; painter?: { transform?: unknown } };
      if (mm.transform === undefined) Object.defineProperty(m, "transform", { get: () => mm._camera?.transform ?? mm.painter?.transform, configurable: true });
      // The overlay canvas starts at the browser default 300×150 and is stretched to the map for its first frames (a blurry,
      // oversized flash on load): keep it hidden until its drawing buffer matches its size, then fade it in.
      // the overlay draws at the screen's own pixel density up to 2× (overlayPixelRatio: capped at 1.5× phones got a half-sharp,
      // upscaled map with the relief in visible blocks; at a phone's full 3× the land shader ran on 2.25 times the pixels of 2×)
      const dpr = overlayPixelRatio();
      let shown = false, announced = false;
      const announce = () => {
        if (announced || !shown || !submittedLand.current || map.current !== m) return;
        announced = true;
        m.getContainer().setAttribute("data-chart-ready", "");
        window.dispatchEvent(new Event("noreast-chart-ready"));
      };
      const reveal = () => {
        announce();
        const c = overlay.current?.getCanvas(); if (shown || !c || !c.clientWidth) return;
        if (c.width >= Math.floor(c.clientWidth * dpr) - 2 && c.height >= Math.floor(c.clientHeight * dpr) - 2) { shown = true; c.style.transition = "opacity 250ms ease-out"; c.style.opacity = "1"; announce(); }
      };
      // preserveDrawingBuffer off (luma.gl turns it on): deck clears and redraws the whole canvas on every draw and nothing reads
      // it back, so the browser can swap the buffer instead of copying it on every frame
      overlay.current = new MapboxOverlay({ interleaved: false, useDevicePixels: dpr, deviceProps: { webgl: { preserveDrawingBuffer: false } }, layers: [], onAfterRender: reveal,
        // Only points are interactive. Polygon masks are needed in the colour
        // pass, but their alpha is not an object ID in the picking buffer.
        layerFilter: ({ layer, isPicking }) => !isPicking || layer.props.operation !== "mask",
        // the flat layers all lie at z = 0: stack them by draw order, not by depth. In the tilted view a shared plane z-fights
        // (the swell arrows vanished) and camera-facing labels lost their lower half to the ground in front of them. The 3D
        // layers (lifted land relief, storm columns) set their own depthCompare.
        parameters: { depthCompare: "always" } }); m.addControl(overlay.current); setReady(true);
      const oc = overlay.current.getCanvas();
      if (oc) { oc.style.opacity = "0"; setTimeout(() => { if (!shown) { shown = true; oc.style.opacity = "1"; } }, 3000); }   // never leave the map hidden
      m.touchZoomRotate.disableRotation();
    });
    // a click on empty map clears the selected break; a click on a webcam marker only opens the webcam
    m.on("click", (e) => {   // a tap on bare map clears the spot and closes the mountain card; taps on cam marks and snow chips are theirs
      const hit = String(overlay.current?.pickObject({ x: e.point.x, y: e.point.y, radius: 4 })?.layer?.id ?? "");
      if (hit.startsWith("cam") || hit.startsWith("snow-") || hit.startsWith("buoy")) return;
      if (unified) {
        const point: Position = [e.lngLat.wrap().lng, e.lngLat.lat];
        const floor = propsRef.current.seabed;
        const ray = anchorRef.current || floor ? terrainRay(m, e.point.x, e.point.y, anchorRef.current, floor) : null;
        setProbe({point,ray});
        return;
      }
      propsRef.current.onSelect(null); closeMtnRef.current();
    });
    m.on("movestart", (e) => { propsRef.current.onHover(null); setCamTip(null); if (e.originalEvent) { reframe.current = null; if (!framing && mode.current !== "custom") { mode.current = "custom"; setView("custom"); } } });   // touch never sends the hover's leave
    m.on("zoomend", () => {
      if (!unified && !framing && !snowRef.current && m.getZoom() <= overviewZoom.current + .01) fitRegion();
      else if (!framing) { mode.current = "custom"; setView("custom"); }
      // one notch ahead of maskLodFor, so the finer outline is in before the view needs it
      const z = m.getZoom(); setLodNeed((cur) => (z >= 10.5 ? "full" : z >= 8 && cur === "lo" ? "mid" : cur));
    });
    map.current = m;
    if (process.env.NODE_ENV !== "production") (window as unknown as { __map?: MLMap }).__map = m;
    const mk = markers.current;
    return () => { cancelAnimationFrame(raf.current); mk.forEach((k) => k.remove()); mk.clear(); fitRegionRef.current = null; fitCoastRef.current = null; hereMarker.current?.remove(); hereMarker.current = null; window.removeEventListener("nesurf-top", resized); window.removeEventListener("nesurf-fit-coast", coastAgain); detachSnowDevice(); m.remove(); map.current = null; overlay.current = null; setReady(false); };
  }, [layoutLabels, unified]);

  // Reset pitch before starting a new fly-to. A later jumpTo cancels that animation.
  useEffect(() => {
    const m = map.current;
    if (unified || !m || !ready) return;
    if (!tilted) {
      if (m.getPitch() !== 0) m.jumpTo({ pitch: 0 });
      m.setMaxBounds(REGION);
      m.setMinZoom(snowRef.current ? 0 : overviewZoom.current);
      return;
    }
    // A pitched camera sees beyond the flat bounds. Reserve a guard band for
    // perspective and limit the ground span as the device rotates.
    const limit = () => {
      const {clientHeight: h, clientWidth: w} = m.getCanvas();
      const floor = Math.log2(360 * Math.max(h / 3.5, w / 6) / 512);
      m.setMinZoom(Math.max(overviewZoom.current, floor));
    };
    m.setMaxBounds(PITCH_REGION);
    limit();
    m.on("resize", limit);
    m.easeTo({ pitch: 42, duration: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 400 });
    return () => { m.off("resize", limit); };
  }, [unified, tilted, ready]);

  const framedKey = useRef<number | null>(null);
  useEffect(() => {
    if (unified || face !== "surf" || !flyTo || !map.current || !ready || !beachViews) return;
    // a new pick, or the drawer opening, frames the beach; closing the drawer leaves the map where the user has moved it
    if (!drawerOpen && framedKey.current === flyTo.key) { reframe.current = null; return; }
    const initial = framedKey.current == null && new URLSearchParams(window.location.search).has("map");
    framedKey.current = flyTo.key;
    modeRef.current = "custom"; setView("beach");
    const spot = propsRef.current.spots.find((s) => s.lon === flyTo.lon && s.lat === flyTo.lat);
    const b = (spot && beachViews[spot.id]) || [flyTo.lon - .006, flyTo.lat - .004, flyTo.lon + .006, flyTo.lat + .004];
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const frame = (duration: number) => {
      const m = map.current; if (!m) return;
      // from 744 px the forecast drawer is a side panel; below it a sheet over the lower 54 %, so the beach lands between the card and the sheet
      const wide = window.innerWidth >= 744, height = el.current?.clientHeight ?? window.innerHeight, top = headerTop() + 33;
      // MapLibre adds existing camera padding to fit padding; clear prior drawer
      // offsets before framing a different area.
      m.setPadding({ top: 0, bottom: 0, left: 0, right: 0 });
      m.fitBounds([[b[0], b[1]], [b[2], b[3]]], {
        maxZoom: initial && !drawerOpen ? 11.65 : 14.2, padding: { top, bottom: !wide && drawerOpen ? Math.max(0, Math.min(Math.round(height * .56), height - top - 60)) : Math.max(216, Math.min(dFoot() + 30, height - top - 80)), left: 30, right: wide && drawerOpen ? 420 : 30 },
        duration: reduced ? 0 : duration,
      });
    };
    frame(initial ? 0 : 520);
    reframe.current = { run: () => frame(300), until: performance.now() + 1000 };
  }, [unified, face, flyTo, ready, beachViews, drawerOpen]);

  // Snow mode on: the whole extent opens up (the maxBounds become the zoom-out floor); off: back to the surf overview
  useEffect(() => {
    snowRef.current = snowOn;
    const m = map.current; if (unified || !m || !ready) return;
    if (snowOn) m.setMinZoom(0);
    else if (m.getZoom() < overviewZoom.current - .01) fitRegionRef.current?.();   // zoomed out past the surf product: back to its overview
    else m.setMinZoom(overviewZoom.current);                                        // otherwise stay put, with the surf floor back
  }, [unified, snowOn, ready]);
  // the phone layout frames each face on its answer: Surf the coast, Snow New England's mountains (once the catalogue is in),
  // Weather the whole region the radar sentence reads; the map opens on the coast, so a first Surf needs nothing
  const faceFramed = useRef<Face | null>(null);
  useEffect(() => {
    const m = map.current;
    if (unified || !ready || !m || faceFramed.current === face) return;
    // The feed has a specific position. Carry it into Weather. Return to
    // the remembered resort when entering Snow from another layer.
    if (new URLSearchParams(window.location.search).get("map") === "1") {
      if (face === "snow" && !mountains) return;
      const previous = faceFramed.current;
      faceFramed.current = face;
      if (previous && face === "snow") {
        const mt = mountains?.find(x => x.id === snowTarget);
        if (mt) flyToMountainRef.current(mt);
      }
      return;
    }
    if (!phoneD) return;
    if (face === "snow" && !mountains) return;
    const first = faceFramed.current === null; faceFramed.current = face;
    if (first && (new URLSearchParams(window.location.search).has("spot") || new URLSearchParams(window.location.search).has("m"))) return;
    if (face === "surf") { if (!first) fitCoastRef.current?.(true); return; }
    if (face === "weather") { fitRegionRef.current?.(); return; }
    const ne = mountains!.filter((x) => x.region in NE_RANGES);
    if (!ne.length) return;
    let w = Infinity, e = -Infinity, so = Infinity, n = -Infinity;
    for (const x of ne) { w = Math.min(w, x.lon); e = Math.max(e, x.lon); so = Math.min(so, x.lat); n = Math.max(n, x.lat); }
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    modeRef.current = "custom"; requestAnimationFrame(() => setView("custom"));
    m.setPadding({ top: 0, bottom: 0, left: 0, right: 0 });
    m.fitBounds([[w, so], [e, n]], { padding: { top: headerTop() + 24, bottom: Math.max(130, dFoot() + 24), left: 24, right: 72 }, duration: first || reduced ? 0 : 700 });
  }, [unified, phoneD, ready, face, mountains, snowTarget]);
  const flyToMountain = useCallback((mt: Mountain, initial = false) => {
    const m = map.current; if (!m) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    modeRef.current = "custom"; setView("custom");
    m.setPadding({ top: 0, bottom: 0, left: 0, right: 0 });
    m.fitBounds(mountainBounds(mt), { maxZoom: initial ? 10 : 11, padding: unified ? { top:58, bottom:50, left:24, right:55 } : { top: headerTop() + 40, bottom: Math.max(130, dFoot() + 30), left: 40, right: 40 }, duration: reduced || initial ? 0 : 520 });
  }, [unified]);
  useEffect(() => { flyToMountainRef.current = flyToMountain; }, [flyToMountain]);
  // a chip tap: the mountain's peek card (a second tap on the same chip closes it)
  const pickMountain = useCallback((mt: Mountain) => {
    if (unified) {
      setProbe(null);
      if (overview && mt.id === snowTarget) { setOverview(false); return; }
      if (mt.page && mt.id !== snowTarget) onMountainFocus?.(mt.id);
      else setMtnSel({ id: mt.id, stage: "panel", cam: null });
      return;
    }
    setMtnSel(cur => cur?.id === mt.id && cur.stage === "peek" ? null : { id: mt.id, stage: "peek", cam: null });
  }, [unified, overview, snowTarget, onMountainFocus]);
  // the peek card rides a marker above the mountain's summit; a new mountain moves it, closing removes it. It flips below the
  // point when it would run under the header (the header sits over the map and would take the taps), measured after paint.
  // On a phone it is a card at the foot of the screen instead (a 400 px card centred on a point runs off a 390 px screen).
  const narrow = useSyncExternalStore(subscribeNarrow, () => window.matchMedia(NARROW_MQ).matches, () => false);
  const [peekFlip, setPeekFlip] = useState(false);
  // the peek's point: a mountain's summit, or a break's pin (the card clears the 44 px pin)
  const peekAt = unified ? null : mtnSel?.stage === "peek" && mtnSelM ? { lon: mtnSelM.summit[0], lat: mtnSelM.summit[1], up: 24 }
    : place?.stage === "peek" ? { lon: place.lon, lat: place.lat, up: 30 } : null;
  const peekLon = peekAt?.lon ?? null, peekLat = peekAt?.lat ?? null, peekUp = peekAt?.up ?? 0;
  // Opening a card also brings all of it into the open map (as an info window auto-pans): below the top widget, above the time
  // bar and the pills, clear of the spot list and the rail. It ran off the foot of a 1024 x 768 window and under the bar. The
  // app's own moves (the flight to the break, a zoom button) end with the card in view again; the viewer's drags and zooms
  // (a move with an originalEvent) leave it wherever they put it.
  useEffect(() => {
    const m = map.current; if (!m || !ready || !peekHost || narrow || peekLon === null || peekLat === null) { peekBox.current = null; return; }
    const at: [number, number] = [peekLon, peekLat];
    const k = new Marker({ element: peekHost, anchor: peekFlip ? "top" : "bottom", offset: [0, peekFlip ? peekUp - 2 : -peekUp] }).setLngLat(at).addTo(m);
    // A card taller than the open map (a phone on its side) is trimmed to fit (mountain-panel.css: its camera row goes, the name
    // and Open stay; it scrolls if still too tall), or it covered the bar. Its full height is measured only while untrimmed, so
    // trimming never flips it back. (The host is the marker's element: written through the marker, not the state that holds it.)
    const host = k.getElement();
    delete host.dataset.tight;
    const measured = { full: 0 };
    const place = (e?: { originalEvent?: unknown }) => {
      const card = host.firstElementChild as HTMLElement | null, w = card?.getBoundingClientRect().width || 400;
      const p = m.project(at), cv = m.getCanvas(), b = openBand(cv.clientWidth, cv.clientHeight);
      const top = b.top + 8, bottom = footTop(cv.clientHeight) - 8, left = b.left + 8, right = b.right - 8;
      if (!("tight" in host.dataset)) measured.full = card ? card.scrollHeight + 2 : 240;
      const room = Math.max(140, bottom - top), full = measured.full;
      if (full > room) { host.dataset.tight = ""; host.style.setProperty("--peek-max", `${room}px`); } else delete host.dataset.tight;
      const h = full > room ? Math.min(room, card?.getBoundingClientRect().height || room) : full;
      peekBox.current = { at, up: peekUp, flip: peekFlip, w, h };
      // below the point only when it fits there and not above it; else above, with the map moved to make room
      const flip = p.y - peekUp - h < top && p.y + peekUp + h <= bottom;
      if (flip !== peekFlip) { setPeekFlip(flip); return; }   // the effect runs again with the card on its new side
      if (!e?.originalEvent && !m.isMoving()) {
        const y0 = flip ? p.y + peekUp - 2 : p.y - peekUp - h, y1 = y0 + h, x0 = p.x - w / 2, x1 = p.x + w / 2;
        const dx = x1 - x0 > right - left ? (x0 + x1 - left - right) / 2 : x0 < left ? x0 - left : x1 > right ? x1 - right : 0;
        const dy = y1 - y0 > bottom - top || y0 < top ? y0 - top : y1 > bottom ? y1 - bottom : 0;
        if (Math.abs(dx) > 1 || Math.abs(dy) > 1) { m.panBy([dx, dy], { duration: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 350 }); return; }
      }
      layoutLabels();
    };
    const raf = requestAnimationFrame(() => place()); m.on("moveend", place);
    // the names the card held off come back once it closes (the map may not move again for a while)
    return () => { cancelAnimationFrame(raf); m.off("moveend", place); k.remove(); peekBox.current = null; requestAnimationFrame(() => layoutLabels()); };
  }, [ready, peekHost, narrow, peekLon, peekLat, peekUp, peekFlip, layoutLabels]);
  const flownTo = useRef(!new URLSearchParams(window.location.search).has("m"));
  useEffect(() => {   // ?snow=1&m=<id>: fly to the mountain once the catalogue is in
    if (unified || !mountains || !ready || flownTo.current) return;
    const id = new URLSearchParams(window.location.search).get("m"), mt = id ? mountains.find((x) => x.id === id) : null; if (!mt) return;
    flownTo.current = true; flyToMountain(mt, true);
  }, [unified, snowOn, mountains, ready, flyToMountain]);



  // a cluster pin: zoom until its breaks stand apart (the nearest pair in the data, Jenness and Rye Rocks, parts above zoom 12)
  const zoomToBreaks = useCallback((members: MapSpot[]) => {
    const m = map.current; if (!m) return;
    let w = Infinity, e = -Infinity, so = Infinity, n = -Infinity;
    for (const x of members) { w = Math.min(w, x.lon); e = Math.max(e, x.lon); so = Math.min(so, x.lat); n = Math.max(n, x.lat); }
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    m.setPadding({ top: 0, bottom: 0, left: 0, right: 0 });
    m.fitBounds([[w, so], [e, n]], { padding: unified ? { top:60, bottom:58, left:40, right:62 } : { top: headerTop() + 70, bottom: Math.max(100, dFoot() + 30), left: leftPanelEdge() + 70, right: 80 }, maxZoom: 14.2, duration: reduced ? 0 : 500 });
  }, [unified]);
  // L4 HTML pins + callouts
  useEffect(() => {
    const m = map.current; if (!m || !ready) return;
    const seen = new Set<string>();
    for (const s of visibleSpots) {
      seen.add(s.id);
      let k = markers.current.get(s.id);
      if (!k) {
        // the pin (a 44 px circle on the break's exact coordinates), then the name tag (or the callout) with the camera chip joined to it
        const root = document.createElement("div");
        root.addEventListener("click", (ev) => {
          ev.stopPropagation();
          const target = ev.target as Element, cam = target.closest<HTMLElement>("[data-cam]");
          if (cam) { openGroupRef.current(cam.dataset.cam!); return; }
          if (!target.closest("[data-spot]")) return;
          const members = clusters.current.get(s.id);
          if (members) zoomToBreaks(members); else propsRef.current.onSelect(s.id);
        });
        // the hover card is for a mouse: a tap also fires the emulated mouseenter, which left the card stuck open over the map
        root.addEventListener("pointerenter", (ev) => {
          if (ev.pointerType !== "mouse" || !window.matchMedia("(hover: hover)").matches || clusters.current.has(s.id) || !(ev.target as Element).closest?.("[data-spot]")) return;
          const r = map.current?.getContainer().getBoundingClientRect(); if (!r) return;
          spotHoverRef.current?.(propsRef.current.spots.find((x) => x.id === s.id) ?? s, ev.clientX - r.left, ev.clientY - r.top);
        }, true);
        root.addEventListener("pointerleave", (ev) => { if (ev.pointerType === "mouse") propsRef.current.onHover(null); }, true);
        k = new Marker({ element: root, anchor: "center" }).setLngLat([s.lon, s.lat]).addTo(m); markers.current.set(s.id, k); pinHtml.current.delete(s.id);   // a new element: its markup is written below   // the circle's centre on the point; tags grow to the right
      }
      const sel = selectedId === s.id, g = cameras ? spotCamGroups.get(s.id) : undefined, name = esc(s.name.split(" (")[0]);
      const label = `${s.name}, ${faceLabel(s.face_ft, unit)}, ${TIER_WORD[s.tier]}, score ${s.score}${g ? `, ${g.cams.length === 1 ? "1 webcam" : `${g.cams.length} webcams`}` : ""}, select forecast`;
      // selected: the pin takes a white ring and its tag the pressed ice glass; the callout reads "NAME · 5 ft @ 9s (E) · ESE Wind"
      const html = `<div class="nesurf-spot-row"${g ? " data-cams" : ""}${sel ? " data-sel" : ""} style="--tier:${TIER[s.tier]}"><button class="nesurf-spot-btn" data-spot aria-pressed="${sel}" aria-label="${esc(label)}" data-label="${esc(label)}"><b class="nesurf-spot-num">${esc(heightNumber(s.face_ft, unit))}</b><b class="nesurf-spot-count"></b><i class="nesurf-pin-cam" aria-hidden="true">${CAM_BADGE}</i></button><span class="nesurf-spot-tags"><button class="nesurf-spot-name" data-spot tabindex="-1" aria-hidden="true"><span class="nesurf-spot-label" data-name="${name}">${name}</span>${s.callout ? `<span class="nesurf-spot-callout"><b>${name}</b>· ${esc(s.callout.replace(/\s*\|\s*/g, " · "))}</span>` : ""}</button>${g ? camChip(g, camId === g.id) : ""}</span></div>`;
      // a pin's markup is replaced only when it changes (the hour, the selection, the unit): layoutLabels' placement stays
      if (pinHtml.current.get(s.id) !== html) { k.getElement().innerHTML = html; pinHtml.current.set(s.id, html); }
    }
    for (const [id, k] of markers.current) if (!seen.has(id)) { k.remove(); markers.current.delete(id); pinHtml.current.delete(id); }
    // the first spots: frame their coast (the map opened on the region's whole coast before they arrived)
    if (!unified && !coastFramedForSpots.current && spots.length) { coastFramedForSpots.current = true; fitCoastRef.current?.(false, true); }
    layoutLabels();
  }, [unified, cameras, zoomToBreaks, spots, visibleSpots, ready, selectedId, spotCamGroups, camId, featuredId, unit, layoutLabels]);

  useEffect(() => {
    const m = map.current; if (!m || !ready) return;
    // chrome that slides (the forecast drawer, the rail stepping aside) settles without a camera move
    const settled = (e: TransitionEvent) => { if ((e.target as Element).matches?.(".nesurf-drawer, .nesurf-rail")) layoutLabels(); };
    // a gesture measures the panels as it starts and lays out again, measured afresh, as it ends (a panel can open mid-flight)
    const moved = () => layoutLabels("move"), started = () => { chromeCache.current = null; }, ended = () => layoutLabels();
    m.on("movestart", started); m.on("move", moved); m.on("moveend", ended); document.addEventListener("transitionend", settled);
    return () => { m.off("movestart", started); m.off("move", moved); m.off("moveend", ended); document.removeEventListener("transitionend", settled); };
  }, [ready, layoutLabels]);
  const sheetOpen = place?.stage === "panel" || mtnSel?.stage === "panel";
  useEffect(() => { layoutLabels(); }, [drawerOpen, sheetOpen, layoutLabels]);
  useEffect(() => { layoutLabels(); }, [litIds, phoneD, layoutLabels]);

  // Opening a webcam brings its beach into the open part of the map, beside the viewer (a sheet on phones), unless it is already there
  useEffect(() => {
    if (unified) return;
    const m = map.current, g = camId ? camGroups.find((x) => x.id === camId) : null; if (!m || !g) return;
    const cv = m.getCanvas(), w = cv.clientWidth, h = cv.clientHeight, b = openBand(w, h), p = m.project([g.lon, g.lat]);
    if (p.x > b.left + 40 && p.x < b.right - 40 && p.y > b.top + 40 && p.y < b.bottom - 40) return;
    // the pin a little left of the middle: its name tag grows to the right
    const { left = 0, right = 0, top = 0, bottom = 0 } = m.getPadding(), cx = (left + w - right) / 2, cy = (top + h - bottom) / 2;
    const x = Math.max(b.left + 24, (b.left + b.right) / 2 - 70), y = (b.top + b.bottom) / 2 + 14;
    m.easeTo({ center: [g.lon, g.lat], offset: [x - cx, y - cy], duration: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 450 });
  }, [unified, camId, camGroups]);

  // Near me: a blue dot on the viewer's position; a new fix eases the map to it (zoomed to the nearby breaks)
  useEffect(() => {
    const m = map.current; if (!m || !ready) return;
    if (!here) { hereMarker.current?.remove(); hereMarker.current = null; return; }
    if (!hereMarker.current) { const el = document.createElement("div"); el.className = "nesurf-here"; el.setAttribute("role", "img"); el.setAttribute("aria-label", "Your position"); hereMarker.current = new Marker({ element: el, anchor: "center" }).setLngLat([here.lon, here.lat]).addTo(m); el.style.zIndex = "7"; el.style.pointerEvents = "none"; }   // above the pins (small), never in the way of a tap
    else hereMarker.current.setLngLat([here.lon, here.lat]);
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    m.easeTo({ center: [here.lon, here.lat], zoom: Math.max(m.getZoom(), 9.6), padding: { top: 0, bottom: 0, left: 0, right: 0 }, offset: [leftPanelEdge() / 2, headerTop() / 2], duration: reduced ? 0 : 700 });
  }, [here, ready]);

  // camId selection updates cam highlight without tearing down the RAF loop
  const camIdRef = useRef(activeCamera);
  useEffect(() => { camIdRef.current = activeCamera; redrawRef.current(); }, [activeCamera]);

  // deck.gl frame loop: update animated layers at up to 30 fps (animation state lives here)
  useEffect(() => {
    if (!ready) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    let last = 0, paused = performance.now();
    let cachedLayers: Layer[] | null = null, cachedZoom = -1, cachedCamId: string | null = null;
    // Do label collision work only near the viewport. Retain a wide margin
    // during drags so panning doesn't recreate layers on every frame.
    let labelBox: Box | null = null;
    let nearbyMountains = mountains;
    const keep = keepRef.current;
    // webcam markers: touch gets a 44 px target and no hover card (a tap fires the hover and never its leave)
    const coarse = window.matchMedia("(pointer: coarse)").matches, canHover = window.matchMedia("(hover: hover)").matches;
    const samples: number[] = [];
    const profiling = process.env.NODE_ENV !== "production" && new URLSearchParams(location.search).has("perf");
    // hover reports come with every pointer move over a buoy or a webcam mark: the tooltip state changes only when the thing
    // under the pointer does (a buoy's tooltip re-rendered the whole page on each move)
    let buoyHover: string | null = null, camHover: CamMark | null = null;
    let gesture = false;
    const interacting = new Set<number>();
    const controlDown=(e:PointerEvent)=>{
      if((e.target as Element)?.closest?.(".ex-panel,.ex-toolbar,.d-sheet,.d-tabs,.d-layers,.nesurf-mpanel,.nesurf-drawer,.nesurf-mpeek")) interacting.add(e.pointerId);
    };
    const controlUp=(e:PointerEvent)=>{interacting.delete(e.pointerId)};
    document.addEventListener("pointerdown",controlDown,true);
    document.addEventListener("pointerup",controlUp,true);
    document.addEventListener("pointercancel",controlUp,true);
    const gestureOn = () => { gesture = true; };
    const gestureOff = () => {
      gesture = false;
      if (unified) {
        settledRevision.current++;
        cachedLayers = null;
        redrawRef.current();
      }
    };
    // Keep playback, camera moves and data changes independent of decorative motion.
    // Static phone views need no repeating deck.gl updates.
    const motion = () => !reduced.matches && !animationPaused && !camSel &&
      ((!unified && !coarse && swellOn) || (windOn && !!windFlowRef.current?.trips.length) ||
        (swellOn && (anim==="lines" || anim==="trails" || look==="streaks")));
    const tick = () => {
      if (document.hidden) return;
      const animate = motion();
      raf.current = animate ? requestAnimationFrame(tick) : 0;
      const now = performance.now();
      // phones: the swell moves at 20 fps, and while a finger pans or pinches the map at 8, so the gesture keeps the main thread
      // and the GPU (each update rebuilds the layers and redraws a full-density canvas; at 30 fps a phone had no time left for
      // the touch itself: Reed, 2026-11-29 "the mobile felt laggy"). Desktop keeps 30 fps.
      const frameMs = coarse ? (gesture ? 125 : 50) : 1000/30;
      if (animate && last && (interacting.size || now-last < frameMs)) return;
      if (animate) animationTime.current += Math.min(0.1, Math.max(0, (now-paused)/1000));
      paused = now; last = animate ? now - ((now-last) % frameMs) : now;
      const ov = overlay.current; if (!ov) return;
      const { ribbon: R, wind: Wf, buoys: Bu, wavefield: WF, onHover: hov } = propsRef.current;
      const t = animationTime.current;
      const zoom = map.current?.getZoom() ?? 12;
      const coastBlend = clamp01((zoom-7)/2);
      const crestBlend = clamp01((zoom - 8) / 1.5);                   // crests are the coastal picture: none at the overview, full from zoom 9.5
      const mpp = metresPerPixel(zoom, map.current?.getCenter().lat ?? 43);
      const streakRate = [40 * mpp / 9000, 40 * mpp / 2500];           // points per second so a streak crosses ~40 px/s at any zoom (tier 0 ≈ 9 km steps, tier 1 ≈ 2.5 km)
      const keepRank = zoom < 7.5 ? 0.5 : 1;                           // tier 1 (regional) streaks appear once the domain fills the view
      const lod = crestLod(zoom);
      // the land lifts by reliefExaggeration(zoom) × live tilt (StylizedTerrainTile.draw); water follows the same factor. With the
      // radar in 3D the lift is capped (radar3d.ts) and the storm tops share it, so rain and hills stand on one vertical scale
      const maxLift = radarOn && tilted ? RADAR3D_MAX_LIFT : Infinity;
      const lift = Math.min(reliefExaggeration(zoom), maxLift);
      const waterZ = lift * clamp01((map.current?.getPitch() ?? 0) / 55);
      if (waterZ !== waterMatrix.current.z) waterMatrix.current = { z: waterZ, m: zScale(waterZ) };
      const oceanSet = oceanLods;
      const landLod = pickLod(landLods, maskLodFor(zoom)), oceanLod = pickLod(oceanSet, maskLodFor(zoom));
      const landMaskId = `terrain-land-mask-${landLod ?? "none"}`, oceanMaskId = `ocean-mask-${oceanLod ?? "none"}`;
      const terrainClip = { ...TERRAIN_CLIP, maskId: landMaskId }, oceanClip = { ...OCEAN_CLIP, maskId: oceanMaskId };
      const ribbonBlend = (unified ? (face === "surf" && windOn ? .76 : 0) : 1) * clamp01((zoom - 9) / 1.5);
      // Swell over the colour: one of three styles on the same refracted field (swellStyles.ts, swellFlow.ts)
      let trails: FlowTrail[] = [];
      const sc = styleCache.current;
      if (flowAt && map.current && swellOn) {
        const b = map.current.getBounds(), cv = map.current.getCanvas(), view: Box = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()];
        const zNow = zoom, mppAt = (lat: number) => metresPerPixel(zNow, lat);   // per-point latitude: equal screen size and speed across the view
        const now = performance.now(); if (zoom !== lastZoom.current) { lastZoom.current = zoom; lastMoveAt.current = now; }
        const settled = now - lastMoveAt.current > 250;
        if (sc.at !== flowAt || sc.anim !== anim) Object.assign(sc, { at: flowAt, anim, level: NaN, box: null, seeds: [], arrows: [], arrowZoom: NaN, lines: null, pulses: [], pulseZoom: NaN });
        if (anim === "arrows") {
          const L = Math.floor(zoom);
          if (sc.level !== L || !sc.box || !boxInside(view, sc.box)) { sc.box = padBox(view); sc.level = L; sc.seeds = arrowSeeds(flowAt, L, sc.box); sc.arrowZoom = NaN; }
          if (sc.arrowZoom !== zoom) { sc.arrows = arrowPaths(sc.seeds, zoom, mppAt); sc.arrowZoom = zoom; }
        }
        if (anim === "lines") {
          const z0 = Math.floor(zoom * 2) / 2;
          if (!sc.lines || (settled && (sc.level !== z0 || !sc.box || !boxInside(view, sc.box)))) { sc.box = padBox(view); sc.level = z0; sc.lines = flowLines(flowAt, z0, sc.box); sc.pulseZoom = NaN; }
          if (!(Math.abs(sc.pulseZoom - zoom) < 0.03)) { sc.pulses = linePulses(sc.lines, mppAt((view[1] + view[3]) / 2)); sc.pulseZoom = zoom; }
        }
        if (anim === "trails") {
          const dt = Math.min(0.1, Math.max(0, t - lastFlowT.current)); lastFlowT.current = t;
          if (dt > 0) particles.current.step(t, dt, flowAt, view, mppAt, Math.round(Math.min(4200, Math.max(700, (cv.clientWidth * cv.clientHeight) / 240))));
          trails = particles.current.trails(flowAt, 1, (ft) => arcColor(ft, stops));
        }
      }
      const flowLayer = () => new TripsLayer<FlowTrail>({ id: "swell-flow", ...terrainClip, data: trails, getPath: (d) => d.path, getTimestamps: (d) => d.times, getColor: (d) => d.color, getWidth: (d) => d.width,
        widthUnits: "pixels", capRounded: true, jointRounded: true, trailLength: particles.current.style.trailS, currentTime: t, fadeTrail: true, pickable: false });
      const baseLinesLayer = () => new PathLayer<FlowLine>({ id: "swell-lines-base", ...terrainClip, data: sc.lines ?? [], getPath: (d) => d.path, getColor: (d) => [255, 255, 255, Math.round(60 * d.alpha)], getWidth: 1, widthUnits: "pixels", jointRounded: true, pickable: false });
      const pulseLayer = () => new TripsLayer<Pulse>({ id: "swell-lines", ...terrainClip, data: sc.pulses, getPath: (d) => d.path, getTimestamps: (d) => d.times,
        getColor: (d) => [255, 255, 255, Math.round(235 * d.alpha)], getWidth: (d) => 1.3 + 2.2 * clamp01(d.ft / 15), widthUnits: "pixels", capRounded: true, jointRounded: true, trailLength: LINE_PULSE_S, currentTime: t % LINE_GAP_S, fadeTrail: true, pickable: false });
      const arrowHaloLayer = () => new PathLayer<ArrowPath>({ id: "swell-arrows-halo", ...terrainClip, data: sc.arrows, getPath: (d) => d.path, getColor: (d) => [15, 25, 35, Math.round((unified ? 93 : 160) * d.alpha)], getWidth: (d) => d.width + 2.5, widthUnits: "pixels", capRounded: true, jointRounded: true, pickable: false });
      const arrowLayer = () => new PathLayer<ArrowPath>({ id: "swell-arrows", ...terrainClip, data: sc.arrows, getPath: (d) => d.path, getColor: (d) => unified ? [195, 235, 251, Math.round(206 * d.alpha)] : [255, 255, 255, Math.round(240 * d.alpha)], getWidth: (d) => d.width, widthUnits: "pixels", capRounded: true, jointRounded: true, pickable: false });
      // The radar: the frame on screen (the picked one once loaded, else the nearest loaded one before it) and, mid-fade in the loop,
      // the next one too; both slide along the worker's storm vector so echoes travel instead of dissolving (lib/radarMotion.ts)
      const radarOpacity = RADAR_OPACITY;
      // one layer per frame, named by its scan time: the frame fading in is the next step's frame on screen, so its texture is
      // uploaded once as it enters (named by slot, "radar"/"radar-b", every step re-uploaded both)
      const radarLayers = (): Layer[] => {
        if (r3dDemo !== null && radarOn && tilted && radar3d?.ground) return [new BitmapLayer({ id: `${RADAR_ID}ground`, image: radar3d.ground, bounds: radar3d.bounds, opacity: radarOpacity, pickable: false,
          textureParameters: { minFilter: "linear", magFilter: "linear" }, parameters: { depthCompare: "always", depthWriteEnabled: false } })];
        const r = radarDrawRef.current; if (!r) return [];
        const { i, f } = radarPosRef.current;
        let ia = Math.min(i, r.frames.length - 1); while (ia >= 0 && !r.frames[ia]) ia--;
        if (ia < 0) return [];
        const bitmap = (id: string, image: HTMLImageElement, bounds: [number, number, number, number], opacity: number) =>
          new BitmapLayer({ id, image, bounds, opacity, pickable: false, textureParameters: { minFilter: "linear", magFilter: "linear" },
            // in 3D it lies at sea level under the lifted relief: drawn over it (no depth test) so the whole picture shows, under the 3D rain
            parameters: tilted ? { depthCompare: "always", depthWriteEnabled: false } : undefined });
        const ib = ia + 1, B = f > 0 && ib < r.frames.length ? r.frames[ib] : null;
        if (!B) return [bitmap(`${RADAR_ID}${r.times[ia]}`, r.frames[ia]!, r.bounds, radarOpacity)];
        const [vx, vy] = r.motion[ib] ?? r.motion[ia] ?? [0, 0];
        const steps = (r.times[ib] - r.times[ia]) / 120_000;   // the vector is per 2-minute step; a missed scan makes the gap two
        const [oa, ob] = fadeOpacities(f, radarOpacity);
        return [bitmap(`${RADAR_ID}${r.times[ia]}`, r.frames[ia]!, shiftBounds(r.bounds, r.w, r.h, vx * steps * f, vy * steps * f), oa),
          bitmap(`${RADAR_ID}${r.times[ib]}`, B, shiftBounds(r.bounds, r.w, r.h, -vx * steps * (1 - f), -vy * steps * (1 - f)), ob)];
      };
      // the wind: one comet per line, running at its own speed (windFlow.ts); in 3D drawn over the relief like the radar
      const windLayer = (): Layer | null => {
        const f = windFlowRef.current; if (!f || !f.trips.length) return null;
        return new TripsLayer<WindTrip>({ id: "wind-flow", data: f.trips, getPath: (d) => d.path, getTimestamps: (d) => d.times, getColor: [255, 255, 255, 215],
          getWidth: 1.7, widthUnits: "pixels", capRounded: true, jointRounded: true, trailLength: f.trail, currentTime: (t * f.rate) % f.loop, fadeTrail: true, pickable: false,
          parameters: tilted ? { depthCompare: "always", depthWriteEnabled: false } : undefined });
      };
      const curCamId = camIdRef.current;
      let out: Layer[];
      if (unified && snowOn && mountains && map.current && (zoom >= 7 || labelBox)) {
        const b = map.current.getBounds();
        const visible: Box = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()];
        if (zoom < 7) {
          labelBox = null;
          nearbyMountains = mountains;
          cachedLayers = null;
        } else if (!labelBox || !boxInside(visible, labelBox) || zoom !== cachedZoom) {
          const [w,s,e,n] = labelBox = padBox(visible, tilted ? 1.5 : .65);
          nearbyMountains = mountains.filter(({summit:[x,y]}) => x >= w && x <= e && y >= s && y <= n);
          cachedLayers = null;
        }
      }
      if (cachedLayers && cachedZoom === zoom && cachedCamId === curCamId) {
        let radarPlaced = false;   // the radar's place in the stack: its first layer there becomes this frame's radar layers
        out = cachedLayers.flatMap((layer) => layer.id.startsWith(RADAR_ID) ? (radarPlaced ? [] : (radarPlaced = true, radarLayers())) : layer.id === "wind-flow" ? [] : [(layer.id === "wide-swell" || layer.id === "wide-swell-local" || layer.id === "wavefronts" || layer.id.startsWith("swell-train-")) ? (layer as RollingWavefrontsLayer).clone({time:t})
          : layer.id === "swell-flow" ? flowLayer()
          : layer.id === "swell-lines" ? pulseLayer()
          : layer.id === "swell-lines-base" ? baseLinesLayer()
          : layer.id === "swell-arrows-halo" ? arrowHaloLayer()
          : layer.id === "swell-arrows" ? arrowLayer()
          : layer.id === "buoy-pings" ? (layer as ScatterplotLayer<MapBuoy>).clone({ ...pingProps(t), updateTriggers: { getRadius: t, getLineColor: t } })
          : layer.id === "swell-streaks-0" ? (layer as TripsLayer).clone({ currentTime: (t * streakRate[0]) % STREAK_LOOP })
          : layer.id === "swell-streaks-1" ? (layer as TripsLayer).clone({ currentTime: (t * streakRate[1]) % STREAK_LOOP })
          : (layer.id === "lake-names" || layer.id==="cams" || layer.id.startsWith("cam-") || layer.id.startsWith("snow-")) && layer.props.modelMatrix !== waterMatrix.current.m ? layer.clone({ modelMatrix: waterMatrix.current.m })
          : layer]);
        const insertUnder = (ls: Layer[]) => {
          let k = out.findIndex((l) => l.id === "terrain-towns");
          if (k < 0) k = out.findIndex((l) => l.id === "depth-labels" || l.id === "buoy-pings" || l.id === "buoys" || l.id === "cams");
          if (k < 0) out.push(...ls); else out.splice(k, 0, ...ls);
        };
        // the radar's first frame arrives after this cache was built: it goes in under the names
        if (radarDrawRef.current && !out.some((l) => l.id.startsWith(RADAR_ID))) insertUnder(radarLayers());
        // the wind's comets move every frame (and its lines are rebuilt when the camera settles): always fresh, under the names
        const wl = windLayer(); if (wl) insertUnder([wl]);
      } else {
      out = [];
      // every loaded detail level stays tessellated (hidden ones cost nothing to draw), so crossing a zoom threshold never stalls
      for (const k of MASK_LODS) if (landLods[k] && (k === landLod || lodsWarm)) out.push(new GeoJsonLayer({ id: `terrain-land-mask-${k}`, data: landLods[k], operation: "mask", visible: k === landLod, filled: true, stroked: false }));
      for (const k of MASK_LODS) if (oceanSet[k] && (k === oceanLod || lodsWarm)) out.push(new GeoJsonLayer({ id: `ocean-mask-${k}`, data: oceanSet[k], operation: "mask", visible: k === oceanLod, filled: true, stroked: false }));
      if (geometry) {
        if (!bathy) out.push(new BitmapLayer({id:"wide-seabed",...terrainClip,image:"/data/wide-ocean/depth.png",bounds:[-78-1/120,35-1/120,-55+1/120,50+1/120],_imageCoordinateSystem:"lnglat",textureParameters:{minFilter:"linear",magFilter:"linear"}}));
        if (!bathy) out.push(new GeoJsonLayer({id:"wide-isobaths",...terrainClip,data:"/data/wide-ocean/contours.geojson",filled:false,stroked:true,getLineColor:[115,179,190,90],getLineWidth:.8,lineWidthUnits:"pixels",pickable:false}));
        // The regional CRM depth shading fades out over its outer 12 % so it never ends on a rectangle against the ETOPO seabed.
        // (The former box-shaped water tint over the ocean domain is gone for the same reason.)
        // the 3601×2401 regional depth (46 MB on the GPU with its mips) loads once the view first nears its zoom, then stays
        if (zoom >= 6.5) offshoreSeen.current = true;
        if (!bathy && offshoreSeen.current) out.push(new FeatheredBitmapLayer({ id: "offshore-depth", ...oceanClip, opacity: coastBlend, visible: coastBlend > 0.01, feather: 0.12, image: `/data/${REGION_ID}/offshore-depth.png?v=${O.version}`,
          bounds: geometry.offshoreBounds, _imageCoordinateSystem: "lnglat", textureParameters: { minFilter: "linear", magFilter: "linear" } }));
        // Depth on: ONE seafloor for the whole map (SeafloorLayer.ts: ETOPO 2022 + CRM tiles, log-depth tint, physical-slope
        // hillshade, isobaths from the same data); the stitched rasters and the three contour sets above and below sit it out
        if (bathy) out.push(seafloorLayer(terrainClip,"base",unified && tilted && !swellOn));
        if (!bathy) out.push(new PathLayer<DepthContour>({ id: "regional-depth-contours", ...oceanClip, data: geometry.regionalContours,
          getPath: (f) => f.geometry.coordinates, getColor: [106,157,178,100], getWidth: 1,
          widthUnits: "pixels", capRounded: true, jointRounded: true, antialiasing: true,
          opacity: Math.min(.65, Math.max(0, (zoom-7)/2)), visible: zoom > 7.02 /* opacity 0 still draws every line */ }));
        // Actual depth isolines, not polygon outlines: never double-stroke adjacent bands.
        if (!bathy) out.push(new PathLayer<DepthContour>({ id: "depth-contours", ...oceanClip, data: geometry.contours,
          getPath: (f) => f.geometry.coordinates, getColor: (f) => (f.properties.major ? [126, 179, 192, 205] : [93, 151, 173, 150]),
          getWidth: (f) => (f.properties.major ? 1.6 : 1), widthUnits: "pixels", capRounded: true, jointRounded: true, antialiasing: true,
          opacity: Math.min(1, Math.max(0, (zoom-10)/2)), visible: zoom > 10.02 }));
      }
      const beforeId = "deck-anchor";
      // Swell chart: Hs colour over the seabed (thinned near the coast so the CRM bathymetry reads), storm peak labels, flow trails
      if (heightField) out.push(new BitmapLayer({ id: "swell-height", ...terrainClip, image: heightField.image, bounds: heightField.bounds, _imageCoordinateSystem: "lnglat",
        opacity: 0.95 * (1 - (bathy ? .40 : .23) * clamp01((zoom - 8.5) / 2.5)) /* the 25 km colour cannot vary along a beach: let the seabed show near shore */, textureParameters: { minFilter: "linear", magFilter: "linear" } }));
      // Depth + Swell together: the floor's shade and isobaths ride OVER the swell colour (the hillshade-overlay convention), so
      // the forecast keeps its hue and the topography still reads; the floor's tint stays underneath for the water the chart lacks
      if (bathy && swellOn && heightField) out.push(seafloorLayer(terrainClip, "relief"));
      // vector contours at every ramp stop (majors every 5 ft); gone by beach zoom, where the 25 km field has nothing to say
      if (heightField && zoom < 10) out.push(new PathLayer<Contour>({ id: "swell-contours", ...terrainClip, data: heightField.contours, getPath: (d) => d.path, opacity: 1 - clamp01((zoom - 8.5) / 1.5),
        getColor: d => d.major ? [6, 26, 43, 152] : [7, 35, 58, 94], getWidth: d => d.major ? 1.35 : .85, widthUnits: "pixels", jointRounded: true, capRounded: true, pickable: false }));
      // Webcams away from the forecast spots (markers further down): the soft view cone over the surf each one films lies under
      // the swell arrows and the land, so the arrows stay white and the fan starts at the waterline
      // the beaches always; the mountains in snow mode (where the beaches sit out) and on the surf map once the hills are in view
      const mountainShown = snowOn || zoom >= MOUNTAIN_CAM_ZOOM ? mountainSites : NO_GROUPS;
      const shownCams = !cameras || (unified && zoom < 6.15) ? NO_GROUPS : keep("shown-cams", [snowOn, mountainShown, beachSites], () => snowOn ? mountainShown : mountainShown.length ? [...beachSites, ...mountainShown] : beachSites);
      out.push(new IconLayer<CamGroup>({ id: "cam-cones", visible: zoom >= 9, data: keep("cam-cones", [shownCams], () => shownCams.filter((g) => !isMountainGroup(g) && g.faces != null)), billboard: false, getPosition: (g) => [g.lon, g.lat], getIcon: () => CAM_CONE,
        getAngle: (g) => -(g.faces as number), getSize: 1300, sizeUnits: "meters", sizeMinPixels: 30, sizeMaxPixels: 130,
        getColor: (g) => [255, 238, 196, g.cams.some(cam=>cam.id===curCamId) ? 200 : 130], pickable: false, updateTriggers: { getColor: curCamId } }));
      if (flowAt && anim === "trails") out.push(flowLayer());
      if (flowAt && anim === "lines") out.push(baseLinesLayer(), pulseLayer());
      if (flowAt && anim === "arrows") out.push(arrowHaloLayer(), arrowLayer());
      // temperature (the Weather face's Temp switch; fetch_weather.py): over the land's relief and the sea, under the state lines,
      // the radar, the wind and every name, at an opacity that lets the relief show through
      const tempLayer = tempUrl && weather ? new BitmapLayer({ id: "wx-temp", image: tempUrl, bounds: weather.bounds, opacity: 0.68, pickable: false,
        textureParameters: { minFilter: "linear", magFilter: "linear" }, parameters: tilted ? { depthCompare: "always", depthWriteEnabled: false } : undefined }) : null;
      let tempDrawn = false;
      // Land after the flat ocean layers: lifted in the 3D view it is depth-tested, so hills hide the water behind them.
      if (landLod) {
        for (const k of MASK_LODS) if (landLods[k]) out.push(new GeoJsonLayer({id:`terrain-land-base-${k}`,data:landLods[k],visible:k===landLod,filled:true,stroked:false,getFillColor:[...hexRgb(land.bands[3]),255] /* placeholder under tiles still loading: the 80-150 m band, New England's typical ground, so arriving tiles blend in instead of filling dark holes */,updateTriggers:{getFillColor:landId}}));
        if (!tilted && landId === "graphite" && preview) out.push(new BitmapLayer({
          id: "terrain-relief-preview", image: preview, bounds: relief.bounds, _imageCoordinateSystem: "cartesian",
          extensions: [maskExtension], maskId: landMaskId, maskByInstance: false, pickable: false,
        }));
        // stylized land: elevation tint, directional relief and antialiased contours (StylizedTerrainLayer.ts)
        out.push(stylizedTerrain(landMaskId, zoom, land, snowOn && !terrainOnly, maxLift, tilted));
        if (tempLayer) { out.push(tempLayer); tempDrawn = true; }
        // state lines lie at sea level; over the lifted relief they would float off the hills, so they sit out the 3D view
        // a dark casing under a bright line, so the border reads over every relief tone and band edge; a touch wider as you zoom in
        if (!tilted) {
          const bw = 1 + 0.5 * clamp01((zoom - 6) / 4);
          // the width rides lineWidthScale (a uniform): as getLineWidth it rebuilt the width of every border vertex each zoom frame
          const border = (id: string, color: [number, number, number, number], w: number) => new GeoJsonLayer({ id, data: "/data/terrain/borders.geojson", extensions: [maskExtension], maskId: landMaskId, maskByInstance: false /* land only: the NH–ME line otherwise runs out to sea from Plaice Cove */,
            filled: false, stroked: true, getLineColor: color, getLineWidth: 1, lineWidthScale: w, lineWidthUnits: "pixels", lineJointRounded: true, lineCapRounded: true, updateTriggers: { getLineColor: landId } });
          out.push(border("terrain-borders-casing", land.dark ? [6, 14, 18, 150] : [255, 255, 255, 170], bw + 2.4), border("terrain-borders", land.dark ? [167, 193, 209, 170] : [70, 82, 78, 220], bw));
        }
      }
      if (tempLayer && !tempDrawn) out.push(tempLayer);   // no land drawn yet: still under the radar
      // the radar over land and sea, under every name and marker (a flat image: in the 3D view radar3d.ts carries the height), then
      // the wind's comets over both
      out.push(...radarLayers());
      const wl = windLayer(); if (wl) out.push(wl);
      // The names on the land at this zoom (labelDeclutter.ts): towns by rank, then lakes, each kept only where its box clears every
      // name kept before it, the beach pins and their tags (DOM, over the canvas) and, on the Snow face, the mountains' labels and
      // marks (snowChips.ts places those first: they win). Worked out top-down once per 1/16 zoom, where names only move apart; in
      // 3D the collision pass (contourCollision) still has the last word. Widths wait for Geist. Built once the snow labels are
      // (below), they go in here in the stack.
      // Draw the echo volume before the place names. Solid echo tops write
      // depth, so the labels need the same screen-space treatment as pins.
      const showVolume = radarOn && tilted && r3dSync;
      if (unified && showVolume) out.push(...radar3dLayers(radar3d, lift));
      const nameOverlay = unified && showVolume
        ? { parameters: { depthCompare: "always" as const, depthWriteEnabled: false } } : {};
      const namesAt = out.length;
      const nameLayers = (snow: { labels: Array<{ lon: number; lat: number; w: number; h: number; elevation: number }>; marks: MapMark[]; key: string } | null): Layer[] => {
        const layers: Layer[] = [];
        const withTemp = !!(tempUrl && wxPlanes && weather);
        const zq = Math.floor(zoom * 16) / 16, { spots: pinSpots, selectedId: pinSel, featuredId: pinLead } = propsRef.current;
        // the spots array is new every forecast hour (scores, callouts): the layout keys on where the pins stand and which carry a
        // callout, so a Play step or a poll never rebuilds the town layer (a new data array re-lays every glyph, ~5 ms on a phone)
        const pinKey = keep("pin-key", [pinSpots], () => pinSpots.map((p) => `${p.id}${p.callout ? "+" : ""}`).join("|"));
        // During continuous zoom use cheap world-space collision. On release,
        // account for pitch, rotation, control bounds and actual lake surfaces.
        const settledCamera = unified && !gesture;
        const named = towns && fontsReady ? keep("named", [towns, lakeNames, pinKey, pinSel, pinLead, zq, withTemp, landLod, snow?.key ?? "",
          settledCamera ? settledRevision.current : null, anchor], () => {
          const boxes: LabelBox[] = towns.map((d) => ({ key: townKey(d), lon: d.position[0], lat: d.position[1], w: textWidth(unified ? "600 13.5px Geist, sans-serif" : "600 12.5px Geist, sans-serif", d.name) + 8,
            h: withTemp ? 46 : 18, priority: 1000 - 100 * (d.rank ?? 8), minZoom: unified && (d.minZoom === 5 || d.name === "Portland" || d.name === "Burlington") ? 3.5 : d.minZoom }));   // with the temperature its line under the name
          if (landLod) for (const l of lakeNames) boxes.push({ key: lakeKey(l), lon: l.lon, lat: l.lat, elevation: l.elev + 3, w: textWidth("600 12px Geist, sans-serif", l.name) + 8, h: 17, priority: 200 - 10 * l.z, minZoom: l.z - 1 });
          const vp = settledCamera && map.current ? explorerViewport(map.current, anchorRef.current) : null;
          const k = 2 ** zq, half = zq >= 9.75 ? 22 : 10;
          const project = (x: number, y: number, height = 0): [number, number] => {
            if (!vp) return [mercX(x) * k, mercY(y) * k];
            const [u,v,z] = vp.project([x, y, height * waterZ]);
            return z >= -1 && z <= 1 ? [u,v] : [NaN,NaN];
          };
          const pins: WorldBox[] = vp ? [...(chromeCache.current?.chrome ?? [])] : [];
          for (const s of pinSpots) {
            const [x,y] = project(s.lon, s.lat); pins.push([x - half, y - half, x + half, y + half]);
            if (zq < 9.75 && !s.callout && s.id !== pinSel && s.id !== pinLead) continue;   // the tag to the right of the pin, where one may stand
            const tag = 18 + textWidth("700 12px Geist, sans-serif", s.name.split(" (")[0].toUpperCase(), .48) + (s.callout ? 150 : 0);   // a callout's hour text, at its widest
            pins.push([x + 25, y - 14, x + 29 + tag, y + 14]);
          }
          for (const l of snow?.labels ?? []) { const [x,y] = project(l.lon, l.lat, l.elevation); pins.push([x - l.w / 2 - 4, y - l.h / 2 - 2, x + l.w / 2 + 4, y + l.h / 2 + 2]); }
          for (const mk of snow?.marks ?? []) { const [x,y] = project(mk.lon, mk.lat, mk.elevation); pins.push([x - mk.r, y - mk.r, x + mk.r, y + mk.r]); }
          // the same names give the same set: the town and lake layers keep their data
          const next = declutter(boxes, zq, 4, pins, vp ? {width: vp.width, height: vp.height, project} : undefined);
          const prev = namedRef.current;
          if (prev && prev.size === next.size && [...next].every((n) => prev.has(n))) return prev;
          return (namedRef.current = next);
        }) : null;
        // with the temperature on: each named town's temperature under its name (the hour's grid, bilinear), in the ramp's own colour
        if (withTemp && wxPlanes && towns && named) {
          const shown = keep("temp-labels", [towns, wxPlanes, named], () => towns.filter((d) => named.has(townKey(d))).map((d) => ({ position: d.position, f: tempAt(wxPlanes, d.position[0], d.position[1]) }))
            .filter((d): d is { position: [number, number]; f: number } => d.f !== null));
          if (shown.length) layers.push(new TextLayer<{ position: [number, number]; f: number }>({ ...nameOverlay, id: "wx-temp-labels", data: shown, getPosition: (d) => d.position, getText: (d) => `${Math.round(d.f)}°`,
            getSize: 12.5, getPixelOffset: [0, 15], getColor: [255, 255, 255, 245], fontFamily: "Geist, Arial, sans-serif", fontWeight: 800, characterSet: "-0123456789°",
            fontSettings: { sdf: true, fontSize: 64, buffer: 8, radius: 16 }, outlineWidth: 3.2, outlineColor: [12, 20, 26, 235], pickable: false }));
        }
        // town names on top of everything on the water side: dark ink with a white halo, like a printed map
        const townsShown = towns && named ? keep("towns-shown", [towns, named], () => towns.filter((d) => named.has(townKey(d)))) : null;
        if (townsShown?.length) layers.push(new TextLayer<TownLabel, CollisionFilterExtensionProps<TownLabel>>({ ...nameOverlay, id: "terrain-towns", data: townsShown, extensions: [contourCollision],
          getPosition: (d) => d.position, getText: (d) => d.name, getSize: unified ? 13.5 : 12.5, getCollisionPriority: (d) => 1000 - 100 * (d.rank ?? 8),
          getColor: land.dark ? [236, 242, 240, 255] : [38, 52, 50, 255], fontFamily: "Geist, Arial, sans-serif", fontWeight: 600, characterSet: TOWN_CHARS,
          fontSettings: { sdf: true, fontSize: 64, buffer: 8, radius: 16 }, outlineWidth: 3.2, outlineColor: land.dark ? [18, 26, 30, 235] : [250, 251, 246, 235],
          updateTriggers: { getColor: landId }, pickable: false }));
        // lake names (OpenStreetMap): water-blue ink, a lake from the zoom its name first appears in the tiles, sharing the
        // towns' collision pass; placed on the water surface so they sit on the lifted relief in 3D
        // a lake's z is a whole tile zoom, so the names shown change only at whole zooms
        const lakesShown = landLod && named ? keep("lakes", [lakeNames, named], () => lakeNames.filter((l) => named.has(lakeKey(l)))) : null;
        if (lakesShown?.length) layers.push(new TextLayer<LakeLabel, CollisionFilterExtensionProps<LakeLabel>>({ ...nameOverlay, id: "lake-names", data: lakesShown, extensions: [contourCollision],
          getPosition: (l) => [l.lon, l.lat, l.elev + 3], getText: (l) => l.name, getSize: 12, getCollisionPriority: (l) => 200 - 10 * l.z,
          getColor: [...hexRgb(land.waterText), 255], fontFamily: "Geist, Arial, sans-serif", fontWeight: 600, characterSet: TOWN_CHARS,
          fontSettings: { sdf: true, fontSize: 64, buffer: 8, radius: 16 }, outlineWidth: 3, outlineColor: land.dark ? [10, 30, 40, 230] : [240, 248, 250, 230],
          modelMatrix: waterMatrix.current.m, updateTriggers: { getColor: landId }, pickable: false }));
        return layers;
      };
      // Webcam markers: one per beach on the waterline, merged with their neighbours below zoom 9 (camMarks) so the cameras never
      // outshout the surf spots. Amber disc = plays here (the owner's stream, player or still); amber ring = opens on the owner's
      // site; the count is the cameras under the marker. No other text on the map. Built here, drawn after the snow layers below.
      const marks = keep("cam-marks", [shownCams, curCamId, Math.min(15,Math.floor(zoom*8)/8)], () => camMarks(shownCams, zoom, curCamId));
      const camR = zoom < 8 ? 5.5 : zoom < 10 ? 6.5 : 8.5;
      // Snow mode: summit accumulations, without decorative particles.
      let snowLabels: Parameters<typeof nameLayers>[0] = null;
      if (snowOn && side === "forecast" && nearbyMountains && (unified || (snowPoints && snowTime !== null))) {
        const regional = unified && zoom < 6.15;
        const mountains = regional ? regionalSummits(nearbyMountains, focusMt?.id, zoom) : nearbyMountains;
        const labelsOnly = unified && (terrainOnly || snowView.show === "ground" || !snowPoints || snowTime === null);
        // "poi": the mountains with a camera pin on screen (the lead of a merged mark) are always named; every other chip's mountain
        // gets a summit dot; the labels are then laid out round every pin and dot
        const camIds = new Set((cameras ? mountainGroups : []).map((g) => mountainIdOf(g) ?? ""));
        const pinned = new Set(marks.filter((m) => isMountainGroup(m.lead) && (m.lead.cams[0] as {where?:string}).where==="summit").map((m) => mountainIdOf(m.lead) ?? ""));
        const built = buildSnowChips({ mountains, points: snowPoints, t: snowTime ?? NaN, zoom,
          dark: !!land.dark, show: snowView.show, style: chipStyle, pinned, labelsOnly, selected:focusMt?.id, unit:unified ? unit : undefined });
        const poiDots = chipStyle === "poi" ? built.filter((c) => !pinned.has(c.id)).map((c) => c.mountain) : [];
        const poiMarks: MapMark[] = chipStyle === "poi"
          ? [...marks.map((m) => ({lon: m.lon, lat: m.lat, r: camR + 1.5, elevation: (m.lead as Site).elevation})),
            ...poiDots.map((m) => ({lon: m.summit[0], lat: m.summit[1], r: 5.5, elevation: m.summit_m + 30}))] : [];
        const vp = unified && map.current && chipStyle === "poi" ? explorerViewport(map.current, anchorRef.current) : null;
        const chips = stableSnowChips(chipRef.current, vp
          ? placeSummitLabels(built, poiMarks, vp, waterZ, chromeCache.current?.chrome ?? [])
          : chipStyle === "poi" ? placePoiChips(built, poiMarks, zoom) : built);
        chipRef.current = chips;
        // keyed on which chips stand on which side of their marks, with room for their numbers: a Play step changes the numbers only
        snowLabels = { labels: chips.map((c) => { const [w, h] = snowLabelSize(c); return { lon: c.position[0], lat: c.position[1], elevation: c.position[2], w: w + 12, h }; }), marks: poiMarks,
          key: chips.map((c) => `${c.id}:${c.kind}:${c.position[0] > c.mountain.summit[0] ? "e" : "w"}`).join("|") + `#${poiMarks.length}` };
        const boxed = chips.filter((c) => c.kind !== "name"), named = chips.filter((c) => c.kind === "name");
        if (boxed.length) out.push(snowChipLayer({ chips: boxed, activeId:focusMt?.id, characterSet: chipChars, dark: !!land.dark, modelMatrix: waterMatrix.current.m, onPick: pickMountain }));
        if (named.length) out.push(snowNameLayer({ chips: named, characterSet: chipChars, dark: !!land.dark, modelMatrix: waterMatrix.current.m, onPick: pickMountain }));
        // "hide" / "merge": a dry curated mountain keeps a quiet summit dot (tap = its peek); in "merge" its camera mark stands in where it
        // has one. "poi": every chip's mountain without cameras gets the dot (its camera pin otherwise), the label beside it.
        if ((chipStyle === "hide" || chipStyle === "merge" || chipStyle === "poi") && (labelsOnly || snowView.show === "new")) {
          const chipIds = new Set(chips.map((c) => c.id));
          const dots = chipStyle === "poi" ? poiDots
            : mountains.filter((m) => m.curated && !chipIds.has(m.id) && !(chipStyle === "merge" && camIds.has(m.id)));
          if (dots.length) out.push(new ScatterplotLayer<Mountain>({ id: "snow-dots", data: dots, billboard: true, getPosition: (m) => [m.summit[0], m.summit[1], m.summit_m + 30], modelMatrix: waterMatrix.current.m,
            radiusUnits: "pixels", getRadius: regional ? 5 : 4, stroked: true, filled: true, lineWidthUnits: "pixels", getLineWidth: 1.5,
            getFillColor: land.dark ? [226, 238, 244, 235] : [20, 30, 38, 235], getLineColor: land.dark ? [10, 20, 28, 220] : [255, 255, 255, 235],
            pickable: true, onClick: (info: PickingInfo<Mountain>) => { if (info.object) pickMountain(info.object); return !!info.object; }, parameters: { depthCompare: "always" } }));
        }
        if (focusMt) {
          const cameraHere = pinned.has(focusMt.id);
          out.push(new ScatterplotLayer<Mountain>({ id:"snow-active-summit", data:[focusMt], billboard:true,
            getPosition:m => [m.summit[0], m.summit[1], m.summit_m + 30], modelMatrix:waterMatrix.current.m,
            radiusUnits:"pixels", getRadius:cameraHere ? camR + 3 : 8, stroked:true, filled:true, lineWidthUnits:"pixels",
            getLineWidth:1.8, getFillColor:[255,151,92,32], getLineColor:[255,151,92], pickable:false,
            parameters:{depthCompare:"always", depthWriteEnabled:false} }));
        }
      }
      out.splice(namesAt, 0, ...nameLayers(snowLabels));
      if (peaks.length && zoom < 9) out.push(new TextLayer<HsPeak>({ id: "swell-peaks", data: peaks, getPosition: (d) => d.position, getText: (d) => `${Math.round(d.ft)} ft`,
        getSize: 13, getColor: [255, 255, 255, 250], fontFamily: "Geist, Arial, sans-serif", fontWeight: 700, characterSet: "0123456789 ft",
        background: true, getBackgroundColor: [8, 22, 34, 200], backgroundPadding: [5, 2], getTextAnchor: "middle", getAlignmentBaseline: "center", pickable: false }));
      // The wave system, trains mode: one refracted crest layer per NOAA partition, each with its own celerity and tint
      if (phaseMode === "trains" && field?.trains) for (const tr of field.trains) out.push(new RollingWavefrontsLayer({ id: `swell-train-${tr.name}`, ...terrainClip,
        image: tr.image, geometry: wideWavefield?.geometry ?? null, periodImage: field.dominance ?? null, bounds: tr.bounds, _imageCoordinateSystem: "lnglat", tScale: tr.tScale, hMax: tr.hMax, omega: tr.omega, time: t, speed: DISPLAY_SPEED,
        coastalImage: tr.coastal?.image ?? null, coastalGeometry: tr.coastal?.geometry ?? null, coastalBounds: tr.coastal?.bounds ?? [0,0,0,0], coastalScale: tr.coastal?.tScale ?? 1, coastalHeight: tr.coastal?.hMax ?? 10, coastalOffset: tr.coastal?.offset ?? 0,
        hideBounds: [0,0,0,0], hideStrength: 1 - clamp01((zoom - 7) / 3), tint: trainTint(tr.tp), ...lod, coastalDepth16: true, crestWidth: .018, opacity: .85*crestBlend, textureParameters: { minFilter: "nearest", magFilter: "nearest" } }));
      // The wave system, local mode: per-cell plane waves from the raw NOAA field, phasor-blended; the SWAN nest (when exact) the same way
      if (phaseMode === "local" && field?.local) out.push(new RollingWavefrontsLayer({ id: "wide-swell-local", ...terrainClip, mode: "local",
        image: field.local.image, periodImage: field.local.period, bounds: field.local.bounds, geometry: wideWavefield?.geometry ?? null, _imageCoordinateSystem: "lnglat",
        coastalImage: field.coastalLocal?.image ?? null, coastalPeriodImage: field.coastalLocal?.period ?? null, coastalGeometry: field.coastalLocal && coastal ? coastal.geometry : null, coastalBounds: field.coastalLocal?.bounds ?? [0,0,0,0], coastalScale: 1, coastalHeight: field.coastalLocal?.hMax ?? 20, coastalOffset: 0,
        hideBounds: [0,0,0,0], hideStrength: 0, time: t, omega: 1, speed: DISPLAY_SPEED, tScale: 1, hMax: field.local.hMax,
        ...lod, coastalDepth16: true, crestWidth: .018, opacity: .85*crestBlend, textureParameters: { minFilter: "nearest", magFilter: "nearest" } }));
      // Direction streaks (NOAA per-cell direction for this hour): two density tiers, thinned by zoom
      // Direction streaks belong to the overview: by beach zoom the crests carry direction and a 63 km tier-0 trail would
      // cross the whole view as one straight line, so both tiers fade out between zoom 8.5 and 10.
      const streakFade = 1 - clamp01((zoom - 8.5) / 1.5);
      for (const tier of [0, 1] as const) if (streakFade > 0 && streakComets.length && (tier === 0 || keepRank > 0.5)) out.push(new TripsLayer<Comet<SwellLine>>({ id: `swell-streaks-${tier}`, ...terrainClip,
        data: keep(`streaks-${tier}`, [streakComets], () => streakComets.filter((d) => d.tier === tier)), getPath: (d) => d.path, getTimestamps: (d) => d.times.map((tt) => tt + d.shift),
        getColor: (d) => { const c = streakColor(d.hs); return [c[0], c[1], c[2], Math.round(150 + 80 * clamp01(d.hs / 3))]; },
        getWidth: (d) => Math.min(2.2, 1.1 + 0.35 * Math.sqrt(Math.max(0, d.hs))), widthUnits: "pixels", capRounded: true, jointRounded: true,
        trailLength: STREAK_TRAIL, currentTime: (t * streakRate[tier]) % STREAK_LOOP, fadeTrail: true, opacity: 0.85 * streakFade * (tier === 1 ? clamp01((zoom - 7) / 1.5) : 1) }));
      // Eikonal mode: one crest function over the backend travel-time texture with the coastal continuation blended in before evaluation
      if (phaseMode === "eikonal" && look !== "chart" && wideWavefield && crestBlend > 0) out.push(new RollingWavefrontsLayer({ id: "wide-swell", ...terrainClip,
        coastalImage: coastal?.image ?? null, coastalGeometry: coastal?.geometry ?? null, coastalBounds: coastal?.bounds ?? [0,0,0,0], coastalScale: coastal?.tScale ?? 1, coastalHeight: coastal?.hMax ?? 10, coastalOffset: coastal?.offset ?? 0,
        hideBounds: [incoming[0], incoming[1], 0, 0], hideStrength: 1, image: wideWavefield.image, geometry: wideWavefield.geometry, bounds: wideWavefield.bounds, _imageCoordinateSystem: "lnglat", time: t, omega: wideWavefield.omega, speed: DISPLAY_SPEED, tScale: wideWavefield.tScale, hMax: wideWavefield.hMax,
        ...lod, coastalDepth16: true, crestWidth: 0.018 + 0.04 * clamp01((zoom - 10) / 3) /* bolder crests at beach zoom so the surf zone reads */, opacity: 0.8 * crestBlend, textureParameters: { minFilter: "nearest", magFilter: "nearest" } }));
      // The regional field is an explicit coverage fallback, never replaced by particles.
      if (!unified && geometry && WF && !wideWavefield && phaseMode === "eikonal") out.push(new RollingWavefrontsLayer({ id: "wavefronts", beforeId, ...oceanClip, image: WF.image, geometry: WF.geometry, bounds: WF.bounds, _imageCoordinateSystem: "lnglat", time: t, omega: WF.omega, speed: DISPLAY_SPEED, tScale: WF.tScale, hMax: WF.hMax, ...lod, crestWidth: 0.018, opacity: 0.85*crestBlend, textureParameters: { minFilter: "nearest", magFilter: "nearest" } }));
      const depthFeet = unified && unit === "ft";
      const depthLabel = { extensions: [contourCollision], getText: (f: DepthContour) => depthFeet ? `${Math.round(f.properties.depth_m / .3048)} ft` : `${f.properties.depth_m} m`, getPosition: (f: DepthContour) => f.properties.label!,
        getSize: bathy ? 12 : 11, getColor: (bathy ? [196, 230, 240, 250] : [174, 209, 219, 240]) as Color, fontFamily: "Geist, system-ui, sans-serif", fontWeight: 600, characterSet: "0123456789 mft",
        background: true, getBackgroundColor: [10, 34, 47, 225] as Color, backgroundPadding: [4, 2] as [number, number], getTextAnchor: "middle" as const, getAlignmentBaseline: "center" as const, updateTriggers: { getSize: bathy, getColor: bathy, getText: depthFeet } };
      if (geometry?.contourLabels.length) out.push(new TextLayer<DepthContour>({ id: "depth-labels", data: geometry.contourLabels, visible: zoom >= (bathy ? 9.5 : 12), ...depthLabel }));
      // Wind ribbon: one continuous stroke along the shoreline, one wind-alignment colour per ~800 m chunk, fades in from zoom 9
      // (built as soon as the shore is in, hidden until then: its first frame used to land on the zoom-in, with the tiles)
      if (shore && (!unified || ribbonBlend > 0)) out.push(new PathLayer<RibbonChunk>({ id: "ribbon", visible: ribbonBlend > 0, data: shore.chunks, getPath: (f) => f.path,
        getColor: (f): Color => {
          const w = Wf?.at(f.mid[1], f.mid[0]); if (!w) return [180,180,180,160];
          const c = ribbonColor(Math.atan2(w.u,w.v)*180/Math.PI, w.speed*1.944, f.normal);
          return [c[0],c[1],c[2],245];
        },
        updateTriggers: { getColor: [Wf] }, widthUnits: "pixels", getWidth: 2.4, capRounded: true, jointRounded: true, antialiasing: true, opacity: ribbonBlend }));
      // The radar's height in 3D (radar3d.ts), at the relief's own exaggeration, while the flat radar shows the 3D scan's time
      if (!unified && showVolume) out.push(...radar3dLayers(radar3d, lift));
      // Buoy network: active NOAA stations emit stylized green pings (an expanding, fading ring every PING_S seconds, staggered per station)
      out.push(new ScatterplotLayer<MapBuoy>({ id: "buoy-pings", data: keep("buoys-ok", [Bu], () => Bu.filter((b) => b.ok)), billboard: true, getPosition: (b) => [b.lon, b.lat], radiusUnits: "pixels", stroked: true, filled: false, lineWidthUnits: "pixels", getLineWidth: 2,
        ...pingProps(t), updateTriggers: { getRadius: t, getLineColor: t }, parameters: { depthCompare: "always" } }));
      // on a phone (the D layout) a buoy is a small hollow ring, so it never reads as one of the answer's lit breaks
      out.push(new ScatterplotLayer({ id: "buoys", beforeId: "deck-top", data: Bu, billboard: true /* round, not squashed, in 3D */, getPosition: (b: MapBuoy) => [b.lon, b.lat], radiusUnits: "pixels", getRadius: (b: MapBuoy) => (phoneD ? (b.ok ? 4 : 3.5) : b.ok ? 5.5 : 4.5), stroked: true, filled: !phoneD, lineWidthUnits: "pixels", getLineWidth: 1.5,
        getFillColor: (b: MapBuoy) => (b.ok ? [92, 255, 150, 255] : [156, 158, 161, 200]), getLineColor: (b: MapBuoy) => (phoneD ? (b.ok ? [92, 255, 150, 230] : [156, 158, 161, 200]) : b.ok ? [10, 60, 34, 255] : [14, 32, 41, 255]), pickable: true, updateTriggers: { getFillColor: [Bu], getLineColor: [Bu, phoneD], getRadius: [Bu, phoneD] },
        onHover: (info) => { const b = (info.object as MapBuoy | undefined) ?? null; if ((b?.id ?? null) === buoyHover) return; buoyHover = b?.id ?? null;
          if (!b) { hov(null); return; } hov({ kind: "buoy", buoy: b, x: info.x, y: info.y }); } }));
      // the HTML pins own their hover (pointerenter, a mouse only); this reads the wind against the beach from the ribbon for the tooltip
      spotHoverRef.current = (s: MapSpot, x: number, y: number) => { let best: RibbonFeature | null = null, bd = Infinity;
          for (const f of R) { const dx = (f.properties.m[0] - s.lon) * Math.cos((s.lat * Math.PI) / 180), dy = f.properties.m[1] - s.lat; const d = dx * dx + dy * dy; if (d < bd) { bd = d; best = f; } }
          const w = best ? Wf?.at(best.properties.m[1], best.properties.m[0]) : null; const toward = w ? (Math.atan2(w.u, w.v) * 180) / Math.PI : null;
          const ang = best && toward !== null ? Math.abs((((toward - best.properties.n) + 540) % 360) - 180) : null;
          const rt = best && toward !== null ? windTier(windAlignment(toward, best.properties.n), (w?.speed ?? 0) * 1.944) : null;
          hov({ kind: "spot", spot: s, x, y, ribbonAngle: ang, ribbonTier: rt }); };
      if (marks.length) {
        const open = (c: CamMark) => c.lead.cams.some(cam=>cam.id===curCamId);
        const setCursor = (on: boolean) => { const c = map.current?.getCanvasContainer(); if (c) c.style.cursor = on ? "pointer" : ""; };
        out.push(new ScatterplotLayer<CamMark>({ id: "cams", data: marks, billboard: true, getPosition: (c) => [c.lon, c.lat, (c.lead as Site).elevation], modelMatrix:waterMatrix.current.m, parameters:{depthCompare:"always",depthWriteEnabled:false}, radiusUnits: "pixels",
          getRadius: (c) => (open(c) ? camR + 2 : camR), stroked: true, filled: true, lineWidthUnits: "pixels", getLineWidth: (c) => (open(c) ? 2.2 : 1.5),
          getFillColor: (c) => (groupPlays(c.lead) ? [255, 196, 64, 255] : [18, 26, 30, 240]), getLineColor: (c) => (open(c) ? [255, 255, 255, 255] : groupPlays(c.lead) ? [36, 22, 2, 255] : [255, 196, 64, 255]),
          pickable: false, updateTriggers: { getRadius: [curCamId, camR], getLineWidth: curCamId, getLineColor: curCamId } }));
        out.push(new IconLayer<CamMark>({ id: "cam-glyphs", data: marks, billboard: true, getPosition: (c) => [c.lon, c.lat, (c.lead as Site).elevation], modelMatrix:waterMatrix.current.m, parameters:{depthCompare:"always",depthWriteEnabled:false}, getIcon: () => CAM_ICON,
          getSize: (c) => (open(c) ? camR + 2 : camR) * 1.5, sizeUnits: "pixels", getColor: (c) => (groupPlays(c.lead) ? [36, 22, 2, 255] : [255, 196, 64, 255]), pickable: false,
          updateTriggers: { getSize: [curCamId, camR] } }));
        // TRAP (deck 9.4, verified 2026-10-13): a TextLayer with EMPTY data blanks every other TextLayer on the map (towns, lakes,
        // snow labels all vanish, no error logged) — never push a text layer without rows
        const counted = marks.filter((c) => c.cams > 1 && !(snowOn && chipStyle === "poi" && isMountainGroup(c.lead)));
        if (counted.length) out.push(new TextLayer<CamMark>({ id: "cam-counts", data: counted, billboard: true, getPosition: (c) => [c.lon, c.lat, (c.lead as Site).elevation], modelMatrix:waterMatrix.current.m, parameters:{depthCompare:"always",depthWriteEnabled:false},
          getText: (c) => String(c.cams), getSize: 9, getPixelOffset: [camR + 2, -(camR + 1)], getColor: [28, 18, 4, 255], fontFamily: "Geist, Arial, sans-serif", fontWeight: 800,
          characterSet: "0123456789", background: true, getBackgroundColor: [255, 255, 255, 245], backgroundPadding: [3, 1], getBorderColor: [36, 22, 2, 255], getBorderWidth: 1,
          pickable: false, updateTriggers: { getPixelOffset: camR } }));
        // the target: the whole 44 px circle on touch, the disc and a few pixels round it for a mouse
        out.push(new ScatterplotLayer<CamMark>({ id: "cam-hit", data: marks, billboard: true, getPosition: (c) => [c.lon, c.lat, (c.lead as Site).elevation], modelMatrix:waterMatrix.current.m, parameters:{depthCompare:"always",depthWriteEnabled:false}, radiusUnits: "pixels", getRadius: coarse ? 22 : camR + 5,
          getFillColor: [0, 0, 0, 0], pickable: true, updateTriggers: { getRadius: camR },
          onClick: (info) => { if (info.object) {const site=(info.object as CamMark).lead;openGroupRef.current(site.id,site.cams[0].id);} return !!info.object; },
          onHover: (info) => { if (!canHover) return; const c = (info.object as CamMark | undefined) ?? null; if (c === camHover) return; camHover = c;
            setCursor(!!c); setCamTip(c ? { x: info.x, y: info.y - (camR + 2), mark: c } : null); } }));
      }
      if (!landLod || !oceanLod) out = out.filter((l) => !String((l.props as { maskId?: string }).maskId ?? "").endsWith("-none"));
      if (!swellOn) out = out.filter((l) => !swellLayer(l.id));   // the Swell switch (snowMode.ts): snow hides nothing
      if (unified) out = out.filter(layer => layer.id !== "buoy-pings" && (zoom >= 5 || layer.id !== "buoys"));
      cachedLayers = out; cachedZoom = zoom; cachedCamId = curCamId;
      }
      if (landLod && oceanLod && (tilted || landId !== "graphite" || preview !== undefined)) submittedLand.current = true;
      const info = inspectRef.current;
      if (info.runs?.length || info.line || info.probe) {
        const scale = info.seabed ? depthLift(zoom,map.current?.getPitch() ?? 0) : 0;
        const matrix = info.seabed ? keep("seabed-scale",[scale],()=>zScale(scale)) : waterMatrix.current.m;
        const lines = keep("section", [info, matrix, zoom], () => sectionLayers(info, matrix, zoom));
        // The trail network and profile cut go beneath summit labels and
        // camera pins. Keep the moving inspection cursor on top.
        const first = out.findIndex(l => ["snow-chips","snow-names","snow-dots","snow-active-summit","cams"].includes(l.id));
        if (first < 0) out = out.concat(lines);
        else {
          const pin = lines.at(-1)?.id === "section-pin";
          out = [...out.slice(0, first), ...(pin ? lines.slice(0, -1) : lines), ...out.slice(first)];
          if (pin) out.push(lines[lines.length - 1]);
        }
      }
      ov.setProps({ layers: fontsReady ? out : out.filter((l) => !(l instanceof TextLayer)) });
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
    const resume = () => { interacting.clear(); cancelAnimationFrame(raf.current); raf.current=0; paused = performance.now(); last = 0; if (!document.hidden) tick(); };
    const cameraChanged = () => {
      if (!motion() && !raf.current) raf.current=requestAnimationFrame(tick);
    };
    redrawRef.current = cameraChanged;   // a new radar frame redraws even while the swell animation is paused
    document.addEventListener("visibilitychange", resume); reduced.addEventListener("change", resume); map.current?.on("move", cameraChanged);
    map.current?.on("movestart", gestureOn); map.current?.on("moveend", gestureOff);
    map.current?.on("resize", gestureOff);
    resume();
    return () => { cancelAnimationFrame(raf.current); document.removeEventListener("pointerdown",controlDown,true);document.removeEventListener("pointerup",controlUp,true);document.removeEventListener("pointercancel",controlUp,true);document.removeEventListener("visibilitychange", resume); reduced.removeEventListener("change", resume); map.current?.off("move", cameraChanged); map.current?.off("movestart", gestureOn); map.current?.off("moveend", gestureOff); map.current?.off("resize", gestureOff); };
    }, [unified, face, unit, cameras, camSel, focusMt, anchor, terrainOnly, ready, fontsReady, preview, geometry, shore, lodsWarm, landLods, oceanLods, lakeNames, field, coastal, wideWavefield, wavefield, wind, buoys, animationPaused, windOn, radar3d, r3dDemo, r3dSync, tempUrl, weather, wxPlanes, towns, radarOn, bathy, swellOn, beachSites, mountainSites, mountainGroups, phaseMode, streakComets, incoming, tilted, look, heightField, peaks, stops, flowAt, anim, land, landId, snowOn, side, snowTime, snowPoints, mountains, snowView.show, chipChars, chipStyle, pickMountain, phoneD]);

  const frame = () => { onOverview(); fitRegionRef.current?.(); };
  const coast = () => fitCoastRef.current?.(true);
  // the phone layout's Layers sheet (components/d/DLayers.tsx) and the sheet's slot for the time bar (components/d/slot.ts)
  const closeLayers = useCallback(() => setLayersOpen(false), []);
  const sheetSlot = useSheetSlot();
  // the zoom buttons zoom about the middle of the open map, not the middle of the screen under the top widget
  const zoomBy = (d: 1 | -1) => {
    const m = map.current; if (!m) return;
    const cv = m.getCanvas(), b = openBand(cv.clientWidth, cv.clientHeight);
    m.easeTo({ zoom: m.getZoom() + d, around: m.unproject([(b.left + b.right) / 2, (b.top + b.bottom) / 2]), duration: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 190 });
  };
  // the rail's width as --nesurf-rail-w: a place panel stands left of it (mountain-panel.css) and the time bar clear of both
  // (map.css), and a short window wraps the rail into two columns. Only a changed width is news: the variable restyles the page
  const railOff = useRef<(() => void) | null>(null);
  const railRef = useCallback((el: HTMLDivElement | null) => {
    railOff.current?.(); railOff.current = null;
    if (!el) return;
    let last = NaN;
    const set = () => { const v = el.offsetWidth; if (!v || v === last) return; last = v; document.documentElement.style.setProperty("--nesurf-rail-w", `${v}px`); };
    const ro = new ResizeObserver(set); ro.observe(el); set();
    railOff.current = () => ro.disconnect();
  }, []);
  const canvas = <div className="nesurf-map absolute inset-0" data-d={phoneD ? "" : undefined} data-face={face} data-snow-state={terrainOnly ? "terrain" : snowOn ? snowFailed ? "error" : snowPending ? "loading" : "ready" : undefined} data-sheet={place?.stage === "panel" || mtnSel?.stage === "panel" ? "" : undefined} data-drawer={drawerOpen ? "" : undefined} data-snow={snowOn ? "" : undefined} data-radar={radarOn ? "" : undefined} data-swell={swellOn ? undefined : "off"} data-mtn={mtnSel?.stage} data-peek={unified ? undefined : place?.stage === "peek" || mtnSel?.stage === "peek" ? "" : undefined} style={{ zIndex: 0, isolation: "isolate" }}><div ref={el} className="h-full w-full" />
{!delayed && !terrainOnly && snowOn && side === "forecast" && (snowFailed || (snowPending && !fcPlaying)) &&
  <div className="chart-retry snow-progress" role="status">
    {snowFailed ? <>Snow layer unavailable<button onClick={() => setSnowRetry(n => n + 1)}>Retry</button></> : "Loading snow layer…"}
  </div>}
{delayed && <div role="status" className="chart-retry">
  Map still loading
  <button onClick={() => { setDelayed(false); setAttempt(n => n + 1); }}>Retry</button>
</div>}
{!unified && phoneD && <DMapButtons open={layersOpen} onLayers={() => setLayersOpen((v) => !v)} onLocate={onNearMe} />}
{!unified && phoneD && layersOpen && <DLayers storm={storm} onClose={closeLayers}
      s={{ swell: swellOn, radar: radarOn, wind: windOn, temp: tempOn, snow: snowOn, depth: bathy, tilted, paused: animationPaused, view, palette, snowView }}
      a={{ swell: toggleSwell, radar: toggleRadar, wind: () => setWindOn((v) => !v), temp: () => setTempOn((v) => !v), snow: toggleSnow, depth: toggleBathy,
        tilt: () => { setTilted((v) => !v); closeLayers(); }, pause: () => setAnimationPaused((p) => !p), frame: () => { frame(); closeLayers(); }, coast: () => { coast(); closeLayers(); },
        palette: onPalette, snowView: (patch) => setSnowView((v) => ({ ...v, ...patch })) }} />}
{!unified && !phoneD && <div ref={railRef} className="nesurf-rail nesurf-glass" role="toolbar" aria-orientation="vertical" aria-label="Map controls" data-shift={drawerOpen ? "" : undefined} data-cam={camId ? "" : undefined}>
        <button disabled={view === "offshore"} aria-label="Show all of New England" data-tip="New England" onClick={frame}>
          <Glyph name="frame" size={19} />
        </button>
        <button disabled={view === "coast"} aria-label="Frame the coast" data-tip="The coast" onClick={coast}>
          <Glyph name="coast" size={19} />
        </button>
        {onNearMe && <button aria-label="Near me" data-tip="Near me" onClick={onNearMe}>
          <Glyph name="near" size={19} />
        </button>}
        <button aria-label="Zoom in" data-tip="Zoom in" data-zoom="" onClick={() => zoomBy(1)}>
          <Glyph name="plus" size={19} />
        </button>
        <button aria-label="Zoom out" data-tip="Zoom out" data-zoom="" disabled={view === "offshore"} onClick={() => zoomBy(-1)}>
          <Glyph name="minus" size={19} />
        </button>
        <span className="nesurf-rail-sep" aria-hidden="true" />
        <button aria-pressed={tilted} aria-label={tilted ? "Return to top-down view" : "Tilt to 3D view"} data-tip={tilted ? "Top-down" : "3D view"} onClick={() => setTilted((v) => !v)}>
          <Glyph name="cube" size={19} />
        </button>
        {(() => {
          // Swell and Snow also select the corresponding report.
          const rows: { on: boolean; glyph: Parameters<typeof Glyph>[0]["name"]; name: string; note: string; toggle: () => void }[] = [
            { on: swellOn, glyph: "swell", name: "Swell", note: "Wave height and direction", toggle: toggleSwell },
            { on: windOn, glyph: "wind", name: "Wind", note: "NOAA HRRR and GFS", toggle: () => setWindOn((v) => !v) },
            { on: radarOn, glyph: "radar", name: "Radar", note: "Rain and snow, every 2 min", toggle: toggleRadar },
            { on: tempOn, glyph: "temp", name: "Temperature", note: "Air at 2 m", toggle: () => setTempOn((v) => !v) },
            { on: snowOn, glyph: "snow", name: "Snow", note: "New snow on the mountains", toggle: toggleSnow },
            { on: bathy, glyph: "depth", name: "Ocean depth", note: "Seafloor contours", toggle: toggleBathy },
          ];
          const count = rows.filter((r) => r.on).length;
          return <>
            <button aria-expanded={layersOpen} aria-haspopup="dialog" aria-label={`Map layers (${count} on)`} data-tip={layersOpen ? undefined : "Layers"} data-open={layersOpen ? "" : undefined} onClick={() => setLayersOpen((o) => !o)}>
              <Glyph name="layers" size={19} />{count > 0 && <span className="nesurf-rail-count" aria-hidden="true">{count}</span>}
            </button>
            {layersOpen && <div className="nesurf-layers-pop nesurf-glass" role="dialog" aria-label="Map layers" onKeyDown={(e) => { if (e.key === "Escape") setLayersOpen(false); }}>
              <p className="nesurf-layers-head">Map layers</p>
              <button type="button" className="nesurf-layers-row" onClick={storm}><Glyph name="wind" size={18} /><span><b>Storm Mode</b><small>72-hour regional forecast</small></span>→</button>
              {rows.map((r) => <button key={r.name} type="button" role="switch" aria-checked={r.on} className="nesurf-layers-row" onClick={r.toggle}>
                <Glyph name={r.glyph} size={18} /><span><b>{r.name}</b><small>{r.note}</small></span><i aria-hidden="true" />
              </button>)}
            </div>}
          </>;
        })()}
        <button aria-pressed={animationPaused} aria-label={animationPaused ? "Play swell animation" : "Pause swell animation"} data-tip={animationPaused ? "Play" : "Pause"} onClick={() => setAnimationPaused((p) => !p)}>
          {animationPaused
            ? <Glyph name="play" size={19} />
            : <Glyph name="pause" size={19} />}
        </button>
      </div>}
    {!unified && r3dNote && <div className="nesurf-r3d nesurf-glass" role="status"><p className="nesurf-r3d-note">{r3dNote}</p></div>}
    {!unified && (() => {
      const bar = (radarShown || fcRange) ? <WeatherBar radar={radarLive} radarIndex={radarIndex} side={side} now={nowT} playing={wxPlaying} dark={!!land.dark} narrow={narrow}
      snow={snowOn ? { index: snowIndex, error: snowField.error, view: snowView, dry: snowDry } : null}
      forecast={fcRange} forecastT={fcT} stepMs={forecastStepMs(snowOn && !!snowIndex)} swellKey={swellOn && !(snowOn && snowIndex) ? { palette, unit } : null}
      tempKey={tempUrl && weather ? weather.ramp : null}
      notice={mapNote}
      onScrub={scrubWx} onPlay={playWx} onView={(patch) => setSnowView((v) => ({ ...v, ...patch }))} onMountains={() => setMtnsOpen((o) => !o)} /> : null;
      // without the bar (no forecast to scrub yet) the note stands alone where the bar would be (both took that place: the box covered the bar)
      const note = !(radarShown || fcRange) && mapNote
        ? <div className="nesurf-radar nesurf-glass" role="status"><div className="nesurf-radar-time"><b>{radarNote ? "Radar" : "Weather"}</b><span>{mapNote}</span></div></div> : null;
      if (!phoneD) return <>{bar}{note}</>;
      // the phone layout: the Weather face's radar switch, then the bar, at the foot of the sheet; elsewhere the bar comes only with the radar
      const showBar = !!fcRange || radarOn;
      return sheetSlot ? createPortal(<>
        {face === "weather" && <button type="button" className="d-radar-btn" aria-pressed={radarOn} onClick={toggleRadar}><Glyph name="radar" size={18} />{radarOn ? "Hide the radar" : "Show the radar"}</button>}
        {showBar && bar}{showBar && note}
      </>, sheetSlot) : null;
    })()}
    {snowOn && mtnsOpen && mountains && <MountainsSheet mountains={mountains} points={snowPoints} t={snowTime ?? 0} dark={!!land.dark} beaches={spots} onBeach={(id) => { setMtnsOpen(false); onSelect(id); }} onPick={(mt) => { setMtnsOpen(false); flyToMountain(mt); setMtnSel({ id: mt.id, stage: "peek", cam: null }); }} cams={mountainGroups} onCam={(g) => { setMtnsOpen(false); const mid = mountainIdOf(g); if (mid) setMtnSel({ id: mid, stage: "panel", cam: g.cams[0].id }); else openGroupRef.current(g.id); }} onClose={() => setMtnsOpen(false)} />}
    {!unified && peekHost && mtnSel?.stage === "peek" && mtnSelM && createPortal(<MountainPeek key={mtnSelM.id} mountain={mtnSelM} group={mtnSelGroup} snow={mtnSnow} flip={!narrow && peekFlip} sheet={narrow} lift={narrow && !phoneD ? (snowOn && snowIndex ? "snow" : "bar") : false}
      onOpen={(c) => setMtnSel({ id: mtnSelM.id, stage: "panel", cam: c?.id ?? null })} onClose={closeMtn} />, narrow ? document.body : peekHost)}
    {mtnSel?.stage === "panel" && mtnSelM && createPortal(<MountainPanel at={clockTime ? Date.parse(clockTime) : undefined} mountain={mtnSelM} group={mtnSelGroup} groups={mountainGroups} cam={mtnSelCam} snow={mtnSnow}
      onPickCam={(c) => setMtnSel({ id: mtnSelM.id, stage: "panel", cam: c.id })} onNearby={(g) => { const mid = mountainIdOf(g); if (mid) setMtnSel({ id: mid, stage: "panel", cam: g.cams[0].id }); }}
      onFly={() => flyToMountain(mtnSelM)} onClose={closeMtn} />, document.body)}
    {!unified && !phoneD && peekHost && place?.stage === "peek" && createPortal(<BeachPeek key={place.id} place={place} group={placeGroup} flip={!narrow && peekFlip} sheet={narrow}
      lift={narrow ? (snowOn && snowIndex ? "snow" : "bar") : false} onOpen={(c) => { setBeachCam(c?.id ?? null); onPlace?.open(); }} onClose={() => onPlace?.close()} />, narrow ? document.body : peekHost)}
    {place?.stage === "panel" && createPortal(<BeachPanel key={place.id} place={place} group={placeGroup} cam={placeCam}
      onPickCam={(c) => setBeachCam(c.id)} onPickDay={(k) => onPlace?.pickDay(k)} onHours={() => onPlace?.hours()} onCharts={() => onPlace?.charts()}
      onFly={() => { const m = map.current; if (!m) return; modeRef.current = "custom"; setView("custom"); m.easeTo({ center: [place.lon, place.lat], zoom: Math.max(m.getZoom(), 11.5), duration: 600 }); }}
      onClose={() => onPlace?.close()} />, document.body)}
    {camTip && <div className="nesurf-cam-tip" style={{ left: camTip.x, top: camTip.y }}>{camTip.mark.lead.title}<span>
      {camTip.mark.groups.length > 1 && `and ${camTip.mark.groups.length - 1} more ${isMountainGroup(camTip.mark.lead) ? (camTip.mark.groups.length > 2 ? "mountains" : "mountain") : camTip.mark.groups.length > 2 ? "beaches" : "beach"} · `}
      {camTip.mark.cams > 1 ? `${camTip.mark.cams} cameras` : camTip.mark.lead.cams[0].provider} · {groupPlays(camTip.mark.lead) ? "plays here" : "opens the owner's site"}</span></div>}
    {/* the viewer sits above every panel (the map is its own stacking context, below the header and the forecast dock) */}
    {unified && selGroup && selCam && <ExplorerCameras group={selGroup} camera={selCam} unit={unit} place={readingPlace}
      groups={isMountainGroup(selGroup) ? cameraIndex.hills : cameraIndex.coast} onPick={pickCam} close={closeCam}/>}
    {!unified && selGroup && selCam && createPortal(<CamViewer key={selCam.id} group={selGroup} cam={selCam} groups={isMountainGroup(selGroup) ? mountainGroups : camGroups}
      nearTitle={isMountainGroup(selGroup) ? "Nearby mountains" : "Nearby beaches"} onPick={pickCam} onClose={closeCam} />, document.body)}
    <output ref={perfEl} hidden style={{position:"absolute",top:374,left:12,zIndex:6,background:"#071a27",color:"#fff",fontSize:11,padding:8,maxWidth:300}} /></div>;
  if (!explorer) return canvas;
  const report = () => {
    if (!readingPlace) return;
    if (face === "snow") setMtnSel({ id: readingPlace.id, stage: "panel", cam: null });
    else if (face === "surf") onOpenPlace?.(readingPlace.id, null);
    else window.history.pushState(null, "", explorer.feedHref);
  };
  return <MapExplorer nav={explorer} face={face} pick={onFace} unit={unit} place={readingPlace} view={display} change={change}
    discovery={{ cameras:cameraIndex, watch:group=>openGroupRef.current(group.id,group.cams[0].id), spots:stationIndex, points:snowPoints, time:snowTime, tide:place?.tide?.line }}
    spot={stationIndex.get(readingPlace?.id ?? "")} tide={place?.tide?.line}
    runs={{choices, selected:runLine ? runIndex : null, pick:(index) => {
      setRunIndex(index); setProbe(null); setFraction(.5);
      if (index != null && paths?.[index]) frameTrail(paths[index]);
      else reset();
    }}}
    camera={camera} reset={() => { setProbe(null); setRunIndex(null); setOverview(false); if (!overview) reset(); }} zoom={zoomBy} rotate={rotate}
    report={report} notice={beyondRegion ? "Outside the Northeast map · see Report" :
      flatOnly && !overview ? "2D at the regional boundary" : mapNote ?? (tilted ? r3dNote : null)}
    controls={{
      state:{ swell:swellOn, radar:radarOn, wind:windOn, temp:tempOn, snow:snowOn, depth:bathy, tilted, paused:animationPaused, view, palette, snowView },
      act:{ swell:()=>{setProbe(null);toggleSwell();}, radar:toggleRadar, wind:()=>setWindOn(v=>!v), temp:()=>setTempOn(v=>!v),
        snow:toggleSnow, depth:()=>{setProbe(null);toggleBathy();}, tilt:()=>change({ tilted:!tilted }), pause:()=>setAnimationPaused(v=>!v),
        frame:()=>{ setProbe(null); setRunIndex(null); if (overview) fitRegionRef.current?.(); else setOverview(true); }, coast, palette:onPalette,
        snowView:patch=>setSnowView(v=>({ ...v, ...patch })) },
      flatOnly, flowStyle, setFlowStyle,
      storm, locate:onNearMe, cameras, toggleCameras:()=>setCameras(v=>!v),
      terrain:terrainOnly, toggleTerrain:()=>setTerrainOnly(v=>!v),
      trails:showTrails, paths:paths?.length ?? null, toggleTrails:()=>{setRunIndex(null); setShowTrails(v=>!v);}
    }}
    time={{ side, radar:radarLive, index:radarIndex, scanIndex, range:fcRange, t:fcT, playing:wxPlaying, play:playWx, scrub:scrubWx, now:nowT }}
    snow={mountainAmounts(snowPoints, readingPlace?.id ?? "", snowTime)} origin={snowIndex?.origin} ground={snowIndex?.ground?.valid_time}
    chart={chart} weather={wxPlanes} temperature={weather?.ramp}
    radarImage={radarLive?.frames[radarIndex] ? radarImages.get(radarLive.frames[radarIndex].url) : undefined}
    radarNote={r3dNote} scanTime={r3dSync ? radar3d?.validTime : undefined}
    section={section} pending={pending} cursor={cursor} select={i=>{ setProbe(null); setFraction(lastSample ? i/lastSample : .5); }}
    probe={probe} terrainSample={terrainSample} clear={()=>setProbe(null)}
    onRadar={()=>{
      if (!radarOn) { setWindOn(false); setTempOn(false); toggleRadar(); }
      else { setWxSide("radar"); setRadarPick(null); setForceLatest(false); setWxPlaying(false); }
    }}
    onForecast={()=>{ setRadarOn(false); setWindOn(true); setTempOn(false); setWxSide("forecast"); setWxPlaying(false); }}
    onMountains={()=>setMtnsOpen(true)}>{canvas}</MapExplorer>;
}
