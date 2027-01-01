"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams, useRouter } from "next/navigation";
import { isRideLaunch } from "@/lib/rideLink";
import { mountainTitle } from "@/lib/mountainLabel";
import { surfInputsPending } from "@/lib/surfValidity";
import type { LoadedData } from "@/lib/useForecastData";
import { forecastFor, usesEcmwf } from "@/lib/forecast";
import { swellEnergy } from "@/lib/swellEnergy";
import { heightLabel } from "@/lib/display";
import { useUnit } from "@/lib/units";
import { useStars } from "@/lib/stars";
import { useLiveBuoys, kmBetween } from "@/lib/useLiveBuoys";
import {
  adjacentStop,
  clockStart,
  fieldCursor,
  restoreAnchor,
  fieldStops,
  fieldPeriod,
  fieldUrl,
  inspectTime,
  intervalSnow,
  readFieldLink,
  sourceIntervals,
  ZONE,
  duration,
  type Level,
  type FieldView,
  type Span,
} from "@/lib/fieldClock";
import LogoMark from "../brand/LogoMark";
import Icon from "../feed/Icon";
import { useDock } from "../feed/ForecastFrame";
import { coast, type Place } from "../feed/model";
import { usePlaces, useSnowPoints } from "../feed/useLocalData";
import { useMapViews } from "../map/useMapViews";
import { type Atlas, type Relief, type Terrain } from "./assets";
import { type Detail } from "./fetchField";
import { useField } from "./useField";
import {
  seaRequest,
  singleRequest,
  snowRequest,
  weatherRaster,
  sampleWeather,
  type Weather,
  type Raster,
} from "./grids";
import { type Tag, type Hit } from "./graphics";
import { clamp, defaultLayer, initial, FT, layers, names, type Paint } from "./layers";
import {
  H,
  phase,
  clock,
  cycle,
  daysAndBars,
  lineAt,
  lineFrame,
  readingLabel,
  elevationText,
  surfQty,
  snowQty,
} from "./series";
import Stage from "./Stage";
import Timeline from "./Timeline";
import { Layers, Pick, Sheet, type Panel } from "./Controls";
import { Details, Receipt, Sensors, reading, type TelemetryProps } from "./Telemetry";
import "../feed/feed.css";
import "./field.css";

const defaultBreak = "rye-rocks-nh",
  defaultMountain = "cannon-mountain-nh";
const presets: FieldView[] = ["map", "terrain", "storm"];
const levels = [0, 1, 2] as const;
const clean = (p: Place) =>
  p.name.replace(/ Ski Area| Ski Resort| Mountain Resort| Mountain(?!s)| Resort|\s+\(.+\)$/g, "");
const controls = (surf: boolean, view: FieldView): Paint => ({
  ...initial,
  layer: defaultLayer(surf, view),
  alpha: 0.92,
  threshold: 0,
  plane: surf ? "off" : "line",
  lift: surf ? 24 : view === "terrain" ? 1 : 1.15,
  ...(!surf && view === "terrain" && { lines: false, plane: "off" as const, winds: false }),
  selectedTrail: "",
});
const cycleOf = (s: string | undefined) => (s ? cycle(s) : "Sources");
type Ready = {
  needSurf: () => void;
  data: LoadedData;
  places: Place[];
  first: Place;
  link: ReturnType<typeof readFieldLink>;
  missing: boolean;
};

export default function FieldConsole({ data, needSurf }: { data: LoadedData; needSurf: () => void }) {
  const params = useSearchParams();
  const [link] = useState(() => ({
    ...readFieldLink(params),
    face: params.get("face"),
    inland: params.has("m") || params.has("snow"),
  }));
  const { places, mountains } = usePlaces(true);
  const saved = useStars();
  const surf =
    link.face === "surf" ||
    !!coast.find((p) => p.id === link.id) ||
    (!link.inland && !link.face && link.view !== "storm" && !link.id);
  const requested = places.find((p) => p.id === link.id);
  const first =
    requested ??
    places.find((p) => p.id === saved.find((id) => coast.some((b) => b.id === id) === surf)) ??
    places.find((p) => p.id === (surf ? defaultBreak : defaultMountain));
  if (!first || (!surf && !mountains))
    return (
      <div className="map-viewport f-wait" role="status">
        <LogoMark size={36} />
        {mountains?.length === 0 ? "Mountain index unavailable" : "Opening mountain forecasts…"}
        <Link href="/">Back to feed</Link>
      </div>
    );
  return (
    <Console
      needSurf={needSurf}
      data={data}
      first={first}
      places={places}
      link={link}
      missing={!!link.id && !requested}
    />
  );
}

