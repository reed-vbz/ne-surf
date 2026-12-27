"use client";
import { platform } from "@/lib/platform";
import { DEFAULT_SNOW_VIEW, type SnowView } from "@/lib/snow";
import Link from "next/link";
import { usePlaces } from "@/components/feed/useLocalData";
import Glyph from "@/components/ui/Glyph";
import dynamic from "next/dynamic";
import { useRouter, useSearchParams } from "next/navigation";
import { PALETTES } from "@/components/map/swellChartLook";
import { Suspense, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import OverviewScreen, { Legend, type ScreenModel } from "@/components/screen/OverviewScreen";
import ChartPanel from "@/components/screen/ChartPanel";
import ForecastDrawer, { type DayRow, type DrawerTab } from "@/components/screen/ForecastDrawer";
import DayCards, { type TideEvent, type WaterTemp } from "@/components/screen/DayCards";
import SpotList, { type SpotRow } from "@/components/screen/SpotList";
import { useWebcams } from "@/lib/useWebcams";
import { groupCams } from "@/lib/webcams";
import SpectraGraph from "@/components/screen/SpectraGraph";
import PolarRadar from "@/components/screen/PolarRadar";
import type { WindLabel } from "@/components/screen/WaveAvatar";
import type { MapBuoy, MapHover, MapSpot } from "@/components/map/MarineMap";
import MapBoundary from "@/components/map/MapBoundary";   // the map fails soft (WebGL off, a lost GPU): the chrome keeps working
import { atTime, buoyFresh, validStep, loadHrrrStep, loadWw3Step, type GridIndex, type HrrrStep, type Ww3Step } from "@/lib/cache";
import { EcmwfCredit } from "@/components/spots/SpotPanel";
import { taperKey } from "@/lib/conditions";
import { byDay, correctionBuoys, dayKeyOf, forecastFor, isDaylight, representativePoint, usesEcmwf, type ForecastPoint } from "@/lib/forecast";
import { hourlySeries, pickHour, localHourUtc, tideDay, type HourPoint } from "@/lib/hourly";
import { M_TO_FT, timelineDays, timelineHours, type BuoyTrace } from "@/lib/timeline";
import { kmBetween, useLiveBuoys } from "@/lib/useLiveBuoys";
import { loadWavefieldImage, loadWavefieldIndex, stepTimeScale, type Wavefield, type WavefieldIndex } from "@/lib/wavefield";
import { TIER, TIER_WORD, tierFor, WIND_ALIGN } from "@/lib/colors";
import { bilinearField, windVectorField } from "@/lib/fields";
import { faceRangeLabel, faceLabel, forecastTime, heightLabel, heightNumber, tempLabel } from "@/lib/display";
import { setUnit, useUnit } from "@/lib/units";
import { toggleStar, useStars } from "@/lib/stars";
import { assessWind } from "@/lib/quality";
import { OCEAN_BBOX, loadRibbon, type RibbonFeature } from "@/lib/region";
import type { ExplorerNav } from "@/components/map/ExplorerMenu";
import { SPOTS } from "@/lib/spots";
import type { FlowField } from "@/lib/streamlines";
import type { LoadedData } from "@/lib/useForecastData";
import { REFERENCE_MODEL } from "@/lib/referenceFixture";
import { feedHour } from "@/components/feed/model";
import { faceFromSearch, roundHour, type Face } from "@/lib/faces";
import type { BeachPlace } from "@/components/map/BeachPanel";
import { nyDayKey, snowEndWord, type SnowSummary } from "@/lib/snowSummary";
import { useMedia, usePhone } from "@/lib/useMedia";
import SplitPanel from "@/components/report/SplitPanel";
import SplitTopBar from "@/components/report/SplitTopBar";
import BreakReport from "@/components/report/BreakReport";
import { MapSwell } from "@/components/surf/SwellExplorer";
import { useSecondOpinions } from "@/components/report/useSecondOpinions";
import { coastWindWords, NE_RANGES, snowWords, surfNow, surfWeek, TIER_RANK, weekdayWord, whereShort, whereWords, windWords, type BreakForecast, type BreakHour } from "@/lib/answers";
import { stripBar, type DBreak, type DModel, type DSnow, type DStripDay, type DSurf } from "@/components/d/DPhone";
import { compass, dateFmt, hourWord } from "@/lib/fmt";

const MarineMap = dynamic(() => import("@/components/map/MarineMap"), { ssr: false });
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "June", "July", "Aug", "Sept", "Oct", "Nov", "Dec"]; // "Tue, Sept 22" as in ui-reference
const NY = "America/New_York";
const partsFmt = new Intl.DateTimeFormat("en-US", { timeZone: NY, weekday: "short", month: "numeric", day: "numeric" });
const parts = (iso: string) => { const p = partsFmt.formatToParts(new Date(iso)); const g = (t: string) => p.find((x) => x.type === t)?.value ?? ""; return { wd: g("weekday"), mo: Number(g("month")), day: Number(g("day")) }; };
const SPLIT_VIEW: boolean = false;   // the wide-screen split layout (see `split` below)
const spotTitle = (n: string) => n.split(" (")[0].replace(/ Beach$/i, "");   // "Plaice Cove (NH)" -> "Plaice Cove"
const shortName = (n: string) => spotTitle(n).toUpperCase();
// Search, shared links and pins all use the same catalogue as the personal feed.
const REGION_SPOTS = SPOTS;
const ignoreHover = () => {};

function calloutFor(p: ForecastPoint) {
  const d = p.result.dominant; if (!d) return null;
  return `${faceLabel(p.result.face_ft).replace(/^~/, "")} @ ${d.tp.toFixed(0)}s (${compass(d.dp)})${p.cond.wind ? ` | ${compass(p.cond.wind.dir_from_deg)} Wind` : ""}`;
}
/** A WW3 partition as a flow field: unit travel vector (directions are "from") and height as the speed channel; falls back field by field. */
function partitionFlow(ww3: { index: GridIndex; step: Ww3Step }, dirKeys: string[], hsKeys: string[]): FlowField {
  const F = ww3.step.fields;
  const n = F.hs.length; const u: Array<number | null> = new Array(n), v: Array<number | null> = new Array(n), h: Array<number | null> = new Array(n);
  for (let k = 0; k < n; k++) {
    const pair = dirKeys.map((key, i) => ({ d: F[key]?.[k], h: F[hsKeys[i]]?.[k] })).find((p) => p.d != null && p.h != null && Number.isFinite(p.d + p.h) && p.h > 0);
    if (!pair) { u[k] = null; v[k] = null; h[k] = null; continue; }
    const r = ((pair.d! + 180) * Math.PI) / 180; u[k] = Math.sin(r); v[k] = Math.cos(r); h[k] = pair.h!;
  }
  const uf = bilinearField(ww3.index, u), vf = bilinearField(ww3.index, v), hf = bilinearField(ww3.index, h);
  return { at: (lat, lon) => { const a = uf(lat, lon), b = vf(lat, lon); if (a === null || b === null) return null; const s = Math.hypot(a, b) || 1; return { u: a / s, v: b / s, speed: hf(lat, lon) ?? 0 }; } };
}