function Console({ data, first, places, link, missing, needSurf }: Ready) {
  const router = useRouter();
  const [place, setPlace] = useState(first);
  const { spot, mountain, id } = place;
  const surf = !!spot,
    face = surf ? "surf" : "snow";
  useEffect(() => {
    if (surf) needSurf();
  }, [surf, needSurf]);
  const { view: pref, change: remember } = useMapViews(face);
  const query = useSearchParams();
  const [view, setView] = useState<FieldView>(() =>
    link.view === "map" && pref.tilted && !query.has("view") ? "terrain" : link.view,
  );
  // A profile or shared challenge can open a specific virtual line once.
  // Capture before the forecast clock refreshes its share URL.
  const launchRide = useRef(!surf && view === "terrain" && !missing ? query.get("ride") : null);
  const [paint, setPaint] = useState(() => controls(surf, view));
  // Keep Alpine's clear opening view independent of regional and storm overlays.
  const snowPaint = useRef<{ relief?: Paint; regional?: Paint }>({});
  const [span, setSpan] = useState(link.span);
  const [level, setLevel] = useState(link.level);
  const [cursor, setCursor] = useState<number | null>(link.at);
  const [preset, setPreset] = useState(0);
  const [speed, setSpeed] = useState(1);
  const [playing, play] = useState(false);
  const [retry, attempt] = useState(0);
  const [checkRun, checkPublication] = useState("");
  const [panel, show] = useState<Panel | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [detailReq, requestDetail] = useState<Detail | null>(null);
  const [last, lastPlace] = useState<{ surf?: Place; snow?: Place }>({});
  const [picked, markPicked] = useState(false);
  const unit = useUnit(),
    saved = useStars();
  const three = view === "terrain",
    storm = view === "storm",
    layer = paint.layer;
  const coastWeather = ["type", "ice", "wind", "pressure"].includes(layer);
  const needsGfs = storm || coastWeather || !surf;
  const { snow, index, indexUrl, expired, failed, checked } = useSnowPoints(
    needsGfs || panel === "layers" || panel === "receipt",
    checkRun,
    retry,
  );
  const liveBuoys = useLiveBuoys(surf);
  const zone = mountain?.tz ?? ZONE;
  const local = useMemo(() => clock(zone), [zone]);
  const revision = surf
    ? (data.ww3 && (data.revision !== "unversioned" ? data.revision : data.ww3.index.cycle)) || undefined
    : snow?.run;
  const different =
    !!link.revision &&
    !!revision &&
    link.revision !== revision &&
    !(surf && link.revision === data.revision) &&
    id === first.id &&
    !picked;
  const startNow = clockStart(now, surf ? undefined : snow?.origin);
  const [pinned, pin] = useState<{ anchor: number; revision?: string | null } | null>(link);
  const origin = Date.parse((surf ? data.ww3?.index.steps[0]?.valid_time : snow?.origin) ?? "");
  const start = restoreAnchor(startNow, pinned?.anchor, origin, pinned?.revision, revision);
  const times = useMemo(() => fieldStops(start), [start]);
  const at = fieldCursor(cursor, start, surf);
  const period = useMemo(() => fieldPeriod(span, at, start, zone, snow), [span, at, start, zone, snow]);
  const intervals = useMemo(
    () => (!surf && snow && index ? sourceIntervals(index, snow, id, level) : []),
    [surf, snow, index, id, level],
  );
  const interval = useMemo(() => inspectTime(intervals, at), [intervals, at]);
  const rate = interval ? { ...interval, value: interval.rate } : null;
  const preparing = !!spot && surfInputsPending(data, spot.tide.station_id);
  const waves = useMemo(() => (spot && !preparing ? forecastFor(spot, data) : []), [spot, data, preparing]);
  const point = waves.find((p) => Date.parse(p.valid_time) === at);
  const wave = point?.result.available === false ? undefined : point;
  const energy = spot ? swellEnergy(spot, wave) : null;
  const train = energy?.sources.find((t) => t.kj > 0)?.train ?? null;
  const { days, bars, peak } = useMemo(
    () => daysAndBars(place, start, level, local, unit, snow, intervals, waves, zone),
    [place, start, level, local, unit, snow, intervals, waves, zone],
  );
  const elevations = snow?.points[id]?.z ?? (mountain ? [mountain.summit_m, mountain.mid_m, mountain.base_m] : []);
  const totals = levels.map((z) => intervalSnow(snow, id, z, period));
  const line = surf ? null : lineAt(index, snow, id, at);
  const stations = useMemo(
    () =>
      surf
        ? (liveBuoys?.stations ?? [])
            .filter((s) => {
              const stamp = Date.parse(s.latest?.t ?? "");
              return (
                s.status === "ok" &&
                s.latest?.hs_m != null &&
                Number.isFinite(s.lat + s.lon + s.latest.hs_m) &&
                s.latest.hs_m >= 0 &&
                stamp <= now &&
                now - stamp <= 3 * H
              );
            })
            .sort((a, b) => kmBetween(place, a) - kmBetween(place, b))
        : [],
    [surf, liveBuoys, now, place],
  );

  const quick = useField<Atlas>(three ? null : { kind: "atlas", preview: true }, retry);
  const terrain = useField<Terrain>(
    three ? { kind: "terrain", position: { id, lat: place.lat, lon: place.lon, facing: spot?.facing_deg } } : null,
    retry,
  );
  const detail = useField<Relief>(three ? null : detailReq, retry);
  const met = singleRequest(index, indexUrl ?? "", at, true);
  const ahead = playing ? adjacentStop(times, at, 1) : null;
  // A map left open can outlive its grid files. Recheck the publication
  // once per affected revision, then give an unchanged grid one more try.
  const fieldRetry = retry * 2 + Number(checked === index?.run);
  const atmospheric = useField<Weather>(
    needsGfs ? met : null,
    fieldRetry,
    needsGfs && ahead ? singleRequest(index, indexUrl ?? "", ahead, true) : null,
  );
  const weather = atmospheric.value;
  const lineReq = singleRequest(index, indexUrl ?? "", at, false);
  function requestAt(t: number) {
    if (three) return null;
    if (layer === "snow")
      return snowRequest(index, indexUrl ?? "", t === at ? period : fieldPeriod(span, t, start, zone, snow), false);
    if (layer === "rate") {
      const bounds = t === at ? interval : inspectTime(intervals, t);
      return snowRequest(index, indexUrl ?? "", bounds ? { ...bounds, partial: false } : null, true);
    }
    if (layer === "line") return t === at ? lineReq : singleRequest(index, indexUrl ?? "", t, false);
    return seaRequest(data.ww3?.index, data.base, t, layer);
  }
  const grid = requestAt(at);
  const overlay = useField<Raster>(grid, grid?.kind === "sea" ? retry : fieldRetry, ahead ? requestAt(ahead) : null);
  const lostGrid = (grid?.kind !== "sea" && overlay.failed) || atmospheric.failed;
  const recovering = !!index && lostGrid && checked !== index.run;
  if (recovering && checkRun !== index.run) checkPublication(index.run);
  const weatherField = useMemo(() => weatherRaster(weather, layer), [weather, layer]);
  const raster = overlay.value ?? weatherField;
  const tracks = index?.atmosphere?.tracks ?? [];
  // Keep the detailed atlas off the critical path. It can be several
  // times larger than the preview. Once enabled it stays through scrubs.
  const [refine, setRefine] = useState(false);
  const waiting = recovering || overlay.loading || atmospheric.loading || (surf ? preparing : !index && !failed);
  useEffect(() => {
    if (refine || three || quick.loading || waiting) return;
    const t = window.setTimeout(() => setRefine(true), 120);
    return () => window.clearTimeout(t);
  }, [refine, three, quick.loading, waiting]);
  const full = useField<Atlas>(three || !(refine || quick.failed) ? null : { kind: "atlas" }, retry);
  const atlas = {
    value: full.value ?? quick.value,
    loading: quick.loading || (quick.failed && full.loading),
    failed: quick.failed && full.failed,
  };
  const isBusy = atlas.loading || terrain.loading || waiting;
  const topoOnly = three || ["grade", "aspect", "depth"].includes(layer);
  const unavailable =
    atlas.failed || terrain.failed
      ? "Relief unavailable"
      : !recovering && (overlay.failed || (atmospheric.failed && coastWeather))
        ? "Field unavailable"
        : !surf && !snow && expired
          ? "Snow update delayed"
          : !surf && !snow && failed
            ? "Snow data unavailable"
            : !surf && !period && layer === "snow" && snow
              ? "Outside forecast window"
              : !isBusy && !topoOnly && !raster
                ? layers[layer].name + " unavailable"
                : "";
  const forecastTime = grid && grid.kind !== "snow" ? grid.step.time : coastWeather ? weather?.time : null;
  const stamp = forecastTime
    ? local.stamp(forecastTime)
    : layer === "rate" && rate
      ? readingLabel(rate, local)
      : !surf && period
        ? local.month(period.start) + " – " + local.month(period.end)
        : "";
  const primary = surf ? data.ww3?.index.cycle : index?.inputs.nbm.cycle;
  const notice =
    missing && !picked
      ? "Requested location unavailable. Showing " + place.name + "."
      : different
        ? "A newer forecast is loaded. Times use the current run."
        : cursor && at !== cursor
          ? cursor < start || cursor > start + duration
            ? "Selection outside coverage. Showing the nearest covered hour."
            : "Surf forecasts use the start of the selected hour."
          : !surf && failed && snow
            ? "Refresh delayed. Still within this run’s coverage."
            : !surf && snow?.points[id]?.flag === 255
              ? "Lower confidence · secondary coverage."
              : !surf && snow && !snow.points[id]?.flag
                ? "Snow model unavailable at this location."
                : "";

  const ranked = useMemo(
    () =>
      places
        .filter((p) => !!p.spot === surf)
        .map((p) => ({
          place: p,
          priority:
            (p.id === id ? 1e5 : 0) +
            (saved.includes(p.id) ? 1000 : 0) +
            (p.mountain?.curated ? 60 : 0) +
            (p.mountain?.kind === "ski" ? 12 : 0) +
            (p.mountain?.page ? 2 : 0) -
            (p.mountain?.minZoom ?? 0),
          distance: kmBetween(place, p),
        }))
        .sort((a, b) => b.priority - a.priority || a.distance - b.distance),
    [places, place, id, surf, saved],
  );
  const { values, blended } = useMemo(() => {
    const result = new Map<string, string>();
    // The visible forecast includes the timeline as well as nearby pin values.
    let credit = usesEcmwf(waves);
    for (const { place: p } of ranked) {
      if (p.spot) {
        const row = surfInputsPending(data, p.spot.tide.station_id) ? undefined : forecastFor(p.spot, data, at)[0];
        if (row?.cond.blend) credit = true;
        const text = surfQty(row, unit);
        result.set(p.id, text + (text === "Flat" || text === "—" ? "" : " " + unit));
      } else {
        // Every label compares the same exact interval, including across time zones.
        const amount = intervalSnow(snow, p.id, level, period);
        result.set(p.id, amount == null ? "—" : snowQty(amount, unit) + (unit === "m" ? " cm" : "″"));
      }
    }
    return { values: result, blended: credit };
  }, [ranked, data, at, unit, snow, level, period, waves]);
  const tags = useMemo(() => {
    const lineIdx = layer === "line" ? lineFrame(index, at) : -1;
    const out: Tag[] = ranked.map(({ place: p, priority }) => {
      let reading = values.get(p.id) ?? "—";
      if (layer === "rate" && interval) {
        const amt = intervalSnow(snow, p.id, level, { ...interval, partial: false });
        reading =
          amt == null
            ? "—"
            : snowQty((amt * H) / (interval.end - interval.start), unit, true) + (unit === "m" ? " cm/h" : "″/h");
      } else if (layer === "line") {
        reading = elevationText(lineAt(index, snow, p.id, at, lineIdx)?.value, unit);
      } else if (coastWeather) {
        const met = sampleWeather(weather, p);
        reading = !met
          ? "—"
          : layer === "type"
            ? (phase[met.phase] ?? "—")
            : layer === "wind"
              ? Math.round(met.speed) + " kt"
              : layer === "ice"
                ? elevationText(met.ice, unit)
                : Math.round(met.pressure) + " hPa";
      }
      return { id: p.id, lat: p.lat, lon: p.lon, name: clean(p) || p.name, reading, priority };
    });
    if (surf && paint.buoys)
      out.splice(
        1,
        0,
        ...stations.map((s) => ({
          id: s.id,
          name: s.id,
          lon: s.lon,
          lat: s.lat,
          reading: heightLabel(s.latest!.hs_m! * FT, unit),
          buoy: true,
          priority: 90,
        })),
      );
    return out;
  }, [
    ranked,
    surf,
    unit,
    stations,
    values,
    paint.buoys,
    weather,
    coastWeather,
    at,
    index,
    snow,
    layer,
    interval,
    level,
  ]);
  const nearby = useMemo(
    () =>
      ranked
        .filter((p) => p.place.id !== id && (surf || p.place.mountain?.page || p.distance < 10))
        .sort((a, b) => a.distance - b.distance)
        .slice(0, 16),
    [ranked, id, surf],
  );
  const labels: [string, string][] = surf
    ? [[values.get(id) ?? "—", "Surf faces"]]
    : levels.map((z) => [
        totals[z] != null ? snowQty(totals[z], unit) + (unit === "m" ? " cm" : "″") : "—",
        elevationText(elevations[z], unit),
      ]);

  useEffect(() => {
    const tick = () => {
      if (!document.hidden) setNow(Date.now());
      else play(false);
    };
    const interval = window.setInterval(tick, 60000);
    document.addEventListener("visibilitychange", tick);
    window.addEventListener("pageshow", tick);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", tick);
      window.removeEventListener("pageshow", tick);
    };
  }, []);
  useEffect(() => {
    if (!playing || isBusy) return;
    const next = adjacentStop(times, at, 1);
    const timer = window.setTimeout(
      () => {
        if (!next || unavailable || !bars.length || document.hidden) {
          play(false);
          return;
        }
        setCursor(next);
      },
      unavailable || !next ? 0 : 840 / speed,
    );
    return () => window.clearTimeout(timer);
  }, [playing, isBusy, times, at, speed, unavailable, bars.length]);
  const leaving = useRef(false);
  const leaveMap = () => { leaving.current = true; };
  const sharedRide = !surf && view === "terrain" && query.get("m") === id && isRideLaunch(query);
  const self = fieldUrl(id, surf, view, at, span, level, start, revision) + (view === "map" ? "&view=map" : "");
  useEffect(() => {
    if (sharedRide || playing || !revision || isBusy) return;
    // Next can still be loading the feed when this debounced URL write
    // fires. A late replaceState would cancel that navigation.
    const from = location.href;
    const t = window.setTimeout(() => {
      if (!leaving.current && location.href === from && location.search !== self.slice(1))
        window.history.replaceState(null, "", self);
    }, 320);
    return () => window.clearTimeout(t);
  }, [self, sharedRide, playing, revision, isBusy]);

  const pause = () => play(false);
  const open = (panel: Panel) => {
    pause();
    show(panel);
  };
  const choose = (p: Place) => {
    pause();
    show(null);
    markPicked(true);
    lastPlace({ ...last, [face]: place });
    if (surf !== !!p.spot) {
      pin(null);
      snowPaint.current = {};
      setPaint(controls(!!p.spot, view));
      setLevel(0);
      setSpan(view === "storm" ? "elapsed" : "week");
    } else setPaint({ ...paint, selectedTrail: "" });
    setPlace(p);
    setPreset(0);
  };
  const select = (v: "surf" | "snow" | "weather") => {
    if (v === "weather") {
      leaveMap();
      router.push("/?map=1&face=weather&" + (surf ? "spot" : "m") + "=" + id + "&t=" + new Date(at).toISOString());
      return;
    }
    if (v === face) {
      open("pick");
      return;
    }
    const dest =
      last[v] ??
      places.find((p) => p.id === saved.find((s) => coast.some((c) => c.id === s) === (v === "surf"))) ??
      places.find((p) => p.id === (v === "snow" ? defaultMountain : defaultBreak));
    if (dest) choose(dest);
  };
  const feed = "/?mode=" + face + "&at=" + at + "&place=" + encodeURIComponent(id);
  useDock("map", { face, select, openFeed: () => {
    leaveMap();
    router.push(feed + "&saved=1");
  } });
  const change = (patch: Partial<Paint>) => {
    pause();
    setPaint({ ...paint, ...patch });
  };
  const changeView = (v: FieldView) => {
    if (view === v) return;
    pause();
    setView(v);
    setPreset(0);
    const next = controls(surf, v);
    let overlays = paint;
    if (!surf && (v === "terrain" || view === "terrain")) {
      snowPaint.current[three ? "relief" : "regional"] = paint;
      overlays = snowPaint.current[three ? "regional" : "relief"] ?? next;
    }
    setPaint({ ...next, ...overlays, layer: next.layer, threshold: 0, selectedTrail: "" });
    if (v !== "storm") remember({ tilted: v === "terrain" });
  };
  const changePreset = (n: number) => {
    pause();
    setPreset(n);
    if (!surf && n !== 3) {
      if (n === 2) change({ layer: "aspect", threshold: 0 });
      else if (preset === 2 && layer === "aspect") change({ layer: "snow", threshold: 0 });
    }
  };
  const changeSpan = (s: Span) => {
    change({ layer: "snow", threshold: 0 });
    setSpan(s);
  };
  const selectLevel = (z: Level) => {
    pause();
    setLevel(z);
  };
  const selectTime = (t: number, day = false) => {
    pause();
    pin({ anchor: start, revision });
    setCursor(t);
    if (!surf) {
      if (day) {
        setSpan("day");
        if (layer === "rate") change({ layer: "snow", threshold: 0 });
      } else if (span === "week" || span === "day") setSpan("elapsed");
    }
  };
  const togglePlay = () => {
    if (!playing) {
      if (!surf && (span === "week" || span === "day")) setSpan("elapsed");
      pin({ anchor: start, revision });
      if (at === start + duration) setCursor(start);
    }
    play(!playing);
  };
  const onPick = (h: Hit) => {
    if (h.buoy || (h.level != null && surf)) {
      open("sensors");
      return;
    }
    if (h.level != null) {
      selectLevel(h.level as Level);
      return;
    }
    if (h.id === id) {
      open("detail");
      return;
    }
    const p = places.find((p) => p.id === h.id);
    if (p) choose(p);
  };
  const info: TelemetryProps = {
    place,
    blended,
    unit,
    at,
    start,
    local,
    level,
    span,
    period,
    rate,
    bars,
    elevations,
    totals,
    weather,
    snow,
    index,
    line,
    wave,
    energy,
    data,
    stations,
    selectLevel,
    open,
    notice,
  };
  // A late network response must never show yesterday’s field under a
  // different time. Hold a single coherent frame while the playhead moves.
  const groupKey = [revision, index?.run, id, level, unit, view, layer].join("/");
  const key = [groupKey, at, start, span, retry, stamp].join("/");
  const current = {
    key,
    groupKey,
    info,
    tags,
    labels,
    train,
    raster,
    stamp,
    weather,
    values,
    slice: {
      elevations,
      totals: totals.map((v) => v ?? -1),
      ice: sampleWeather(weather, place)?.ice ?? null,
      line: line?.value ?? null,
    },
  };
  const [lastFrame, commit] = useState<typeof current | null>(null);
  if (
    !isBusy &&
    !unavailable &&
    (lastFrame?.key !== key || raster !== lastFrame.raster || lastFrame.weather !== weather)
  )
    commit(current);
  const held = !!(isBusy && lastFrame && lastFrame.groupKey === groupKey && !expired && !unavailable);
  const frame = held && lastFrame ? lastFrame : current;
  const hero = reading(frame.info);
  const drag = useRef<{ x: number; y: number; time: number; pointer: number } | null>(null);
  const swiped = useRef(false);
  const [expanded, expand] = useState(false);
  const gesture = {
    onPointerDown(e: React.PointerEvent<HTMLElement>) {
      if (e.button !== 0 || !e.isPrimary) return;
      swiped.current = false;
      drag.current = { x: e.clientX, y: e.clientY, time: e.timeStamp, pointer: e.pointerId };
      ((e.target as HTMLElement).closest("button") ?? e.currentTarget).setPointerCapture(e.pointerId);
    },
    onPointerMove(e: React.PointerEvent<HTMLElement>) {
      const d = drag.current;
      if (!d || e.pointerId !== d.pointer) return;
      const delta = e.clientY - d.y;
      if (Math.abs(delta) < 5 && !swiped.current) return;
      swiped.current = true;
      const host = e.currentTarget.closest("main")!;
      // Give immediate feedback without reallocating map buffers on every drag.
      host.style.setProperty("--pull", clamp(delta * 0.36, -18, 18) + "px");
      host.dataset.pull = "true";
    },
    onPointerUp(e: React.PointerEvent<HTMLElement>) {
      const d = drag.current;
      if (!d || e.pointerId !== d.pointer) return;
      drag.current = null;
      const host = e.currentTarget.closest("main")!;
      host.style.removeProperty("--pull");
      delete host.dataset.pull;
      const delta = e.clientY - d.y;
      if (Math.abs(delta) < Math.abs(e.clientX - d.x) || Math.abs(delta) < (e.timeStamp - d.time < 200 ? 14 : 28))
        return;
      swiped.current = true;
      pause();
      if (delta < 0 && !expanded) open("detail");
      else expand(delta > 0);
    },
    onPointerCancel(e: React.PointerEvent<HTMLElement>) {
      if (e.pointerId !== drag.current?.pointer) return;
      drag.current = null;
      const host = e.currentTarget.closest("main")!;
      host.style.removeProperty("--pull");
      delete host.dataset.pull;
    },
    onClickCapture(e: React.MouseEvent) {
      if (swiped.current && e.detail > 0) {
        e.stopPropagation();
        swiped.current = false;
      }
    },
  };
  const group =
    view === "terrain"
      ? surf
        ? "3D seafloor"
        : "3D terrain"
      : view === "storm"
        ? "Storm Mode"
        : surf
          ? "Surf map"
          : "Snow map";
  return (
    <main className="map-viewport f-console" data-sport={face} data-expand={expanded} aria-label={group}>
      <header className="f-header">
        <Link prefetch={false} href={feed} onNavigate={leaveMap} className="f-brand" aria-label="Back to feed">
          <Icon name="next" />
          <LogoMark size={32} />
          <strong>Nor’easter</strong>
          <span>Feed</span>
        </Link>
        <nav aria-label="Map views">
          {presets.map((v, i) => (
            <button key={v} aria-pressed={v === view} onClick={() => changeView(v)}>
              <Icon name={v === "map" ? "map" : v === "terrain" ? (surf ? "Surf" : "peak") : "wind"} />
              {[(surf ? "Surf" : "Snow") + " map", surf ? "3D seafloor" : "3D terrain", "Storm Mode"][i]}
            </button>
          ))}
        </nav>
        <div className="f-tools">
          <button onClick={() => open("receipt")} aria-label="Forecast sources">
            <Icon name="clock" />
            <span>
              {primary ? (surf ? "GFS-W" : "NBM") + " " : ""}
              {cycleOf(primary)}
            </span>
          </button>
          <button className="f-find" onClick={() => open("pick")} aria-label="Find a location">
            <Icon name="find" />
            <span>Find</span>
          </button>
        </div>
      </header>
      <Stage
        claimRide={() => {
          const key = launchRide.current;
          launchRide.current = null;
          return id === first.id && key && /^[a-z0-9]{1,8}$/.test(key) ? key : null;
        }}
        places={places}
        at={frame.info.at}
        paused={panel !== null}
        {...{ place, view, paint, level, tracks, storm, unit, preset, onPick, changeSpan, changePreset, isBusy, held }}
        tags={frame.tags}
        labels={frame.labels}
        train={frame.train}
        raster={frame.raster}
        span={frame.info.span}
        atlas={atlas.value}
        terrain={terrain.value}
        detail={detail.value}
        forecast={frame.weather}
        error={unavailable}
        slice={frame.slice}
        onHome={() => changePreset(0)}
        onPause={pause}
        onOrbit={() => setPreset(3)}
        onDetail={requestDetail}
        time={local.stamp(frame.info.at)}
        fieldStamp={frame.stamp}
        blended={frame.info.blended}
        sources={() => open("receipt")}
        layers={() => open("layers")}
        selectTrail={(selectedTrail) => change({ selectedTrail })}
        retry={() => attempt(retry + 1)}
      />
      <aside className="f-side" aria-label="Selected location">
        <Details {...frame.info} />
      </aside>
      <section className="f-peek" aria-label="Location and forecast" {...gesture}>
        <button onClick={() => open("pick")} className="f-name" title={place.name} aria-label={place.name}>
          <span className="f-kicker">{place.region}</span>
          <strong>
            {surf ? place.name : mountainTitle(place.name)} <Icon name="down" />
          </strong>
        </button>
        <button className="f-peek-stat" aria-label="Local readings" onClick={() => open("detail")}>
          <span className="f-kicker">{hero.label}</span>
          <strong>
            {hero.value} <small>{hero.suffix}</small> <Icon name="down" />
          </strong>
        </button>
      </section>
      <button
        className="f-collapse"
        {...gesture}
        aria-label={expanded ? "Show forecast timeline" : "Enlarge map"}
        aria-pressed={expanded}
        onClick={() => expand(!expanded)}
      >
        <i />
      </button>
      <Timeline
        {...{ local, unit, surf, level, at, times, playing, days, peak, bars }}
        pending={isBusy}
        rate={speed}
        select={selectTime}
        speed={() => setSpeed(speed === 1 ? 2 : speed === 2 ? 4 : 1)}
        play={togglePlay}
        now={() => {
          pause();
          pin(null);
          setCursor(null);
          setNow(Date.now());
        }}
      />
      {panel && (
        <Sheet key={panel} name={panel} close={() => show(null)}>
          {panel === "layers" && (
            <Layers
              {...{ place, view, paint, unit, at, open, change }}
              terrain={terrain.value}
              line={three ? !!line : !!lineReq}
              met={!!met}
              sea={three ? !!train : !!data.ww3}
              tracks={tracks.length > 0}
              spread={tracks.some((t) => t.some((l) => (l.members?.length ?? 0) >= 10))}
              snow={three ? totals[level] != null : !!index?.steps[0].field}
              choose={(layer) => {
                change({
                  layer,
                  threshold: layer === "pressure" ? 950 : 0,
                  ...(three && layer === "snow" && { tint: true }),
                });
                show(null);
              }}
              reset={() => setPaint(controls(surf, view))}
            />
          )}
          {panel === "pick" && <Pick {...{ places, place, choose }} />}
          {panel === "detail" && <Details {...frame.info} />}
          {panel === "receipt" && <Receipt {...frame.info} now={now} />}
          {panel === "sensors" && <Sensors {...frame.info} now={now} />}
          {panel === "compare" && (
            <>
              <div className="f-kicker">
                {surf ? "Surf faces" : names[level] + " snow"} ·{" "}
                {surf ? local.stamp(at) : period ? local.window(period) : "Unavailable"} {local.zone(at)}
              </div>
              <FactRow place={place} reading={values.get(id)} choose={() => show(null)} active />
              {nearby.map(({ place: p }) => (
                <FactRow key={p.id} place={p} reading={values.get(p.id)} choose={() => choose(p)} />
              ))}
            </>
          )}
        </Sheet>
      )}
    </main>
  );
}
function FactRow({
  place,
  reading,
  choose,
  active = false,
}: {
  place: Place;
  reading?: string;
  choose: () => void;
  active?: boolean;
}) {
  return (
    <button onClick={choose} className="f-row" aria-pressed={active}>
      <span>{place.name}</span>
      <small>
        {reading}
        <Icon name="next" />
      </small>
    </button>
  );
}