const readTheme = () => platform.preferences.get("ne-surf-theme") === "contrast" ? "contrast" : "standard";
/** Swell chart colours: ?palette= wins, else the viewer's last pick, else the default ramp. */
// "classic" is no longer offered: anyone who had it picked gets its replacement
const readPalette = () => { try { const q = new URLSearchParams(window.location.search).get("palette") ?? platform.preferences.get("ne-surf-palette"); return q === "classic" ? "bands" : q && q in PALETTES ? q : "atlantic"; } catch { return "atlantic"; } };
const subscribePalette = (fn: () => void) => { window.addEventListener("ne-surf-palette", fn); return () => window.removeEventListener("ne-surf-palette", fn); };
const subscribeTheme = (cb: () => void) => {
  window.addEventListener("ne-surf-theme", cb);
  const stop = platform.preferences.onExternalChange("ne-surf-theme", cb);
  return () => { stop(); window.removeEventListener("ne-surf-theme", cb); };
};
function PageInner({ data }: { data: LoadedData }) {
  const router = useRouter();
  const params = useSearchParams();
  // pixel-diff hook (development only): reference chrome content over the live map; in production it showed made-up forecasts
  const refMode = process.env.NODE_ENV !== "production" && params.get("ref") === "1";
  const theme = useSyncExternalStore(subscribeTheme, readTheme, () => "standard");
  const unit = useUnit();
  const stars = useStars();
  // a shared link: ?spot= (a mapped break), ?day= (YYYY-MM-DD) and ?t= (an hour, ISO) seed the view
  const urlSpot = useMemo(() => { const s = refMode ? null : params.get("spot"); return s && REGION_SPOTS.some((x) => x.id === s) ? s : null; }, [params, refMode]);
  const urlCams = useMemo(() => (!refMode && params.get("cams") === "1" ? urlSpot : null), [params, refMode, urlSpot]);   // the spot page's camera mark: open the break's webcams
  const urlT = useMemo(() => { const t = refMode ? null : params.get("t"); const ms = t ? Date.parse(t) : NaN; return Number.isFinite(ms) ? ms : null; }, [params, refMode]);
  const urlDay = useMemo(() => (refMode ? null : params.get("day")) ?? (urlT != null ? dayKeyOf(urlT) : null), [params, refMode, urlT]);
  const [dayPick, setDayPick] = useState<number | null>(null);
  // the app's face (lib/faces.ts; "C · Three faces, one map", Reed 2026-10-14): Surf, Snow or Weather from ?face= (or the old
  // ?snow=1). The map applies each face's starting layers; everything else (camera, places, the clock) is shared.
  const [face, setFace] = useState<Face>(() => faceFromSearch(params));
  const [snowView, setSnowView] = useState<SnowView>(DEFAULT_SNOW_VIEW);
  const [radarLabel, setRadarLabel] = useState<string | null>(null);
  const ground = face === "snow" && snowView.show === "ground";
  const [snowSum, setSnowSum] = useState<SnowSummary | null>(null);   // the map sends it while snow is on (MarineMap onSnowSummary)
  // the drawer: one surface, three tabs (24-Hour, 7-Day, Charts). "Spot forecast" opens the last forecast tab, "Charts" the charts.
  const [drawerPref, setDrawerPref] = useState<boolean | null>(null);
  const [drawerTab, setDrawerTab] = useState<DrawerTab>("hourly");
  const lastForecastTab = useRef<DrawerTab>("hourly");
  const drawerOpen = !refMode && (drawerPref ?? false);
  const chartsOpen = drawerOpen && drawerTab === "charts", forecastOpen = drawerOpen && drawerTab !== "charts";
  // the place sheet ("A · One sheet, two data shapes", Reed 2026-10-14; BeachPanel.tsx): a tap on a break opens it in the
  // mountain panel's shape; the drawer (hours, days, charts) opens from it and takes its place, one surface at a time
  // peek = the small card on the pin (a tap on a break, a shared ?spot= link); panel = the full sheet (Open, a camera mark)
  // Normal links, including previously shared spot and mountain links, share
  // the explorer. Retain the legacy render for diagnostic comparisons.
  const [unified] = useState(() => !refMode && !["phase","anim","look","land","chips","snowFixture","snowReplay","r3dsrc","replay","chart","ocean"].some(k => params.has(k)));
  const [fromFeed] = useState(() => unified || params.get("map") === "1");
  const [placeStage, setPlaceStage] = useState<"peek" | "panel" | null>(() => (urlSpot && (!fromFeed || window.matchMedia("(max-width: 743px)").matches) ? "peek" : null));
  const [placeCam, setPlaceCam] = useState<string | null>(null);
  const placeOpen = placeStage !== null;
  const closePlace = () => setPlaceStage(null);
  const onTab = (t: DrawerTab) => { setDrawerTab(t); if (t !== "charts") lastForecastTab.current = t; setDrawerPref(true); closePlace(); };
  const onForecast = () => { if (forecastOpen) setDrawerPref(false); else { setDrawerTab(lastForecastTab.current); setDrawerPref(true); closePlace(); } };
  const onCharts = () => { if (chartsOpen) setDrawerPref(false); else { setDrawerTab("charts"); setDrawerPref(true); closePlace(); } };
  const [toast, setToast] = useState<{ id: number; text: string } | null>(null);
  const say = (text: string) => setToast({ id: Date.now(), text });
  // Near me: the browser's position, for the blue dot, the map's framing and the list's distances
  const [here, setHere] = useState<{ lat: number; lon: number; key: number } | null>(null);
  const hereKey = useRef(0);
  const locate = async () => {
    const point = await platform.locate();
    if (point === "unsupported") return say("This device cannot share your location");
    if (point === "unavailable") return say("Location unavailable. Allow access to sort by distance.");
    setHere({ ...point, key: ++hereKey.current });
  };
  const { places } = usePlaces();
  const [mountainId, setMountainId] = useState(() => params.get("m") || (unified && face === "snow"
    ? stars.find(id => !REGION_SPOTS.some(s => s.id === id)) ?? "cannon-mountain-nh" : null));
  const [selected, setSelected] = useState<string | null>(() => urlSpot ?? (unified && !mountainId
    ? stars.find(id => REGION_SPOTS.some(s => s.id === id)) ?? "rye-rocks-nh" : null));
  const [hover, setHover] = useState<MapHover | null>(null);
  const palette = useSyncExternalStore(subscribePalette, readPalette, () => "forecast");   // the server renders the default; the pick applies after hydration
  // A link without a chosen hour opens on the same local hour as the feed.
  const [activeTime, setActiveTime] = useState<number | null>(() =>
    urlT ?? (unified && !urlDay ? feedHour(Date.now()) : null));
  const flyKey = useRef(urlSpot ? 1 : 0);   // key 1 is the shared link's first framing
  const [flyTo, setFlyTo] = useState<{ lon: number; lat: number; key: number } | null>(() => { const s = urlSpot ? REGION_SPOTS.find((x) => x.id === urlSpot) : null; return s ? { lon: s.location.lon, lat: s.location.lat, key: 1 } : null; });
  const [ww3StepData, setWw3Step] = useState<Ww3Step | null>(null);
  const [hrrrStepData, setHrrrStep] = useState<HrrrStep | null>(null);
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const [wfIndex, setWfIndex] = useState<WavefieldIndex | null>(null);
  const [wfAbsent, setWfAbsent] = useState(false);   // this run was published without the coastal field (its solver failed)
  const [wavefieldData, setWavefield] = useState<Wavefield | null>(null);
  const [wavefieldFor, setWavefieldFor] = useState<string | null>(null);
  const [ribbon, setRibbon] = useState<RibbonFeature[]>([]);
  const [openedAt] = useState(() => Date.now());
  const todayKey = dayKeyOf(data.checkedAt || openedAt);

  // These coastal grids drive only Surf. Weather uses its own regional wind planes.
  const surf = face === "surf";
  const [coastRequested, requestCoast] = useState(surf);
  if (surf && !coastRequested) requestCoast(true);
  useEffect(() => {
    if (!coastRequested) return;
    loadRibbon().then((r) => setRibbon(r.features)).catch(() => setRibbon([]));
  }, [coastRequested]);

  useEffect(() => {
    // not before the first forecast: until then the base is the unversioned root, which a bucket does not serve (a 404 each visit)
    if (!surf || !data.ww3?.index.cycle) return;
    let live = true;
    loadWavefieldIndex(data.base).then((index) => {
      if (!live) return;
      const next = index && index.cycle === data.ww3?.index.cycle && index.solver_version === 3 && index.domain_version === OCEAN_BBOX.version ? index : null;
      setWfAbsent(!next);
      // re-checked every minute: an unchanged index keeps its object, else the field images reload and re-upload each time
      setWfIndex((prev) => (next && prev && prev.cycle === next.cycle && prev.source_hash === next.source_hash ? prev : next));
    });
    return () => { live = false; };
  }, [surf, data.base, data.ww3?.index.cycle, data.checkedAt]);

  // calKey: which buoys' corrections are live at this poll (taperKey at checkedAt). A kept calibration object does not change when a
  // buoy goes quiet, so without it the memoised heights would keep that buoy's correction while the disclosure had dropped it.
  const calKey = taperKey(data.cal, data.checkedAt);
  const currentHour = Math.floor((data.checkedAt || openedAt) / 3600000) * 3600000;
  const forecasts = useMemo(() => REGION_SPOTS.map((spot) => {
    const points = forecastFor(spot, data);
    return { spot, points, grouped: byDay(points, spot.location, currentHour) };
  }), [data.ww3, data.hrrr, data.ecmwf, data.tides, data.cal, data.bathy, calKey, currentHour]); // eslint-disable-line react-hooks/exhaustive-deps
  const second = useSecondOpinions(data.ww3 ? data.base : null, data.ww3?.index.cycle);
  // the disclosure is read off these heights, so it can never disagree with them (basis, first-listed buoy, liveness, cycle)
  const blended = useMemo(() => forecasts.some((f) => usesEcmwf(f.points)), [forecasts]);
  const liveTaper = useMemo(() => correctionBuoys(forecasts.flatMap((f) => f.points)), [forecasts]);
  const days = useMemo(() => (forecasts[0]?.grouped ?? []).filter((d) => d.day >= todayKey && d.points.some((p) => isDaylight(Date.parse(p.valid_time), forecasts[0].spot.location))).slice(0, 7).map((d) => { const x = parts(d.best.valid_time); return { key: d.day, name: x.wd, label: `${x.wd}, ${MONTHS[x.mo - 1]} ${x.day}` }; }), [forecasts, todayKey]);
  // the chosen day: the viewer's pick, else the shared link's day once the days exist, else today
  const urlDayIdx = useMemo(() => (urlDay ? days.findIndex((d) => d.key === urlDay) : -1), [days, urlDay]);
  const dayIdx = dayPick ?? (urlDayIdx >= 0 ? urlDayIdx : 0);
  const setDayIdx = (i: number) => setDayPick(i);
  const day = days[dayIdx]?.key;

  const daily = useMemo(() => forecasts.map(({ spot, points, grouped }) => ({ spot, points, grouped, best: grouped.find((x) => x.day === day)?.best ?? null, rep: day ? representativePoint(points, day, todayKey) : null })).filter((x) => x.best), [forecasts, day, todayKey]);
  const ranked = useMemo(() => [...daily].sort((a, b) => b.best!.result.score - a.best!.result.score), [daily]);
  const top2 = new Set(ranked.slice(0, 2).map((r) => r.spot.id));
  const hot = ranked[0] ?? null;
  const focus = daily.find((d) => d.spot.id === selected) ?? hot;   // the drawer follows the selected break, else the hotspot

  // Map fields follow the hovered hour when the drawer is being read, else the day's representative step
  const hours = useMemo(() => (focus && day ? hourlySeries(focus.points, day) : []), [focus, day]);
  // the one clock ("B · One clock for everything", Reed 2026-10-14): a picked time is the map's time even when the break has no
  // point at that hour (a night hour, a day past the 7-day list), so the weather bar can set any hour of the run
  const hoverIso = activeTime !== null ? hours.find((h) => h.t === activeTime)?.iso ?? new Date(activeTime).toISOString() : null;
  const mapTime = hoverIso ?? daily[0]?.rep?.valid_time ?? null;
  const gridKey = `${data.base}|${data.ww3?.index.cycle}|${data.hrrr?.index.cycle}|${mapTime}`;
  // the field's step for this hour (3-hourly): its images load per step, not per hour, so a scrub through a step reads them once
  const wfStep = surf && wfIndex && mapTime && wfIndex.cycle === data.ww3?.index.cycle ? atTime(wfIndex.steps, mapTime, 90) : null;
  const fieldKey = `${data.base}|${data.ww3?.index.cycle}|${wfIndex?.cycle}|${wfIndex?.source_hash}|${wfStep?.file ?? ""}`;
  // While the next hour loads, keep drawing the last loaded one from the SAME run (its own valid time labels it), so
  // scrubbing the hourly graph never blanks the map; a different run or grid shows nothing until its step arrives.
  const runPrefix = `${data.base}|${data.ww3?.index.cycle}|${data.hrrr?.index.cycle}|`, fieldPrefix = `${data.base}|${data.ww3?.index.cycle}|${wfIndex?.cycle}|${wfIndex?.source_hash}|`;
  const ww3Step = surf && loadedFor?.startsWith(runPrefix) ? ww3StepData : null;
  const hrrrStep = surf && loadedFor?.startsWith(runPrefix) ? hrrrStepData : null;
  const wavefield = surf && wavefieldFor?.startsWith(fieldPrefix) ? wavefieldData : null;
  useEffect(() => {
    if (!surf || !data.ww3 || !mapTime) return;
    let live = true;
    const w = atTime(data.ww3.index.steps, mapTime), h = data.hrrr ? atTime(data.hrrr.index.steps, mapTime, 45) : null;
    const timer = setTimeout(() => Promise.all([w ? loadWw3Step(w.file, data.base) : null, h ? loadHrrrStep(h.file, data.base) : null]).then(([ws, hs]) => { if (!live) return; setWw3Step(w && validStep(data.ww3!.index, ws, w.valid_time) ? ws : null); setHrrrStep(h && data.hrrr && validStep(data.hrrr.index, hs, h.valid_time) ? hs : null); setLoadedFor(gridKey); }), hoverIso ? 120 : 0);
    return () => { live = false; clearTimeout(timer); };
  }, [surf, data.base, data.ww3, data.hrrr, mapTime, hoverIso, gridKey]);
  // Layer 1 wave field (backend eikonal / PINN texture) for the map's active time
  useEffect(() => {
    if (!wfIndex || !wfStep) return; let live = true;
    const st = wfStep;
    Promise.all([
      loadWavefieldImage(st.file, data.base, wfIndex.cycle, wfIndex.source_hash),
      wfIndex.encoding.geometry ? loadWavefieldImage(wfIndex.encoding.geometry.file, data.base, wfIndex.cycle, wfIndex.source_hash) : Promise.resolve(null),
    ]).then(([image, geometry]) => {
      if (!live) { image?.close(); geometry?.close(); return; }
      const valid = image && image.height === wfIndex.shape[0] && image.width === wfIndex.shape[1]
        && (!wfIndex.encoding.geometry || (geometry && geometry.width === image.width && geometry.height === image.height));
      if (!valid) { image?.close(); geometry?.close(); setWavefield(null); }
      else setWavefield({ image, geometry, bounds: wfIndex.bounds, omega: st.omega, tScale: stepTimeScale(wfIndex, st), hMax: wfIndex.encoding.h_max_m, step: st });
      setWavefieldFor(fieldKey);
    });
    return () => { live = false; };
  }, [wfIndex, wfStep, data.base, fieldKey, refMode]);
  // These bitmaps belong to this page, not the compressed-blob request cache.
  useEffect(() => () => { wavefieldData?.image.close(); wavefieldData?.geometry?.close(); }, [wavefieldData]);
  const stepLoading = surf && !!mapTime && loadedFor !== gridKey;
  const wind = useMemo<FlowField | null>(() => data.hrrr && hrrrStep ? windVectorField({ index: data.hrrr.index, step: hrrrStep }) : data.ww3 && ww3Step ? windVectorField({ index: data.ww3.index, step: ww3Step }) : null, [data.hrrr, data.ww3, hrrrStep, ww3Step]);
  // L1: groundswell = the primary WW3 swell partition (whole-spectrum peak where no partition), wind waves = the WW3 wind-sea partition (HRRR wind where absent)
  const swell = useMemo<FlowField | null>(() => (data.ww3 && ww3Step ? partitionFlow({ index: data.ww3.index, step: ww3Step }, ["swell1_dp", "dp"], ["swell1_hs", "hs"]) : null), [data.ww3, ww3Step]);
  // every WW3 partition of the active step, for the map's dominant-train swell flow
  const regionalWaves = useMemo(() => (data.ww3 && ww3Step ? { lat: data.ww3.index.lat, lon: data.ww3.index.lon, fields: ww3Step.fields } : null), [data.ww3, ww3Step]);
  const windWaves = useMemo<FlowField | null>(() => (data.ww3 && ww3Step && ww3Step.fields.wind_dp ? partitionFlow({ index: data.ww3.index, step: ww3Step }, ["wind_dp"], ["wind_hs"]) : null), [data.ww3, ww3Step]);

  const spots: MapSpot[] = useMemo(() => daily.flatMap(({ spot, points }) => { const b = mapTime ? atTime(points, mapTime, 1) : null; if (!b) return []; const d = b.result.dominant; const body = calloutFor(b);
    return { id: spot.id, name: spot.name, state: spot.state, lat: spot.location.lat, lon: spot.location.lon, tier: tierFor(b.result.score), score: b.result.score, face_ft: b.result.face_ft,
      tp: d?.tp ?? null, dp: d?.dp ?? null, hs_m: b.result.usable_hs_m, windKts: b.cond.wind?.speed_kts ?? null, windFrom: b.cond.wind?.dir_from_deg ?? null,
      callout: body && (top2.has(spot.id) || selected === spot.id) ? body : undefined }; }), [daily, selected, mapTime]);   // eslint-disable-line react-hooks/exhaustive-deps
  // Live ocean buoys (NDBC + CDIP + NERACOOS via /api/buoys) across the whole map; the hourly cached NDBC snapshot of the
  // six calibration buoys is the fallback when the live route is unreachable.
  const liveBuoys = useLiveBuoys();
  const buoys: MapBuoy[] = useMemo(() => {
    // age from the observation's own time against the page clock (the route's age_min is frozen when the CDN cached it)
    const clock = data.checkedAt || openedAt;
    const ago = (iso: string | undefined) => { if (!iso) return ""; const min = Math.max(0, Math.round((clock - Date.parse(iso)) / 60_000)); return min < 60 ? ` · ${min} min ago` : ` · ${Math.floor(min / 60)} h ${min % 60} min ago`; };
    if (liveBuoys?.stations.length) return liveBuoys.stations.filter((st) => st.latest?.hs_m != null || st.status !== "offline").map((st) => {
      const o = st.latest, ok = st.status === "ok" && o?.hs_m != null;
      const waves = o?.hs_m != null ? `${(o.hs_m * M_TO_FT).toFixed(1)} ft${o.tp_s != null ? ` @ ${o.tp_s.toFixed(o.tp_whole ? 0 : 1)} s` : ""}${o.dir_deg != null ? ` from ${compass(o.dir_deg)}` : ""}` : "no wave data";
      const wind = o?.wspd_ms != null ? ` · wind ${Math.round(o.wspd_ms * 1.943844)} kt${o.wdir_deg != null ? ` ${compass(o.wdir_deg)}` : ""}` : "";
      return { id: st.id, lat: st.lat, lon: st.lon, ok, label: `${st.name} (${st.id}, ${st.source.toUpperCase()}) · ${waves}${wind}${ago(o?.t)}${st.status === "stale" ? " · STALE" : ""}` };
    });
    return (data.ww3?.spots.buoys ?? []).map((b) => { const o = data.ndbc?.buoys[b.id]; const ok = !!o && buoyFresh(o, data.checkedAt) && o.wvht_m != null;
      return { id: b.id, lat: b.position.lat, lon: b.position.lon, ok, label: ok ? `Buoy ${b.id} · ${(o!.wvht_m! * M_TO_FT).toFixed(1)} ft @ ${o!.dpd_s ?? "–"} s${o!.wspd_ms != null ? ` · wind ${Math.round(o!.wspd_ms * 1.943844)} kt` : ""}` : `Buoy ${b.id} · stale or unavailable` }; });
  }, [liveBuoys, data.ww3, data.ndbc, data.checkedAt, openedAt]);

  const hotTier = hot ? tierFor(hot.best!.result.score) : "poor";

  const hotWind = hot?.best?.cond.wind ? assessWind(hot.spot, hot.best.cond.wind) : null;
  const windWord = !hotWind ? "" : hotWind.label === "offshore" || hotWind.label === "glassy" ? "Optimal" : hotWind.label === "onshore" || hotWind.label === "cross-on" ? "Onshore" : "Cross-shore";
  const go = (id: string) => { setMountainId(null); const s = REGION_SPOTS.find((x) => x.id === id); if (!s) { router.push(`/spots/${id}`); return; } setSelected(id); setPlaceStage("peek"); setPlaceCam(null); setDrawerPref(false); setFlyTo({ lon: s.location.lon, lat: s.location.lat, key: ++flyKey.current }); };
  // a break's camera mark: the sheet on that camera, the map left where it is
  const openPlace = (id: string, camId: string | null) => { if (!REGION_SPOTS.some((x) => x.id === id)) return; setSelected(id); setPlaceStage("panel"); setPlaceCam(camId); setDrawerPref(false); };

  const radarPoint = focus && mapTime ? atTime(focus.points, mapTime, 1) : null;
  const nearestBuoy = useMemo(() => { if (!focus || !data.ww3) return null; const cands = (data.ww3.spots.buoys ?? []).filter((b) => focus.spot.buoys.includes(b.id));
    const b = (cands.length ? cands : data.ww3.spots.buoys ?? []).map((b) => ({ b, d: Math.hypot(b.position.lat - focus.spot.location.lat, (b.position.lon - focus.spot.location.lon) * 0.73) })).sort((a, c) => a.d - c.d)[0]?.b;
    return b ? { id: b.id, obs: data.ndbc?.buoys[b.id] ?? null } : null; }, [focus, data.ww3, data.ndbc]);
  const windAt = (h: HourPoint): WindLabel => (focus && h.windKts != null && h.windFrom != null ? assessWind(focus.spot, { speed_kts: h.windKts, dir_from_deg: h.windFrom }).label : "unknown");
  const curHour = pickHour(hours, activeTime, mapTime ? Date.parse(mapTime) : null);

  const dayRows: DayRow[] = focus ? focus.grouped.filter((d) => d.day >= todayKey).slice(0, 7).map((d, i) => { const x = parts(d.best.valid_time); const b = d.best; const w = b.cond.wind ? assessWind(focus.spot, b.cond.wind) : null;
    return { key: d.day, label: `${x.wd} ${x.day}`, tier: tierFor(b.result.score), range: faceLabel(b.result.face_ft, unit), period: b.result.dominant ? `@ ${b.result.dominant.tp.toFixed(0)} s ${compass(b.result.dominant.dp)}` : "",
      wind: b.cond.wind ? `${compass(b.cond.wind.dir_from_deg)} ${Math.round(b.cond.wind.speed_kts)} kt${w ? ` · ${w.label}` : ""}` : "wind n/a", active: i === dayIdx }; }) : [];
  const tide = useMemo(() => tideDay(focus ? data.tides[focus.spot.tide.station_id] ?? null : null, day ?? ""), [focus, data.tides, day]);

  // Hourly graph (header): the focus break's whole forecast, hour by hour, with its buoy's live observations
  const nativeTimes = useMemo(() => new Set((data.ww3?.index.steps ?? []).map((s) => Date.parse(s.valid_time))), [data.ww3]);
  const tlFrom = days[0] ? localHourUtc(days[0].key, 0) : -Infinity;
  const tlHours = useMemo(() => (focus ? timelineHours(focus.spot, focus.points, nativeTimes, tlFrom) : []), [focus, nativeTimes, tlFrom]);
  const tlDays = useMemo(() => timelineDays(tlHours, days.map((d) => d.key), focus?.spot.location), [tlHours, days, focus]);
  const buoyTrace = useMemo<BuoyTrace | null>(() => {
    if (!focus || !liveBuoys) return null;
    const live = liveBuoys.stations.filter((st) => st.history.some((o) => o.hs_m != null));
    // the break's curated buoys first (data/spots.json, in order), else the nearest live one within 60 km
    const st = focus.spot.buoys.map((id) => live.find((x) => x.id === id)).find(Boolean)
      ?? live.map((x) => ({ x, d: kmBetween(focus.spot.location, x) })).sort((a, b) => a.d - b.d).find((c) => c.d < 60)?.x;
    if (!st) return null;
    return { id: st.id, name: st.name, km: kmBetween(focus.spot.location, st),
      obs: st.history.filter((o) => o.hs_m != null).map((o) => ({ t: Date.parse(o.t), hsFt: o.hs_m! * M_TO_FT, tp: o.tp_s, dir: o.dir_deg })) };
  }, [focus, liveBuoys]);
  const pickTime = (t: number) => { const i = days.findIndex((d) => d.key === dayKeyOf(t)); if (i >= 0 && i !== dayIdx) setDayIdx(i); setActiveTime(t); };
  // the weather bar's forecast side: a whole hour anywhere in the run (the day follows it when the hour is on a listed day)
  const pickClock = (t: number) => pickTime(roundHour(t));
  // the swell run's span, for the bar's forecast side when the snow run is not on screen
  const swellRange = useMemo(() => { const s = data.ww3?.index.steps ?? []; if (!s.length) return null; const a = Date.parse(s[0].valid_time), b = Date.parse(s[s.length - 1].valid_time); return Number.isFinite(a) && Number.isFinite(b) && b > a ? { start: a, end: b } : null; }, [data.ww3]);
  // Weather opens on the weather now, so the app's clock goes to this hour with it; Surf and Snow keep the time where it is
  // on a phone (the D layout) Surf keeps its own time across a visit to another face, and Snow opens on the end of its run: the
  // sentence and the chip say "by Wed Oct 28", so the map paints the snow through then
  const surfClock = useRef<number | null>(null);
  const lastMountain = useRef(mountainId);
  const pickFace = (f: Face) => {
    if (f === face) return;
    if (unified && f !== "weather" && !params.has("extra")) {
      // Exit the specialised radar or camera workspace without carrying its
      // controls (or an unrelated location) into the linked forecast.
      const key = f === "snow" ? "m" : "spot";
      const id = f === "snow"
        ? mountainId ?? lastMountain.current ?? stars.find(id => places.some(p => !p.spot && p.id === id)) ?? "cannon-mountain-nh"
        : selected ?? stars.find(id => REGION_SPOTS.some(s => s.id === id)) ?? focus?.spot.id ?? "rye-rocks-nh";
      const next = new URLSearchParams({map:"1",face:f,[key]:id,window:"day"});
      if (activeTime != null) next.set("t",new Date(activeTime).toISOString());
      window.history.replaceState(null,"","/?"+next);
      return;
    }
    setPlacesOpen(false); setHover(null); setRadarLabel(null);
    if (phoneRef.current && face === "surf") surfClock.current = activeTime;
    setDrawerPref(false); setPlaceStage(null); setPlaceCam(null);
    if (mountainId) lastMountain.current = mountainId;
    if (fromFeed && f === "snow") setMountainId(mountainId ?? lastMountain.current ?? stars.find(id => places.some(p => !p.spot && p.id === id)) ?? "cannon-mountain-nh");
    if (fromFeed && f === "surf") {
      setMountainId(null);
      const id = selected ?? stars.find(id => REGION_SPOTS.some(s => s.id === id)) ?? focus?.spot.id;
      const target = REGION_SPOTS.find(s => s.id === id);
      if (target) {
        setSelected(target.id);
        setPlaceStage(phoneRef.current ? "peek" : null);
        if (mountainId || !selected) setFlyTo({ lon: target.location.lon, lat: target.location.lat, key: ++flyKey.current });
      }
    }
    setFace(f);
    if (fromFeed && activeTime != null) pickTime(activeTime);
    else if (f === "weather") pickTime(roundHour(nowMs));
    else if (phoneRef.current && f === "snow" && snowSum) pickTime(snowSum.runEnd);
    else if (phoneRef.current && f === "surf" && surfClock.current != null) pickTime(surfClock.current);
    try { const u = new URL(window.location.href); u.searchParams.set("face", f); u.searchParams.delete("snow"); window.history.replaceState(null, "", u); } catch { /* convenience only */ } };
  // the address carries the break, the day and the hour, so any view can be shared or bookmarked
  const focusId = focus?.spot.id ?? null;
  useEffect(() => {
    if (refMode || !days.length) return;
    const id = window.setTimeout(() => {
      try {
        const u = new URL(window.location.href);
        if (mountainId && face !== "surf") u.searchParams.set("m", mountainId); else u.searchParams.delete("m");
        if (selected && (face === "surf" || (face === "weather" && !mountainId))) u.searchParams.set("spot", selected); else u.searchParams.delete("spot");
        if (day) u.searchParams.set("day", day); else u.searchParams.delete("day");
        if (activeTime != null) u.searchParams.set("t", new Date(activeTime).toISOString().replace(".000", "")); else u.searchParams.delete("t");
        window.history.replaceState(null, "", u);
      } catch { /* convenience only */ }
    }, 150);
    return () => window.clearTimeout(id);
  }, [face, mountainId, selected, day, activeTime, refMode, days.length]);
  const share = async () => {
    const title = face !== "surf" ? (face === "snow" ? "Nor’easter · Mountain snow" : "Nor’easter · New England weather") : focus ? `${spotTitle(focus.spot.name)} surf · ${days[dayIdx]?.label ?? ""}` : "Nor’easter";
    const result = await platform.shareForecast(title);
    if (result === "copied") say("Link copied");
    if (result === "failed") say("Could not copy the link");
  };
  const starred = !!focus && stars.includes(focus.spot.id);
  const onStar = () => { if (!focus) return; toggleStar(focus.spot.id); say(starred ? `Unstarred ${spotTitle(focus.spot.name)}` : `Starred ${spotTitle(focus.spot.name)}`); };
  // webcams per break (the map's own attach rule: a camera within 1.2 km), for the camera mark beside every break name
  const cams = useWebcams();
  const camCount = useMemo(() => { const n = new Map<string, number>(); for (const g of groupCams(cams, spots)) if (g.spotId) n.set(g.spotId, g.cams.length); return n; }, [cams, spots]);
  const focusCams = focus ? camCount.get(focus.spot.id) ?? 0 : 0;
  const openCams = () => { if (focus) window.dispatchEvent(new CustomEvent("nesurf-open-cams", { detail: { spotId: focus.spot.id } })); };
  const starredSpots = useMemo(() => stars.map((id) => SPOTS.find((s) => s.id === id)).filter((s): s is NonNullable<typeof s> => !!s).map((s) => ({ id: s.id, name: s.name, cams: camCount.get(s.id) ?? 0 })), [stars, camCount]);
  const starSpot = (id: string) => { const s = SPOTS.find((x) => x.id === id); toggleStar(id); if (s) say(stars.includes(id) ? `Unstarred ${spotTitle(s.name)}` : `Starred ${spotTitle(s.name)}`); };
  const spotRows: SpotRow[] = useMemo(() => spots.map((s) => ({ id: s.id, name: s.name, state: s.state, tier: s.tier, score: s.score, faceFt: s.face_ft, cams: camCount.get(s.id) ?? 0, starred: stars.includes(s.id), km: here ? kmBetween(here, s) : null })), [spots, camCount, stars, here]);
  const [placesOpen, setPlacesOpen] = useState(false);   // the split view's Places list (the top bar's search opens it)
  const spotList = !refMode && spots.length ? <SpotList rows={spotRows} unit={unit} selectedId={selected} located={!!here} onPick={(id: string) => { go(id); setPlacesOpen(false); }} onStar={starSpot} onNearMe={locate} /> : null;
  // the break's tide station's highs and lows across the forecast, and the water temperature its buoy last reported
  const tideEvents = useMemo<TideEvent[]>(() => { const st = focus ? data.tides[focus.spot.tide.station_id] ?? null : null;
    return (st?.hilo ?? []).map((e) => ({ t: Date.parse(e.t), ft: e.v * M_TO_FT, type: e.type })).filter((e) => Number.isFinite(e.t) && e.t >= tlFrom); }, [focus, data.tides, tlFrom]);
  const water = useMemo<WaterTemp | null>(() => {
    const st = buoyTrace ? liveBuoys?.stations.find((s) => s.id === buoyTrace.id) : null;
    const fromLive = st?.latest?.wtmp_c != null ? { c: st.latest.wtmp_c, id: st.id, at: st.latest.t ? Date.parse(st.latest.t) : null } : null;
    const fromNdbc = nearestBuoy?.obs?.wtmp_c != null ? { c: nearestBuoy.obs.wtmp_c, id: nearestBuoy.id, at: nearestBuoy.obs.obs_time ? Date.parse(nearestBuoy.obs.obs_time) : null } : null;
    const w = fromLive ?? fromNdbc; return w ? { tempF: w.c * 9 / 5 + 32, buoyId: w.id, at: w.at } : null; }, [buoyTrace, liveBuoys, nearestBuoy]);
  const timeline = !refMode && focus ? <DayCards spotId={focus.spot.id} spotName={spotTitle(focus.spot.name)}
    hours={tlHours} days={tlDays} selectedDay={tlDays.findIndex((d) => d.key === day)} activeTime={activeTime ?? (mapTime ? Date.parse(mapTime) : null)}
    now={data.checkedAt || openedAt} buoy={buoyTrace} tides={tideEvents} water={water} unit={unit} starred={starred} onStar={onStar} onShare={share}
    stars={starredSpots} onPickSpot={go} onPickTime={pickTime}
    onPickDay={(i) => { const k = days.findIndex((d) => d.key === tlDays[i]?.key); if (k >= 0) { setDayIdx(k); setActiveTime(null); } }} /> : undefined;
  // "right now" beside the day cards (in place of the week strip): water, wind and tide at the map's hour
  const nowLines = useMemo(() => {
    if (!focus) return [];
    const out: Array<{ k: string; v: string; c?: string }> = [];
    if (water) out.push({ k: "Water", v: `${tempLabel(water.tempF, unit)} · buoy ${water.buoyId}`, c: "#7fd3ef" });
    if (curHour?.windKts != null && curHour.windFrom != null) { const w = windAt(curHour); out.push({ k: "Wind", v: `${Math.round(curHour.windKts)} kt ${compass(curHour.windFrom)}${w === "unknown" ? "" : ` ${w}`}`, c: WIND_ALIGN[w === "offshore" || w === "cross-off" || w === "glassy" ? "offshore" : w === "cross" ? "cross" : w === "cross-on" || w === "onshore" ? "onshore" : "light"] }); }
    const tAt = activeTime ?? (mapTime ? Date.parse(mapTime) : null);
    if (tAt != null && tide.series.length) {
      const near = tide.series.reduce((b, s) => (Math.abs(s.t - tAt) < Math.abs(b.t - tAt) ? s : b));
      const next = tide.hilo.find((x) => x.t > tAt);
      out.push({ k: "Tide", v: `${heightLabel(near.v * M_TO_FT, unit)}${next ? ` · ${next.type === "H" ? "high" : "low"} at ${dateFmt({ timeZone: NY, hour: "numeric", minute: "2-digit" }).format(new Date(next.t))}` : ""}`, c: "#9fcbe0" });
    }
    return out;
  }, [focus, water, curHour, activeTime, mapTime, tide, unit]);   // eslint-disable-line react-hooks/exhaustive-deps

  // the header's days and readout follow the SAME break as the Forecast tool (the selected break, else the day's best), with the
  // tool's own numbers, so the widget and the drawer always agree
  const focusDays = useMemo(() => days.map((d) => focus?.grouped.find((x) => x.day === d.key)?.best ?? null), [days, focus]);
  // the place sheet's data for the selected break, from the same points as the card and the drawer (BeachPanel.tsx)
  const place = useMemo<BeachPlace | null>(() => {
    if ((!unified && !placeStage) || !selected || !focus || focus.spot.id !== selected) return null;
    const s = focus.spot, dayName = days[dayIdx]?.name ?? "";
    const cap = (x: string) => x.charAt(0) + x.slice(1).toLowerCase();
    const tAt = activeTime ?? (mapTime ? Date.parse(mapTime) : null);
    const w = curHour ? windAt(curHour) : "unknown";
    const windKey = w === "offshore" || w === "cross-off" || w === "glassy" ? "offshore" : w === "cross" ? "cross" : w === "cross-on" || w === "onshore" ? "onshore" : "light";
    const flat = !!curHour && curHour.faceFt < 0.5;
    let tideLine: BeachPlace["tide"] = null;
    if (tAt != null && tide.series.length) {
      const i = tide.series.reduce((b, x, k) => (Math.abs(x.t - tAt) < Math.abs(tide.series[b].t - tAt) ? k : b), 0);
      const near = tide.series[i], after = tide.series[i + 1] ?? null;
      const dir = after ? (after.v > near.v ? "rising" : after.v < near.v ? "falling" : "slack") : "";
      const next = tide.hilo.find((x) => x.t > tAt);
      tideLine = { line: `${heightLabel(near.v * M_TO_FT, unit)}${dir ? ` · ${dir}` : ""}`, next: next ? `${next.type === "H" ? "high" : "low"} at ${dateFmt({ timeZone: NY, hour: "numeric", minute: "2-digit" }).format(new Date(next.t))}` : null };
    }
    const best = focus.best, bw = best?.cond.wind ? assessWind(s, best.cond.wind) : null;
    const buoyId = s.buoys.find((id) => buoys.some((b) => b.id === id)) ?? null;
    const BREAK: Record<string, string> = { beach: "Beach break", reef: "Reef", point: "Point break", jetty: "Jetty", rivermouth: "River mouth", slab: "Slab" };
    return {
      id: s.id, name: s.name.split(" (")[0], lat: s.location.lat, lon: s.location.lon, stage: placeStage ?? "peek", cam: placeCam,
      kicker: `${BREAK[s.break_type] ?? "Break"} · ${s.area ?? s.state}`,
      facts: [`Faces ${compass(s.facing_deg)}`, `Likes ${s.tide.preferred.join("/")} tide`, `Offshore ${compass(s.wind.offshore_deg)}`],
      now: curHour ? { range: faceRangeLabel(focus.points.find(p => Date.parse(p.valid_time) === curHour.t)?.result.faceRange, unit), time: `${cap(dayName)} ${hourWord(curHour.t)}`.trim(), size: flat ? "Flat" : heightNumber(curHour.faceFt, unit), unit: flat ? "" : unit, faceFt: curHour.faceFt,
        tier: curHour.tier, rating: TIER_WORD[curHour.tier], swell: curHour.tp != null && curHour.dp != null ? `${curHour.tp.toFixed(0)} s ${compass(curHour.dp)} swell` : "",
        wind: curHour.windKts != null && curHour.windFrom != null ? `${Math.round(curHour.windKts)} kt ${compass(curHour.windFrom)}${w === "unknown" ? "" : ` · ${w}`}` : null,
        windColor: curHour.windKts != null ? WIND_ALIGN[windKey] : null } : null,
      next: best ? `Best ${cap(dayName) || "window"} · ${hourWord(Date.parse(best.valid_time))} · ${faceLabel(best.result.face_ft, unit).replace(/^~/, "")}${best.cond.wind ? ` · ${compass(best.cond.wind.dir_from_deg)} wind${bw && bw.label !== "unknown" ? `, ${bw.label}` : ""}` : ""}` : null,
      tide: tideLine,
      water: water ? `${tempLabel(water.tempF, unit)} · buoy ${water.buoyId}` : null,
      buoy: buoyId ? buoys.find((b) => b.id === buoyId)?.label ?? null : null,
      days: days.map((d, i) => { const b = focusDays[i]; return { key: d.key, tag: d.name, ft: b ? b.result.face_ft : null, size: b ? (b.result.face_ft < 0.5 ? "flat" : heightNumber(b.result.face_ft, unit)) : "–", tier: b ? tierFor(b.result.score) : null, label: d.label, today: d.key === todayKey, active: i === dayIdx }; }),
      swellChart: placeStage === "panel" && curHour ? (
        <MapSwell spot={s} points={focus.points} time={curHour.t} unit={unit} onPickTime={pickTime}
          weekFrom={currentHour} groups={focus.grouped.filter(g => days.some(d => d.key === g.day))} />
      ) : null,
      page: `/spots/${s.id}` + (curHour ? "?at=" + curHour.t : ""),
      run: data.ww3 ? `GFS-Wave run ${forecastTime(data.ww3.index.cycle)}` : null,
    };
  }, [unified, placeStage, placeCam, selected, focus, days, dayIdx, activeTime, mapTime, curHour, tide, buoys, water, focusDays, unit, todayKey, data.ww3]);   // eslint-disable-line react-hooks/exhaustive-deps -- windAt and hourWord are stable helpers of this render
  // on a phone (the D layout) the full place panel closes back to the break's sheet, not to the week
  const phoneRef = useRef(false);
  const onPlace = useMemo(() => ({
    close: () => setPlaceStage((st) => (phoneRef.current && st === "panel" ? "peek" : null)),
    open: () => setPlaceStage("panel"),
    hours: () => { setPlaceStage(null); setDrawerTab(lastForecastTab.current); setDrawerPref(true); },
    charts: () => { setPlaceStage(null); setDrawerTab("charts"); setDrawerPref(true); },
    pickDay: (key: string) => { const i = days.findIndex((d) => d.key === key); if (i >= 0) { setDayPick(i); setActiveTime(null); } },
  }), [days]);
  // ---- the phone layout (components/d/DPhone.tsx; D · "A + C", Reed 2026-10-18): each face's answer in words, from the same
  // points as the pins, the place sheet and the drawer (lib/answers.ts), so the sheet never disagrees with the map ----
  const phone = usePhone() && !refMode;
  // the split view (Reed's pick, 2026-11-30): on a wide screen the Surf face is the map on the left and the forecast on a solid
  // panel on the right, under one top bar; the floating card, the pills, the place panels and the drawer step aside for it
  // SWITCHED OFF 2026-12-01 (Reed's card: "Go back to the floating view"): every width uses the floating view. Set SPLIT_VIEW
  // to true to bring the split layout back; its components are kept.
  const wide = useMedia("(min-width: 1100px)");
  const split = !unified && SPLIT_VIEW && wide && face === "surf" && !refMode;
  useEffect(() => { window.dispatchEvent(new Event("resize")); }, [split]);   // the map's box changed: MapLibre and the overlays re-measure
  useEffect(() => { phoneRef.current = phone; }, [phone]);
  const nowMs = data.checkedAt || openedAt;
  const dayKeys = useMemo(() => days.map((d) => d.key), [days]);
  const breaks = useMemo<BreakForecast[]>(() => (!phone ? [] : forecasts.map(({ spot, points, grouped }) => ({
    id: spot.id, name: spotTitle(spot.name), state: spot.state,
    hours: points.map((p): BreakHour => { const t = Date.parse(p.valid_time), w = p.cond.wind, d = p.result.dominant;
      return { t, ft: p.result.face_ft, tier: tierFor(p.result.score), score: p.result.score, windKts: w?.speed_kts ?? null, windLabel: w ? assessWind(spot, w).label : null,
        swellFt: d ? d.hs * M_TO_FT : null, tp: d?.tp ?? null, daylight: isDaylight(t, spot.location) }; }),
    bestOf: Object.fromEntries(grouped.map((g) => [g.day, Date.parse(g.best.valid_time)])),
  }))), [phone, forecasts]);
  const week = useMemo(() => (breaks.length && dayKeys.length ? surfWeek(breaks, dayKeys, nowMs) : null), [breaks, dayKeys, nowMs]);
  // the map lights the breaks at the best rating of the shown hour (none when the best is Poor): at the answer's hour, the answer's breaks
  const litIds = useMemo(() => {
    if (!phone || face !== "surf") return null;
    const top = Math.max(-1, ...spots.map((x) => TIER_RANK[x.tier]));
    return new Set(top > 0 ? spots.filter((x) => TIER_RANK[x.tier] === top).map((x) => x.id) : []);
  }, [phone, face, spots]);
  // a phone opens on the answer: the map at the week's best window with its breaks lit, unless a link or the viewer chose a time
  const [autoTimed, setAutoTimed] = useState(false);
  const answerT = week?.best?.t ?? null;
  if (!unified && !autoTimed && phone && face === "surf" && urlT == null && urlDay == null && activeTime == null && dayPick == null && answerT != null) {
    setAutoTimed(true);
    const i = days.findIndex((d) => d.key === dayKeyOf(answerT)); if (i >= 0) setDayPick(i);
    setActiveTime(answerT);
  }
  // Snow on a phone opens on the end of its run, also when the run arrives after the face did (not over a shared link's own hour)
  const [linkT] = useState(urlT);
  const [snowTimed, setSnowTimed] = useState<number | null>(null);
  if (phone && face === "snow" && snowSum && snowTimed !== snowSum.origin) {
    setSnowTimed(snowSum.origin);
    if (!fromFeed && (linkT == null || snowTimed !== null)) { const i = days.findIndex((d) => d.key === dayKeyOf(snowSum.runEnd)); if (i >= 0) setDayPick(i); setActiveTime(snowSum.runEnd); }
  }
  const num = (ft: number) => heightNumber(ft, unit);
  const span = (lo: number, hi: number) => (num(lo) === num(hi) ? num(hi) : `${num(lo)}–${num(hi)}`);
  const when = (t: number) => `${dayKeyOf(t) === todayKey ? "Today" : weekdayWord(t)} ${hourWord(t)}`;
  const selDay = mapTime ? dayKeyOf(mapTime) : null;
  const stripLabel = (key: string, i: number) => (key === todayKey ? "TODAY" : (days[i]?.name ?? "").toUpperCase());
  const dSurf = useMemo<DSurf | null>(() => {
    if (!phone || !week) return null;
    const b = week.best;
    const strip: DStripDay[] = week.days.map((d, i) => {
      if (d.day === todayKey && d.t == null) {   // today, after its last daylight hour: the cell is now
        const n = surfNow(breaks, nowMs);
        return { key: d.day, label: "NOW", value: n ? num(n.hi) : null, tier: n?.tier ?? null, bar: stripBar(n?.hi ?? null), t: roundHour(nowMs), on: selDay === d.day,
          aria: n ? `Now: up to ${num(n.hi)} ${unit}, ${TIER_WORD[n.tier]}` : "Now" };
      }
      const name = days[i]?.label ?? d.day;
      return { key: d.day, label: stripLabel(d.day, i), value: d.ft != null ? num(d.ft) : null, tier: d.tier, bar: stripBar(d.ft), t: d.t, on: selDay === d.day,
        aria: d.tier && d.ft != null && d.t != null ? `${name}: best ${num(d.ft)} ${unit}, ${TIER_WORD[d.tier]}, ${hourWord(d.t)}` : `${name}: no forecast` };
    });
    return {
      title: !b ? "No forecast yet" : "Best surf this week",
      answer: b ? { good: b.tier === "green", when: when(b.t), tier: b.tier, line: [windWords(b.wind), whereWords(b)].filter(Boolean).join(" · "), value: span(b.ftLo, b.ftHi), unit,
        aria: `${when(b.t)}, ${TIER_WORD[b.tier]}, ${span(b.ftLo, b.ftHi)} ${unit} ${whereWords(b)}. Opens ${b.breaks[0].name}` } : null,
      also: week.also ? { text: `${when(week.also.t)} · ${span(week.also.ftLo, week.also.ftHi)} ${unit} ${whereShort(week.also)}`, t: week.also.t } : null,
      days: strip,
    };
  }, [phone, week, breaks, nowMs, selDay, days, unit, todayKey]);   // eslint-disable-line react-hooks/exhaustive-deps -- the formatters are this render's
  const dBreak = useMemo<DBreak | null>(() => {
    if (!phone || !place || placeStage !== "peek") return null;
    const bf = breaks.find((x) => x.id === place.id); if (!bf) return null;
    const wk = surfWeek([bf], dayKeys, nowMs), b = wk.best;
    const tAt = mapTime ? Date.parse(mapTime) : null;
    const h = tAt != null ? bf.hours.reduce<BreakHour | null>((m, x) => (!m || Math.abs(x.t - tAt) < Math.abs(m.t - tAt) ? x : m), null) : null;
    const tiles: DBreak["tiles"] = [];
    if (h?.swellFt != null) tiles.push({ k: "SWELL", big: heightLabel(h.swellFt, unit), small: h.tp != null ? `every ${Math.round(h.tp)} s` : null });
    if (curHour?.windKts != null) { const w = windAt(curHour); tiles.push({ k: "WIND", big: `${Math.round(curHour.windKts)} kt`, small: w !== "unknown" ? w : curHour.windFrom != null ? `from ${compass(curHour.windFrom)}` : null }); }
    if (place.tide) { const [ht, dir] = place.tide.line.split(" · "); tiles.push({ k: "TIDE", big: dir ? dir.charAt(0).toUpperCase() + dir.slice(1) : ht, small: place.tide.next }); }
    return {
      id: place.id, name: place.name, area: place.kicker.split(" · ").slice(1).join(" · ") || place.kicker, starred: stars.includes(place.id), cams: camCount.get(place.id) ?? 0,
      best: b ? { value: num(b.ftHi), unit, tier: b.tier, when: when(b.t), wind: windWords(b.wind), t: b.t } : null,
      tiles,
      days: wk.days.map((d, i) => ({ key: d.day, label: stripLabel(d.day, i), value: d.ft != null ? num(d.ft) : null, tier: d.tier, bar: stripBar(d.ft), t: d.t, on: selDay === d.day,
        aria: d.tier && d.ft != null ? `${days[i]?.label ?? d.day}: best ${num(d.ft)} ${unit}, ${TIER_WORD[d.tier]}` : `${days[i]?.label ?? d.day}: no forecast` })),
      water: place.water ? `Water ${place.water}` : null,
      report: (() => { const f = forecasts.find((x) => x.spot.id === place.id); return f ? <BreakReport spot={f.spot} points={f.points} tide={data.tides[f.spot.tide.station_id] ?? null} second={second}
        t={tAt} from={nowMs} onPickTime={pickTime} unit={unit} water={place.water ?? null} /> : null; })(),
    };
  }, [phone, place, placeStage, breaks, dayKeys, nowMs, mapTime, curHour, stars, camCount, selDay, days, unit, forecasts, second, data.tides]);   // eslint-disable-line react-hooks/exhaustive-deps -- the formatters are this render's
  const dSnow = useMemo<DSnow | null>(() => {
    if (!phone || !snowSum) return null;
    if (ground) return { headline: "Estimated snow depth", lead: null, days: null };
    const through = snowEndWord(snowSum.runEnd, snowSum.origin);
    const w = snowWords(snowSum.ranges, through);
    const inch = (v: number) => (v >= 1 ? String(Math.round(v)) : "<1");
    // Use the same New England ranges for the headline and the day strip.
    const best = w.wet[0];
    const lead = best ? { label: "New England high", name: best.top,
      where: `Summit by ${through}`, value: inch(best.inches) } : null;
    const ne = Object.keys(NE_RANGES);
    const daysNE: DStripDay[] | null = w.wet.length ? snowSum.days.map((d) => {
      const best = ne.map((k) => d.regions[k]).filter((r): r is { inches: number; top: string | null } => !!r).sort((a, b2) => b2.inches - a.inches)[0];
      const v = best?.inches ?? 0, wet = v >= 0.1;
      return { key: d.key, label: d.key === todayKey ? "TODAY" : d.name, value: wet ? inch(v) : null, tier: null, color: "#91edff", bar: stripBar(wet ? v : null), t: d.t, on: selDay === d.key,
        aria: wet ? `${d.name}: ${inch(v)} in${best?.top ? ` at ${best.top}` : ""}` : `${d.name}: no new snow` };
    }) : null;
    return { headline: lead ? "Regional snowfall" : w.headline, lead, days: daysNE };
  }, [phone, snowSum, selDay, todayKey, ground]);
  const dWeather = useMemo(() => (!phone ? null : { wind: coastWindWords(spots.map((x) => { const sp = REGION_SPOTS.find((r) => r.id === x.id);
    return { kts: x.windKts, from: x.windFrom, label: sp && x.windKts != null && x.windFrom != null ? assessWind(sp, { speed_kts: x.windKts, dir_from_deg: x.windFrom }).label : null }; })) }), [phone, spots]);
  // the time chip's words: the shown hour on Surf and Weather ("Thu 22 · 5 PM", "Now · 1 AM"), the snow run's reach on Snow
  const chipText = radarLabel ?? (ground ? "Snow depth · estimate"
    : !phone ? null
    : face === "snow" ? (snowSum ? `New snow by ${snowEndWord(Math.min(snowSum.runEnd, Math.max(snowSum.origin, mapTime ? Date.parse(mapTime) : snowSum.runEnd)), snowSum.origin)}` : "Snow")
    : mapTime ? (Math.abs(Date.parse(mapTime) - nowMs) < 45 * 60_000 ? `Now · ${hourWord(Date.parse(mapTime))}` : `${parts(mapTime).wd} ${parts(mapTime).day} · ${hourWord(Date.parse(mapTime))}`)
    : null);
  const mapPlace = places.find(p => p.id === (face === "surf" ? selected : face === "snow" ? mountainId : mountainId ?? selected));
  const [reading, setReading] = useState<{ id: string; time: string; face: Face; value: string } | null>(null);
  const localValue = ground ? "Snow depth" : reading && reading.face === face && reading.id === mapPlace?.id && reading.time === mapTime ? reading.value : "";
  const feedPlace = face === "surf" ? selected ?? focusId
    : face === "snow" ? mountainId ?? stars.find(id => !REGION_SPOTS.some(s => s.id === id)) ?? "cannon-mountain-nh"
    : mountainId ?? selected ?? focusId;
  const feedTime = activeTime ?? (mapTime ? Date.parse(mapTime) : null);
  const feedHref = feedPlace ? "/?place="+encodeURIComponent(feedPlace)+"&mode="+face+(feedTime ? "&at="+feedTime : "") : "/";
  const dModel: DModel | null = !phone ? null : {
    local: face !== "surf" && mapPlace ? {name:mapPlace.name,value:localValue,href:feedHref} : undefined,
    compact: face === "surf" && selected && focus?.spot.id === selected
      ? { title: mapPlace?.name ?? spotTitle(focus.spot.name), value: curHour ? faceLabel(curHour.faceFt, unit).replace("~","") : "Surf" }
      : { title: mapPlace?.name ?? (face === "snow" ? "Mountain snow" : face === "weather" ? "Regional weather" : "Surf forecast"),
          value: localValue || (mapTime ? hourWord(Date.parse(mapTime)) : "") },
    face, surf: dSurf, brk: dBreak, snow: dSnow, weather: dWeather, away: drawerOpen || placeStage === "panel",
    missing: data.loading ? null : data.error ?? (data.ww3 ? null : "The latest forecast isn’t available yet. This page checks again on its own."),
    h: {
      onFace: pickFace, onPickTime: pickTime,
      onAnswer: () => { const b = week?.best; if (!b) return; pickTime(b.t); go(b.breaks[0].id); },
      onPlaces: () => {},   // OverviewScreen's Places sheet
      onBack: () => { setPlaceStage(null); setSelected(null); window.dispatchEvent(new Event("nesurf-fit-coast")); },
      onStar, onCams: openCams, onHours: onPlace.hours, onCharts: onPlace.charts, onShare: share, onMore: onPlace.open,
      onMountains: () => window.dispatchEvent(new Event("nesurf-open-mountains")),
    },
  };

  const model: ScreenModel = {
    dateLabel: days[dayIdx]?.label ?? "",
    days: (days.length ? days : Array.from({ length: 7 }, (_, i) => ({ key: String(i), name: "", label: "" }))).map((d, i) => { const b = focusDays[i];
      return { name: d.name, filled: i <= dayIdx, active: i === dayIdx, range: b ? faceLabel(b.result.face_ft, unit) : "—", ft: b ? b.result.face_ft : null,
        tp: b?.result.dominant?.tp ?? null, dp: b?.result.dominant?.dp ?? null, rating: b ? TIER_WORD[tierFor(b.result.score)] : "",
        meta: b?.result.dominant ? `${b.result.dominant.tp.toFixed(0)} s ${compass(b.result.dominant.dp)} swell` : "" /* swell period + direction (was: the wind's direction) */, tierColor: b ? TIER[tierFor(b.result.score)] : "#2c3f49" }; }),
    spot: focus ? { name: focus.spot.name.split(" (")[0], size: curHour ? faceLabel(curHour.faceFt, unit) : "—", faceFt: curHour?.faceFt ?? null,
      meta: curHour?.tp != null && curHour.dp != null ? `${curHour.tp.toFixed(0)} s ${compass(curHour.dp)} swell` : "", tierColor: curHour ? TIER[curHour.tier] : "#2c3f49",
      rating: curHour ? TIER_WORD[curHour.tier] : "", time: curHour ? hourWord(curHour.t) : "", starred, cams: focusCams, now: nowLines } : undefined,
    selectedIndex: dayIdx,
    callouts: [],   // callouts are anchored to pins by the map layer
    hotspot: hot && hot.best
      ? { rating: TIER_WORD[hotTier], ratingColor: TIER[hotTier], pinColor: TIER[hotTier],
          line1: `${spotTitle(hot.spot.name)}: ${faceLabel(hot.best.result.face_ft, unit)}${hot.best.result.dominant ? ` @ ${hot.best.result.dominant.tp.toFixed(0)}s` : ""}`,
          line2: `Best window · ${forecastTime(hot.best.valid_time)} · ` + (hot.best.cond.wind ? `${compass(hot.best.cond.wind.dir_from_deg)} wind · ${windWord}` : "wind unavailable") }
      : { rating: "—", ratingColor: "#9c9ea1", pinColor: "#9c9ea1", line1: data.error ?? (data.loading ? "Loading forecast" : "No forecast available"), line2: "" },
  };


  // swell chart colours: one choice recolours the map's swell chart and the top widget together (?palette=, else the last pick)
  const pickPalette = (id: string) => { platform.preferences.set("ne-surf-palette", id); try { const u = new URL(window.location.href); u.searchParams.set("palette", id); window.history.replaceState(null, "", u); } catch { /* convenience only */ } window.dispatchEvent(new Event("ne-surf-palette")); };
  // the selected time, in the top widget; it opens the forecast data details (labelled rows, the model notes folded away)
  // and the high-contrast switch. The pill turns amber when the forecast cannot be read or its run is late (useForecastData's
  // stale: the run over 18 h old, or published over 12 h ago, where a new one comes every 6 h); a run's ordinary age lives in
  // the details (Model run, Updated), never as a warning on the map
  const refresh = data.refreshStatus;
  const late = !data.loading && !data.error && data.stale && !!data.ww3;
  // what the spot numbers are made of: GFS-Wave alone or blended 50/50 with ECMWF (at the shown hour, credited whenever any height
  // is blended), and which buoys' fading correction these heights carry
  const ecmwfRun = data.ecmwf ? forecastTime(data.ecmwf.cycle) : null;
  const status = refMode ? undefined : <div style={{display:"flex",alignItems:"center",gap:6,minWidth:0}}>
    {phone && <Link prefetch={false} className="map-home" href={feedHref}><Glyph name="back" size={18} stroke={2} /> Back to feed</Link>}
    <details className="nesurf-status" style={phone?{position:"static"}:undefined} data-alert={data.error || late ? true : undefined}>
    <summary><span>{data.error ?? chipText ?? (mapTime ? forecastTime(mapTime) : data.loading ? "Loading forecast" : "No forecast available")}</span></summary>
    <div className="nesurf-status-pop nesurf-glass">
      <div className="nesurf-status-title">Forecast data</div>
      <dl className="nesurf-status-grid">
        <dt>Model run</dt><dd>{data.ww3 ? forecastTime(data.ww3.index.cycle) : "Unavailable"}{late && " · late: newer runs have not arrived"}</dd>
        <dt>Spot heights</dt><dd>{blended ? <>{radarPoint && !radarPoint.cond.blend ? "GFS-Wave only this hour" : "GFS-Wave + ECMWF"} (ECMWF run {ecmwfRun})
          <EcmwfCredit style={{ display: "block", fontSize: 11, fontWeight: 500 }} linkStyle={{ color: "#9fd3e6" }} /></> : "GFS-Wave only"}</dd>
        <dt>Buoy correction</dt><dd>{liveTaper.length ? `On at ${liveTaper.length} buoy${liveTaper.length === 1 ? "" : "s"} · fades out by 48 h` : "Off"}</dd>
        <dt>Wind</dt><dd>{hrrrStep ? "HRRR" : ww3Step ? "GFS" : "Unavailable"}{(hrrrStep ?? ww3Step) ? ` · ${forecastTime((hrrrStep ?? ww3Step)!.valid_time)}` : ""}</dd>
        <dt>Swell field</dt><dd>{wavefield ? forecastTime(wavefield.step.valid_time) : wfAbsent ? "Offshore field only" : "Waiting for matching model data"}</dd>
        {refresh && <><dt>Last success</dt><dd>{refresh.last_success ? forecastTime(refresh.last_success) : "Unknown"}{refresh.state === "error" ? " · previous run kept" : refresh.state === "checking" ? " · checking" : ""}</dd></>}
      </dl>
      <details className="nesurf-status-about">
        <summary>About this model</summary>
        <p>Every rating and height is an estimate from the models, not checked against the beach by a forecaster. A regional nearshore approximation driven by one uniform offshore swell, not a full spectral coastal model. Offshore depths come from the coarser regional Coastal Relief Model. Crest width and colour show the modelled swell height, not surf face height.</p>
        <p>The day bars and the hotspot card show each day&apos;s best window; the pins, radar and forecast drawer follow the selected hour.</p>
        <p>Spot wave heights average NOAA GFS-Wave and ECMWF WAM 9 km (Open-Meteo, CC BY 4.0; modified: blended 50/50) wherever ECMWF has a value; periods, directions and the map stay GFS-Wave. Where a spot&apos;s first-listed buoy passed a held-out test on the same kind of heights (blended, or GFS-Wave alone), that buoy&apos;s recent error corrects the spot&apos;s heights of that kind at full strength to 12 h, fading to none by 48 h.</p>
        {/* which build this phone runs (next.config.ts): it moves itself onto a new one (components/app/AppShell.tsx) */}
        <p>Publication {data.revision.slice(0, 12)} · App {process.env.NEXT_PUBLIC_BUILD_ID}</p>
      </details>
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
        <span role="group" aria-label="Height unit" style={{ display: "inline-flex", gap: 4 }}>
          {(["ft", "m"] as const).map((u) => <button key={u} type="button" className="nesurf-glass-btn" aria-pressed={unit === u} onClick={() => setUnit(u)} style={{ padding: "0 12px", height: 30 }}>{u === "ft" ? "Feet" : "Metres"}</button>)}
        </span>
        <button type="button" className="nesurf-glass-btn" aria-pressed={theme === "contrast"} onClick={() => { platform.preferences.set("ne-surf-theme", theme === "contrast" ? "standard" : "contrast"); window.dispatchEvent(new Event("ne-surf-theme")); }} style={{ height: 30 }}>High contrast</button>
      </div>
    </div>
  </details></div>;
  // the data details close on a click anywhere else (one popover at a time)
  useEffect(() => {
    const off = (e: PointerEvent) => { document.querySelectorAll<HTMLDetailsElement>("details.nesurf-status[open]").forEach((d) => { if (!d.contains(e.target as Node)) d.open = false; }); };
    document.addEventListener("pointerdown", off);
    return () => document.removeEventListener("pointerdown", off);
  }, []);

  const chartsNode = focus ? <>
            <ChartPanel variant="drawer" title="Swell radar"><PolarRadar trains={radarPoint?.cond.trains ?? []} facingDeg={focus.spot.facing_deg} window={focus.spot.swell.window} title="Swell radar" sub={`${shortName(focus.spot.name)}${mapTime ? ` · ${hourWord(Date.parse(mapTime))}` : ""}`} /></ChartPanel>
            <ChartPanel variant="drawer" title="Swell spectra"><SpectraGraph now={data.checkedAt || openedAt} buoy={nearestBuoy} trains={radarPoint?.cond.trains ?? []} spotName={shortName(focus.spot.name)} hourLabel={mapTime ? hourWord(Date.parse(mapTime)) : ""} /></ChartPanel>
            <div style={{ borderRadius: 14, padding: "10px 10px 8px", display: "flex", flexDirection: "column", gap: 6, background: "linear-gradient(180deg, rgba(255,255,255,.05) 0%, rgba(255,255,255,.015) 100%)", border: "1px solid rgba(255,255,255,.09)", boxShadow: "inset 0 1px 0 rgba(255,255,255,.08)" }}><Legend /></div>
          </> : null;
  useEffect(() => {
    if (!unified || !toast) return;
    const id = window.setTimeout(() => setToast(null), 3200);
    return () => window.clearTimeout(id);
  }, [toast, unified]);
  const explorer: ExplorerNav | undefined = unified ? {
    places, stars, feedHref, toast: toast?.text, stale: !data.loading && (data.stale || !!data.error),
    select: (p) => {
      if (p.spot) { go(p.id); return; }
      if (!p.mountain) return;
      setDrawerPref(false);
      setPlaceStage(null);
      setMountainId(p.id);
      lastMountain.current = p.id;
    },
  } : undefined;
  const liveMap = <MapBoundary><MarineMap explorer={explorer} onRadarLabel={setRadarLabel} snowView={snowView} setSnowView={setSnowView} onFace={pickFace} readingPlace={mapPlace} onReading={setReading} snowTarget={mountainId} onMountainFocus={setMountainId} palette={palette} face={face} clockTime={mapTime} swellRange={swellRange} onPickTime={pickClock} place={split || face !== "surf" ? null : place} onPlace={onPlace} onOpenPlace={openPlace} onSnowSummary={setSnowSum} forecastTime={ww3Step?.valid_time??mapTime} forecastBase={data.base} forecastCycle={data.ww3?.index.cycle??null} spots={spots} buoys={buoys} wind={wind} windSea={windWaves} swell={swell} waves={regionalWaves} wavefield={wavefield} ribbon={ribbon} onHover={unified ? ignoreHover : setHover} selectedId={selected} featuredId={focus?.spot.id ?? null} onSelect={(id) => id ? go(id) : !unified && setSelected(null)} flyTo={flyTo} drawerOpen={!split && drawerOpen} onOverview={() => { setDrawerPref(false); setSelected(null); setFlyTo(null); }} unit={unit} here={here} onNearMe={locate} openCamsFor={urlCams} phoneD={unified || phone} litIds={litIds} onPalette={pickPalette} /></MapBoundary>;
  const details = !refMode && !split && <ForecastDrawer open={drawerOpen} onClose={() => setDrawerPref(false)} spotName={focus ? spotTitle(focus.spot.name) : "—"} tier={radarPoint ? tierFor(radarPoint.result.score) : "poor"} score={radarPoint ? Math.round(radarPoint.result.score) : null} dayLabel={days[dayIdx]?.label ?? ""}
          hours={hours} tide={tide} activeTime={activeTime} onPickTime={setActiveTime} days={dayRows} onPickDay={(i) => { setDayIdx(i); setActiveTime(null); }} windAt={windAt} defaultTime={mapTime ? Date.parse(mapTime) : null}
          tab={drawerTab} onTab={onTab} unit={unit} starred={starred} onStar={onStar} onShare={share} cams={focusCams} onCams={openCams}
          report={!phone && focus ? <BreakReport spot={focus.spot} points={focus.points} tide={data.tides[focus.spot.tide.station_id] ?? null} second={second}
            t={activeTime ?? (mapTime ? Date.parse(mapTime) : null)} from={data.checkedAt || openedAt} onPickTime={pickTime} unit={unit} water={water ? tempLabel(water.tempF, unit) : null} /> : null}
          swellChart={phone && curHour && focus ? <MapSwell spot={focus.spot} points={focus.points} time={curHour.t} unit={unit} onPickTime={setActiveTime} /> : null}
          charts={chartsNode} />;
  if (unified) return <main className="map-viewport map-explorer" data-theme={theme}>
    {liveMap}
    {drawerOpen && details}
  </main>;
  return (
    <main className="map-viewport" data-theme={theme}>
      <div className={split ? "sv sv-frame" : undefined} style={split ? undefined : { position: "absolute", inset: 0 }}>
        {split && <SplitTopBar key="top" face={face} onFace={pickFace} placesOpen={placesOpen} onPlaces={() => setPlacesOpen((v) => !v)} status={status} />}
        <div key="map" className={split ? "sv-mapcol" : undefined} style={split ? undefined : { position: "absolute", inset: 0 }}>
      <OverviewScreen localPlace={mapPlace && face !== "surf" ? { name: mapPlace.name, value: localValue, mountainId: mapPlace.mountain?.id } : undefined} feedHref={feedHref} palette={palette} onPalette={pickPalette} face={face} onFace={pickFace} placeOpen={placeOpen} snowCard={face === "snow" && snowSum && !refMode ? { ground, summary: snowSum, activeKey: mapTime ? nyDayKey(Date.parse(mapTime)) : null, onPick: pickClock } : null} collapsibleDock={!refMode} m={refMode ? REFERENCE_MODEL : model} timeline={face === "surf" ? timeline : null} spotList={face === "weather" ? null : spotList} status={split ? undefined : status} split={split} splitPlaces={placesOpen} loading={!refMode && (data.loading || stepLoading)}
        forecastOpen={forecastOpen} chartsOpen={chartsOpen} toast={toast} hints={!refMode && !split && !fromFeed} d={dModel}
        h={{ onPrev: () => { setDayIdx(Math.max(0, dayIdx - 1)); setActiveTime(null); }, onNext: () => { setDayIdx(Math.min(days.length - 1, dayIdx + 1)); setActiveTime(null); }, onPickDay: (i) => { setDayIdx(i); setActiveTime(null); },
             onForecast, onCharts, onWeek: () => setDrawerPref(false), onStar, onCams: openCams, onHotspot: () => hot && go(hot.spot.id) }}
        map={liveMap}
        dockExtras={null}>
        {/* L4 hover tooltip (React) */}
        {hover && !refMode && (
          <div style={{ position: "absolute", left: Math.min(hover.x + 14, (typeof window !== "undefined" ? window.innerWidth : 390) - 236), top: Math.min(hover.y + 14, (typeof window !== "undefined" ? window.innerHeight : 844) - 140), zIndex: 9, width: 220, borderRadius: 8, background: "rgba(14,32,41,.95)", boxShadow: "0 4px 14px rgba(0,0,0,.4)", padding: "8px 10px", pointerEvents: "none", fontFamily: "'Barlow', system-ui, sans-serif" }}>
            {hover.kind === "buoy" ? <div style={{ fontSize: 12, color: "#e8eef2" }}><b style={{ color: hover.buoy.ok ? "#41c776" : "#9c9ea1" }}>{hover.buoy.ok ? "RECENT" : "UNAVAILABLE"}</b> · {hover.buoy.label}</div> : <>
              <div style={{ fontSize: 12, fontWeight: 700, letterSpacing: ".04em", textTransform: "uppercase", color: TIER[hover.spot.tier] }}>{hover.spot.name}</div>
              <div style={{ fontSize: 12, marginTop: 2, color: "#e8eef2" }}>Waves <b>{faceLabel(hover.spot.face_ft, unit)}</b>{hover.spot.tp !== null ? <> @ <b>{hover.spot.tp.toFixed(0)} s</b> from {compass(hover.spot.dp!)}</> : null}</div>
              <div style={{ fontSize: 12, color: "#e8eef2" }}>Wind {hover.spot.windKts !== null ? <><b>{Math.round(hover.spot.windKts)} kt</b> from {compass(hover.spot.windFrom!)}</> : "n/a"}{hover.ribbonAngle !== null ? <> · {Math.round(hover.ribbonAngle)}° off the beach · <span style={{ color: WIND_ALIGN[hover.ribbonTier as keyof typeof WIND_ALIGN] }}>{hover.ribbonTier}</span></> : null}</div>
              <div style={{ fontSize: 12, color: "#b8c7d1" }}>Score {hover.spot.score} · {TIER_WORD[hover.spot.tier]}</div></>}
          </div>)}
        {details}
      </OverviewScreen>
        </div>
        {split && <SplitPanel key="panel" name={focus ? spotTitle(focus.spot.name) : "Surf"} spot={focus?.spot ?? null} points={focus?.points ?? []} tide={focus ? data.tides[focus.spot.tide.station_id] ?? null : null} second={second}
          t={activeTime ?? (mapTime ? Date.parse(mapTime) : null)} from={data.checkedAt || openedAt} onPickTime={pickTime} unit={unit} loading={data.loading}
          water={water ? `${tempLabel(water.tempF, unit)} · buoy ${water.buoyId}` : null} starred={starred} onStar={onStar} cams={focusCams} onCams={openCams} onShare={share} charts={chartsNode} />}
      </div>
    </main>
  );
}

export default function Page({ data }: { data: LoadedData }) { return <Suspense fallback={null}><PageInner data={data} /></Suspense>; }
