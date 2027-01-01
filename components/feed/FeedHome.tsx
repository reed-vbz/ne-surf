"use client";
import { clockStart, fieldUrl, inspectTime, sourceIntervals } from "@/lib/fieldClock";
import ExplorerLink from "../field/ExplorerLink";
import { snowQty } from "../field/series";
import { useState, useMemo, useEffect } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import LogoMark from "@/components/brand/LogoMark";
import { warmMap, type Launch } from "./MapEntry";
import { surfInputsPending } from "@/lib/surfValidity";
import type { LoadedData } from "@/lib/useForecastData";
import { useUnit } from "@/lib/units";
import { useAccount, useStars, readStars } from "@/lib/stars";
import ForecastNav from "./ForecastNav";
import { useDock } from "./ForecastFrame";
import { usePhone } from "@/lib/useMedia";
import Webcam from "./Webcam";
import { FACE_WORD, HOUR_MS, type Face } from "@/lib/faces";
import { compass, M_TO_FT } from "@/lib/fmt";
import { dayWord, hourWord } from "@/lib/report";
import { assessWind } from "@/lib/quality";
import { TIER_WORD, tierFor } from "@/lib/colors";
import { tempAt, windAt } from "@/lib/weatherGrid";
import { faceRangeLabel, faceLabel, heightLabel, heightNumber, tempLabel, forecastTime } from "@/lib/display";
import { byDay, dayKeyOf, forecastFor, isDaylight } from "@/lib/forecast";
import { clockLabel, dayLabel, localDayKey, windowLabel } from "../mountains/mountainData";
import { coast, feedDays, feedHour, firstSnowWindow, snowDay, snowfall, type Place } from "./model";
import { usePlaces, useSnowPoints, useFeedWeather } from "./useLocalData";
import type { SnowDays } from "@/lib/mountainBrowser";
import { mountainTitle } from "@/lib/mountainLabel";
import Picker, { Star, type Panel } from "./Picker";
import MapInset from "./MapInset";
import Signal from "./Signal";
import Chart from "./Chart";
import SwellExplorer, { useSwellPanel } from "../surf/SwellExplorer";
import SurfOutlook from "../surf/SurfOutlook";
import Icon from "./Icon";
import { alpineStyle, surfStyle } from "@/lib/forecastArt";
import "../forecast-art.css";
import "./feed.css";

const fallback = "rye-rocks-nh",
  hill = "cannon-mountain-nh";
const rating = (score: number) => TIER_WORD[tierFor(score)];
const coastIds = new Set(coast.map((p) => p.id));
const natural = (id: string): Face => (coastIds.has(id) ? "surf" : "snow");
function useFeedDays(now: number, link: number, zone: string | undefined, surf: boolean) {
  return useMemo(() => feedDays(now, link, zone, surf), [now, link, zone, surf]);
}
function nearest(times: number[], time: number) {
  return times.reduce((a, b) => (Math.abs(b - time) < Math.abs(a - time) ? b : a));
}
export default function FeedHome({ data, launch, needSurf }: {
  data: LoadedData;
  launch: (view: Launch) => void;
  needSurf: () => void;
}) {
  const params = useSearchParams();
  const [minute, setMinute] = useState(() => Math.floor(Date.now() / 60000) * 60000);
  useEffect(() => {
    const tick = () => setMinute(Math.floor(Date.now() / 60000) * 60000);
    const timer = setInterval(tick, 30000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, []);
  const stars = useStars(),
    unit = useUnit();
  const { places: catalogue, mountains } = usePlaces(true);
  // Named peaks are selectable on the map. Preserve a linked peak in the
  // feed while keeping places without report history out of resort rankings.
  const places = useMemo(() => catalogue.filter(p => !p.mountain || p.mountain.page), [catalogue]);
  const account=useAccount();
  const [invite,setInvite]=useState(()=>window.location.hash.match(/^#join=([\w.-]+)$/)?.[1]??"");
  const [showLogin,setShowLogin]=useState(()=>params.has("account"));
  const [create, setCreate] = useState(false);
  const [browse, setBrowse] = useState<{area:string;days:SnowDays}>({area:"",days:1});
  const [panel, open] = useState<Panel | null>(invite||showLogin||params.has("saved")?"feed":null);
  useEffect(()=>{
    function onJoin(){
      const match=window.location.hash.match(/^#join=([\w.-]+)$/);
      if(match){setInvite(match[1]);setShowLogin(false);open("feed")}
      if(match||new URLSearchParams(window.location.search).has("account")||new URLSearchParams(window.location.search).has("saved")){
        const u=new URL(window.location.href);u.hash="";u.searchParams.delete("account");u.searchParams.delete("saved");
        window.history.replaceState(null,"",u);
      }
    }
    onJoin();window.addEventListener("hashchange",onJoin);
    return ()=>window.removeEventListener("hashchange",onJoin);
  },[]);
  const [initial] = useState(() => params.get("place") || readStars()[0] || fallback);
  const [chosen, choose] = useState(initial);
  const [mode, changeMode] = useState<Face>(() =>
    params.get("mode") === "weather" ? "weather" : natural(initial),
  );
  // Only change the landing spot on a new session, never on reorder.
  const [last, remember] = useState<{ surf?: string; snow?: string }>({});
  const [identity,setIdentity]=useState(account.user?.name);
  if(identity!==account.user?.name){
    setIdentity(account.user?.name);
    remember({});
    if (!params.has("place") && (identity || account.user?.stars[0])) {
      const id=account.user?.stars[0] ?? readStars()[0] ?? fallback;
      choose(id);
      changeMode(natural(id));
    }
  }
  const [linkedHour] = useState(() => Number(params.get("at")));
  const [picked, pick] = useState(linkedHour);
  const index = useMemo(() => new Map(catalogue.map((p) => [p.id, p])), [catalogue]);
  const saved = useMemo(() => stars.flatMap((id) => index.get(id) ?? []), [index, stars]);
  // The coastal fallback is only for computations while the catalogue loads.
  // Never expose its reports or navigation targets for a mountain request.
  const resolvingMountain = natural(chosen) === "snow" && !index.has(chosen);
  const place = index.get(chosen) ?? index.get(natural(chosen) === "snow" ? hill : fallback) ?? coast[0];
  const wet = mode === "surf",
    icy = mode === "snow",
    wx = mode === "weather";
  // A saved break needs its reading even when the main card is inland.
  const coastal = wet || saved.some((item) => item.spot);
  useEffect(() => {
    if (coastal) needSurf();
  }, [coastal, needSurf]);
  const { snow, index: snowIndex, failed: snowFailed } = useSnowPoints(icy || stars.some((id) => !coastIds.has(id)));
  const zone = icy ? place.mountain?.tz ?? "America/New_York" : undefined;
  const start = icy ? clockStart(minute, snow?.origin) : minute;
  const now = icy && start > minute ? feedHour(start + HOUR_MS - 1, zone) : feedHour(minute, zone);
  const validHour = (t: number) => Number.isFinite(new Date(t).getTime()) ? feedHour(t, zone) : 0;
  const link = validHour(linkedHour);
  const selectedHour = validHour(picked);
  const days = useFeedDays(now, link, zone, wet || icy);
  const time = days.some((day) => day.includes(selectedHour)) ? selectedHour : now;
  const day = days.find((d) => d.includes(time))!;
  useEffect(() => {
    if (wet || days.length <= 4) return;
    const strip = document.querySelector<HTMLElement>(".forecast-home .days");
    const active = strip?.querySelector<HTMLElement>(".active");
    if (strip && active) {
      const offset = active.getBoundingClientRect().left - strip.getBoundingClientRect().left;
      if (offset < 0 || offset + active.offsetWidth > strip.clientWidth) {
        strip.scrollLeft += offset - (strip.clientWidth - active.offsetWidth) / 2;
      }
    }
  }, [day, days.length, wet]);
  // Keep an evening reading useful even at 11 PM. A drag across midnight
  // keeps the same axis until the viewer explicitly picks another day.
  const [carry, setCarry] = useState(false);
  const overnight = useMemo(() => (days[0].length < 12 ? days.flat().slice(0, 24) : days[0]), [days]);
  const times = icy ? day : day === days[0] || (carry && overnight.includes(time)) ? overnight : day;
  const extended = times === overnight && times !== days[0];
  const wxTimes = useMemo(() => {
    if (!wx) return [time];
    const tabs = days.map((d, i) => nearest(d, time + (i - days.indexOf(day)) * 86400000));
    return [time, ...tabs, ...times];
  }, [times, wx, time, days, day]);
  const weather = useFeedWeather(wxTimes);
  const frame = weather.at(time),
    planes = frame?.planes;
  const nearby = useMemo(() => {
    const dist = (p: Place) => (place.lat - p.lat) ** 2 + 0.54 * (place.lon - p.lon) ** 2;
    return places
      .filter((p) => p !== place && (wx || !!p.spot === wet))
      .sort((a, b) => dist(a) - dist(b))
      .slice(0, 4);
  }, [places, place, wx, wet]);
  const compare = saved.length ? saved : nearby;
  const forecasts = useMemo(
    () =>
      new Map(
        [...new Set([place, ...compare])]
          .filter((p) => p.spot)
          .map((p) => [p.id, surfInputsPending(data, p.spot!.tide.station_id)
            ? [] : forecastFor(p.spot!, data).filter((q) => Date.parse(q.valid_time) >= now)]),
      ),
    [compare, place, data, now],
  );
  const points = forecasts.get(place.id);
  const swell = useSwellPanel(wet ? place.spot?.id : undefined);
  const daily = useMemo(() => points && byDay(points, place.spot?.location)
    .filter(group => days.some(d => dayKeyOf(d[0]) === group.day)), [points, place, days]);
  // The graph, comparisons and picker all access the same model hours.
  // Index them once per publication instead of re-parsing every previous
  // timestamp on each move of the forecast cursor.
  const byHour = useMemo(() => new Map(Array.from(forecasts, ([id, rows]) =>
    [id, new Map(rows.map(row => [Date.parse(row.valid_time), row]))])), [forecasts]);
  const point = (p: Place, t: number) => byHour.get(p.id)?.get(t);
  const selectedPoint = point(place,time);
  const p = selectedPoint?.result.available === false ? undefined : selectedPoint,
    dom = p?.result.dominant,
    wind = p?.cond.wind;
  // The date selects a mountain-local total. Only the chart follows the hour.
  const dailySnow = (loc: Place, t: number) => snowDay(snow, loc.id, t, loc.mountain?.tz);
  const selectedSnow = icy ? dailySnow(place, time) : null;
  const snowAt = (z: 0 | 1 | 2) => selectedSnow?.newIn[z] ?? null;
  const snowDate = (loc: Place, t: number) => dayLabel(localDayKey(t, loc.mountain?.tz ?? "America/New_York"));
  const snowPeriod = (loc: Place) => {
    const row = dailySnow(loc, time);
    return snowDate(loc, time) + (row?.clippedStart || row?.clippedEnd ? " partial" : "");
  };
  const partial = selectedSnow?.clippedStart || selectedSnow?.clippedEnd;
  const first = firstSnowWindow(snow, place.id, selectedSnow, snowIndex);
  const rollingStart = Math.max(minute, start);
  const rolling = icy ? snowfall(snow, place.id, rollingStart) : null;
  const localZone = zone ?? "America/New_York";
  const clock = (t: number) => clockLabel(t, localZone);
  const snowRates = useMemo(() => {
    const result = new Map<string, ReturnType<typeof sourceIntervals>>();
    if (snow && snowIndex) {
      for (const loc of [place, ...compare]) {
        if (loc.mountain && !result.has(loc.id)) result.set(loc.id, sourceIntervals(snowIndex, snow, loc.id, 0));
      }
    }
    return result;
  }, [snow, snowIndex, compare, place]);
  const hourly = (loc: Place, t: number) => inspectTime(snowRates.get(loc.id) ?? [], t)?.rate ?? null;
  const rateWindow = inspectTime(snowRates.get(place.id) ?? [], time);
  const air = (loc: Place, t: number) => {
    const f = weather.at(t)?.planes;
    return f ? tempAt(f, loc.lon, loc.lat) : null;
  };
  const temp = (n: number | null) => (n == null ? "—" : tempLabel(n, unit));
  const breeze = planes ? windAt(planes, place.lon, place.lat) : null;
  const speed = breeze ? Math.round(Math.hypot(...breeze) * (unit === "m" ? 3.6 : 2.23694)) : null;
  const windUnit = unit === "m" ? " km/h" : " mph";
  const dir = breeze ? compass((Math.atan2(-breeze[0], -breeze[1]) * 180) / Math.PI) : "—";
  const snowUnit = unit === "m" ? "cm" : "in";
  const snowText = (n: number | null) => n === 0 ? "0" : snowQty(n,unit).replace(/\.0$/,"");
  const surfWind = wind && place.spot ? assessWind(place.spot, wind).label : "";
  const number = wet
    ? p
      ? p.result.face_ft < 0.5
        ? "Flat"
        : heightNumber(p.result.face_ft, unit)
      : "—"
    : icy
      ? snowText(snowAt(0))
      : temp(air(place, time)).slice(0, -1) || "—";
  const range = wet && faceRangeLabel(p?.result.faceRange, unit);
  const suffix = wet ? unit : icy ? snowUnit : unit === "m" ? "C" : "F";
  const pending = wet
    ? (place.spot ? surfInputsPending(data, place.spot.tide.station_id) : data.loading)
    : icy
      ? !snow && !snowFailed
      : !weather.failed && (weather.loading || (!!frame && planes === undefined));
  const source = [
    coastal ? data.ww3 ? "Wave model run · " + forecastTime(data.ww3.index.cycle) : "Wave model unavailable" : "",
    p && wet ? (p.result.faceBasis === "local" ? "Break-specific estimate" : p.result.faceBasis === "beach" ? "Regional beach estimate" : "Regional estimate") : "",
    snow ? "Snow forecast starts " + forecastTime(snow.origin) : "",
    icy ? "Daily totals follow local midnight. Rates average new snow over the model interval shown. The 24-hour total starts now or at the first covered hour, as labeled." : "",
    frame ? "Weather valid " + forecastTime(new Date(frame.at).toISOString()) : "",
    wx && frame ? "Regional grid estimates near the surface. Summit winds and temperatures can differ significantly." : "",
  ]
    .filter(Boolean)
    .join(". ");
  const status = wet
    ? data.error
      ? "Update delayed"
      : data.stale && !data.loading
        ? "Older wave forecast"
        : p && !p.cond.tide
          ? "Tide unavailable"
          : ""
    : icy
      ? snowFailed
        ? "Snow update delayed"
        : ""
      : weather.failed
        ? "Weather update delayed"
        : "";
  const metric = wet
    ? [
        ["Swell", dom ? Math.round(dom.tp) + "s · " + compass(dom.dp) : "—"],
        ["Tide", p?.cond.tide ? heightLabel(p.cond.tide.height_m * M_TO_FT, unit) : "—"],
        ["Air temp", temp(air(place, time))],
      ]
    : icy
      ? [
          ["Mid mountain", snowText(snowAt(1)) + " " + snowUnit],
          ["Base", snowText(snowAt(2)) + " " + snowUnit],
          ["Summit", place.mountain ? heightLabel(place.mountain.summit_m * M_TO_FT, unit, 0) : "—"],
        ]
      : [
          ["Grid wind", speed == null ? "—" : speed + windUnit],
          ["From", speed === 0 ? "—" : dir],
          ["Model hour", frame ? hourWord(frame.at) : "—"],
        ];

  const values = times.map((t) =>
    wet ? (point(place, t)?.result.score ?? null) : icy ? hourly(place, t) : air(place, t),
  );
  function best(d: number[]) {
    const b = daily?.find((q) => q.day === dayKeyOf(d[0]))?.best;
    return b && place.spot && isDaylight(Date.parse(b.valid_time), place.spot.location) ? b : null;
  }
  const bestPt = best(day) ?? (extended ? best(days[1]) : null);
  const across = bestPt && dayKeyOf(bestPt.valid_time) !== dayKeyOf(time);
  const stamp = (t: number) =>
    (dayKeyOf(t) !== dayKeyOf(time) ? dayWord(t).split(" ")[0] + " " : "") + hourWord(t);
  const level = wet && p ? rating(p.result.score).toLowerCase() : "";
  const chartValues = values.map((v) =>
    v == null ? null : icy && unit === "m" ? v * 2.54 : wx && unit === "m" ? ((v - 32) * 5) / 9 : v,
  );
  const dateTime = dayWord(time) + " · " + hourWord(time) + " ET";

  const hourText = rateWindow ? snowQty(rateWindow.rate,unit,true) + " " + snowUnit + "/h" : "Unavailable";
  const rateTime = (at: number) => (localDayKey(at,localZone) !== localDayKey(time,localZone)
    ? dayLabel(localDayKey(at,localZone)) + " " : "") + clock(at);
  const peak = values.indexOf(Math.max(...values.filter((v): v is number => v != null)));
  const target = wet
    ? bestPt
      ? Date.parse(bestPt.valid_time)
      : null
    : icy || peak < 0 || values.every((v) => v === values[peak])
      ? null
      : times[peak];
  function select(next: Place, nextMode: Face = natural(next.id)) {
    remember((prev) => ({ ...prev, [natural(chosen)]: chosen }));
    choose(next.id);
    changeMode(nextMode);
    open(null);
    window.scrollTo(0, 0);
  }
  function switchMode(f: Face) {
    window.scrollTo(0, 0);
    if (f === "weather" || natural(chosen) === f) {
      changeMode(f);
      return;
    }
    const id = last[f] ?? saved.find((p) => natural(p.id) === f)?.id ?? (f === "surf" ? fallback : hill);
    choose(id);
    remember((prev) => ({ ...prev, [natural(chosen)]: chosen }));
    changeMode(f);
  }
  const location = place.spot ? "spot" : "m";
  const mapUrl = !wx ? fieldUrl(place.id, wet, "map", time, "day", 0,
    clockStart(minute, icy ? snow?.origin : undefined), wet ? data.revision : snow?.run) :
    "/?map=1&face=" +
    mode +
    "&" +
    location +
    "=" +
    encodeURIComponent(place.id) +
    "&t=" +
    encodeURIComponent(new Date(time).toISOString());
  const mapOnly = place.mountain && !place.mountain.page;
  const alpine = icy && place.mountain?.page && place.id !== "big-snow-american-dream-nj";
  const detail = mapOnly ? mapUrl : (place.spot ? "/spots/" : "/mountains/") + place.id + "?at=" + time;
  function storeView() {
    const url = new URL(window.location.href);
    url.search = new URLSearchParams({ place: place.id, mode, at: String(time) }).toString();
    window.history.replaceState(null, "", url);
  }
  useEffect(() => {
    const connection = (navigator as Navigator & {connection?: {saveData?:boolean; effectiveType?:string}}).connection;
    if (connection?.saveData || /2g/.test(connection?.effectiveType ?? "")) return;
    const id = window.setTimeout(() => {
      if (!document.hidden) warmMap();
    }, 1400);
    return () => window.clearTimeout(id);
  }, []);
  const showMap = () => {
    storeView();
    const from = document.querySelector(".miniMap")?.getBoundingClientRect();
    launch({ place, places, mode, time, from, scroll: window.scrollY });
    warmMap();
    window.history.pushState(null, "", mapUrl);
  };
  const phone = usePhone();
  const navigation = { face: mode, select: switchMode, noSnow: mountains?.length === 0, openFeed: () => open("feed") };
  useDock("feed", navigation);
  const legend = dayWord(time) + " · " + hourWord(time);
  return (
    <div className="forecast-home" data-mode={mode}>
      <header>
        <div className="wrap top">
          <div className="logo">
            <LogoMark size={37} />
            Nor’easter
          </div>
          {!phone && <ForecastNav {...navigation} />}
          <div className="actions">
            {!account.user && <button className="profile-start" aria-hidden={panel!==null} onClick={()=>{setCreate(true);setShowLogin(false);open("feed")}}>Create profile</button>}
            <button aria-label="Find a place" onClick={() => open("find")}>
              <Icon name="find" />
              <span>Find a place</span>
            </button>
            <button aria-label="Open map" disabled={resolvingMountain} onPointerEnter={warmMap} onFocus={warmMap} onPointerDown={warmMap} onClick={showMap}>
              <Icon name="map" />
              <span>Map</span>
            </button>
          </div>
        </div>
      </header>
      <main className="wrap">
        <div className="legend">
          <span className={status ? "notice" : ""}>
            <Icon name="target" />
            {status || (
              <>
                <span>New England</span>
                <i>/</i>
                {FACE_WORD[mode]} forecast
              </>
            )}
          </span>
          {account.status==="error"&&<button className="ne-warning" onClick={()=>open("feed")}>Check sync</button>}
          <button onClick={() => open("info")}>
            <Icon name="adjust" />
            Settings
          </button>
        </div>
        {account.user && <div className="member-places" role="group" aria-label="Your forecast shortcuts">
          <button className="member-name" onClick={()=>open("feed")}>
           <b>{account.user.name}</b><small>My feed ↗</small>
          </button>
          {saved.map((loc,i)=>{
            const wave=loc.spot?point(loc,time):null;
            const snowIn=loc.spot?null:dailySnow(loc,time)?.newIn[0];
            const value=loc.spot?(wave && wave.result.available!==false?faceLabel(wave.result.face_ft,unit).replace("~",""):"—"):snowIn==null?"—":snowText(snowIn)+" "+snowUnit+" · "+snowPeriod(loc);
            return <button key={loc.id} aria-pressed={loc.id===place.id} onClick={()=>select(loc,wx?"weather":natural(loc.id))}>
              <b>{i===0&&<span aria-label="Home">★ </span>}{loc.name}</b>
              <small>{loc.spot?"Surf":"Snow"} · {value}</small>
            </button>
          })}
          <button onClick={()=>open("find")}>{saved.length?"+ Add place":"+ Find your first break or mountain"}</button>
        </div>}
        <div className="layout">
          {resolvingMountain ? (
            <div className="hero mountain-pending">
              <Icon name="peak" />
              <span role="status">{mountains === null ? "Loading mountain…" : "Mountain unavailable"}</span>
              {mountains !== null && (
                <button className="link" onClick={() => mountains.length ? open("mountains") : window.location.reload()}>
                  {mountains.length ? "Choose a mountain" : "Try again"}
                </button>
              )}
            </div>
          ) : <article>
            <div className="hero" key={mode + place.id}>
              <div
                className={wet || alpine ? "scene forecast-art" : "scene"}
                aria-hidden="true"
                data-alpine={alpine || undefined}
                style={wet ? surfStyle(p, place.spot) : alpine ? alpineStyle(place.id, snowAt(0)) : undefined}
              />
              <div className="coordinates" aria-hidden="true">
                {place.lat.toFixed(3)}°N &nbsp; {Math.abs(place.lon).toFixed(3)}°W
              </div>
              <div className="loc">
                <button onClick={() => open(icy ? "mountains" : "find")}>
                  <span className="place" title={place.name}>
                    {icy && !place.mountain ? "Mountains" : place.mountain ? mountainTitle(place.name) : place.name}
                    <Icon name="down" />
                  </span>
                  <span className="subtitle">
                    <span>{place.id === "mcintyre-ski-area-nh" ? "Manchester · NH" : place.region}</span>
                    <span>{icy ? snowDate(place, time) + " · Local" : dateTime}</span>
                  </span>
                </button>
                {!mapOnly && <Star place={place} />}
              </div>
              <div id="readout">
                <div className="readLabel">
                  {wet ? "Surf height" : icy ? "Summit snowfall" : place.mountain ? "Regional air temp" : "Air temperature"}
                </div>
                <div className="number" aria-live="polite">
                  {number}
                  {number !== "—" && number !== "Flat" && <small>{suffix}</small>}
                </div>
                {wet && <span className="surf-model-range" aria-hidden={!range}>{range}</span>}
                <div className="heroDesc">
                  {number === "—" ? (
                    pending ? (
                      "Loading forecast…"
                    ) : (
                      "Forecast unavailable"
                    )
                  ) : wet && p ? (
                    <>
                      <span className={"tag " + level}>
                        <i />
                        {rating(p.result.score)}
                      </span>
                      {wind ? (
                        <>
                          <Icon name="wind" />
                          {compass(wind.dir_from_deg) + " " + Math.round(wind.speed_kts) + " kt · " + surfWind}
                        </>
                      ) : (
                        "No wind reading"
                      )}
                    </>
                  ) : icy ? (
                    <>
                      <span className="tag">{partial ? "Partial day" : "Day total"}</span>
                      {partial && selectedSnow
                        ? clock(selectedSnow.start) + " – " + (selectedSnow.clippedEnd ? clock(selectedSnow.end) : "midnight")
                        : number === "0" && first ? "Trace possible"
                        : selectedSnow && first && first.start >= selectedSnow.start && first.end <= selectedSnow.end
                          ? "First snow · " + clock(first.start) + " – " + clock(first.end)
                          : !selectedSnow ? "Forecast unavailable" : selectedSnow.newIn[0] > 0 ? "Snow expected" : "No snow expected"}
                    </>
                  ) : (
                    <>
                      <Icon name="wind" />
                      {speed != null ? speed === 0 ? "Calm" : dir + " wind · " + speed + windUnit : "Wind unavailable"}
                    </>
                  )}
                </div>
              </div>
              <div className="metrics">
                {metric.map(([label, value], i) => {
                  const target = wet && points?.length && i < 2 ? (i === 0 ? "Swell" : "Tide") : null;
                  const icon = wet ? (i === 2 ? "thermo" : i === 1 ? "tide" : "Surf") :
                    icy ? "peak" : i === 2 ? "clock" : "wind";
                  const reading = <><span>{label}</span><strong>{value}</strong></>;
                  return target ? (
                    <button key={label} className="metric" type="button" aria-controls={swell.id}
                      onClick={() => swell.show(target, "hero")}>
                      <Icon name={icon} />
                      <span className="metricValue">{reading}</span>
                    </button>
                  ) : (
                    <div key={label} className="metric">
                      <Icon name={icon} />
                      <div>{reading}</div>
                    </div>
                  );
                })}
              </div>
            </div>
            {!wx && <ExplorerLink id={place.id} surf={wet} at={time} onOpen={storeView}
              anchor={clockStart(minute,icy?snow?.origin:undefined)} revision={wet?data.revision:snow?.run}/>}
            <section className="paper forecast">
              {wet && pending && !daily?.length ? (
                <div className="outlook-pending" aria-busy="true">
                  <h2>Surf forecast</h2>
                  <span className="sub">Loading daily conditions…</span>
                </div>
              ) : wet && place.spot && daily ? (
                <SurfOutlook spot={place.spot} groups={daily} time={time} from={now} unit={unit}
                  onPick={t => { setCarry(false); pick(t); swell.show(swell.metric ?? "Overview", "day"); }} />
              ) : (
                <div className="days">
                  {days.map((d, i) => {
                    const at = nearest(d, time + (i - days.indexOf(day)) * 86400000),
                      row = icy ? dailySnow(place, d[0]) : null,
                      n = row?.newIn[0];
                    return (
                      <button
                        key={d[0]}
                        className={d === day ? "active" : ""}
                        aria-pressed={d === day}
                        onClick={() => { setCarry(false); pick(at); }}
                      >
                        {i === 0 ? "Today" : icy ? snowDate(place, d[0]) : dayWord(d[0])}
                        <b>{icy && n != null ? snowText(n) + " " + snowUnit : wx ? temp(air(place, at)) : "—"}</b>
                      </button>
                    );
                  })}
                </div>
              )}
              {wet && place.spot && !!points?.length && (
                <SwellExplorer spot={place.spot} points={points} time={time} start={times[0]} end={times[times.length - 1]}
                  panel={swell} unit={unit} onPickTime={t => { setCarry(extended); pick(t); }} />
              )}
              {(!wet || !swell.metric) && <>
                <div className="head call">
                  <div>
                    <h2>{wet ? "Surf quality" : icy ? "Summit snow rate" : "Air temperature"}</h2>
                    <div className="sub">
                      {icy ? rateWindow ? rateTime(rateWindow.start) + " – " + rateTime(rateWindow.end) : clock(time) : dateTime} ·{" "}
                      {icy ? hourText : wet
                        ? p
                          ? p.result.score + " / 100"
                          : "No rating"
                        : number === "—"
                          ? "No reading"
                          : number + " " + suffix}
                    </div>
                  </div>
                  {target != null && (
                    <button
                      className="link"
                      onClick={() => {
                        setCarry(false);
                        pick(target);
                      }}
                    >
                      {wet ? "Best" : "Warmest"} · {stamp(target)}
                      <Icon name="next" />
                    </button>
                  )}
                </div>
                <Chart
                  quality={wet}
                  times={times}
                  values={chartValues}
                  unit={wet ? "" : icy ? "" : "°"}
                  index={times.indexOf(time)}
                  pick={(t) => {
                    setCarry(extended);
                    pick(t);
                  }}
                  label={icy ? hourText : number + " " + suffix}
                  snowZone={zone}
                />
              </>}
              <div className="summary">
                <Icon name={wet ? "Surf" : icy ? "peak" : "wind"} />
                <p>
                  {wet ? (
                    bestPt ? (
                      <>
                        <b>
                          {across ? "Tomorrow · " : ""}
                          {rating(bestPt.result.score)} at {hourWord(Date.parse(bestPt.valid_time))}.
                        </b>{" "}
                        {faceLabel(bestPt.result.face_ft, unit)}
                        {bestPt.cond.tide && bestPt.cond.tide.phase !== "any"
                          ? " · " + bestPt.cond.tide.phase + " tide"
                          : " · daylight window"}
                      </>
                    ) : (
                      "No more daylight readings for this day."
                    )
                  ) : icy ? (
                    rolling == null ? "Full 24-hour forecast unavailable" : (
                      <><b>{rollingStart > minute ? "First 24h" : "Next 24h"} · {snowText(rolling)} {snowUnit}</b><br />
                      {windowLabel(rollingStart, rollingStart + 24 * HOUR_MS, localZone)} local</>
                    )
                  ) : (
                    place.mountain ? "Regional forecast. Exposed summits can be windier." :
                      "Regional temperature and wind at the model hour."
                  )}
                </p>
                {time !== now && (
                  <button className="link" onClick={() => pick(now)}>
                    Now
                  </button>
                )}
              </div>
              <Link className="see read-more" href={detail} prefetch={false} onClick={storeView}>
                {place.spot ? "Full surf report" : mapOnly ? "Snow map & elevations" : "Full mountain report"}
                <Icon name="next" />
              </Link>
            </section>
          </article>}
          <aside>
            <MapInset pendingId={resolvingMountain ? chosen : undefined} time={time} place={place} places={places} showMap={showMap} warmMap={warmMap} label={FACE_WORD[mode] + " map · " + (icy ? clock(time) : hourWord(time))} />
            {!resolvingMountain && <div className="ne-side">
            {icy && <button className="paper mountain-launch" onClick={()=>open("mountains")}>
              <Icon name="peak" /><span>Browse mountains<small>By state or recent snowfall</small></span><Icon name="next" />
            </button>}
            <Webcam key={place.id} place={place} />
            <section className="paper feed-list">
              <div className="head">
                <h2>{saved.length ? "My feed" : "Compare nearby"}</h2>
                <button className="link" onClick={() => open(saved.length ? "feed" : "find")}>
                  {saved.length ? "Edit feed" : "Add favorites"}
                </button>
              </div>
              <p className="sub">
                {icy && !saved.length ? snowDate(place, time) + " · Daily snow" : legend + " · Eastern"}
              </p>
              {compare.map((loc) => {
                const wave = point(loc, time),
                  sn = dailySnow(loc, time)?.newIn[0],
                  tn = temp(air(loc, time));
                const localWeather = wx && !saved.length;
                const samples = times.map((t) =>
                  localWeather
                    ? air(loc, t)
                    : loc.spot
                      ? (point(loc, t)?.result.face_ft ?? null)
                      : hourly(loc, t),
                );
                const localWind = wave?.cond.wind;
                const summary = localWind
                  ? compass(localWind.dir_from_deg) + " " + Math.round(localWind.speed_kts) + " kt"
                  : null;
                return (
                  <button
                    className="sideItem"
                    key={loc.id}
                    onClick={() => select(loc, localWeather ? "weather" : natural(loc.id))}
                  >
                    <Icon name={localWeather ? "Weather" : loc.spot ? "Surf" : "peak"} />
                    <span className="grow">
                      {loc.name}
                      <small>
                        {loc.region}
                        {!localWeather && summary ? " · " + summary : ""}
                        {saved.length && tn !== "—" ? " · " + tn : ""}
                      </small>
                    </span>
                    <Signal samples={samples} />
                    <span className="end">
                      {localWeather
                        ? tn
                        : loc.spot
                          ? wave
                            ? faceLabel(wave.result.face_ft, unit).replace("~", "")
                            : "—"
                          : sn == null
                            ? "—"
                            : snowText(sn) + " " + snowUnit}
                      {!localWeather && (
                        <small className={wave ? rating(wave.result.score).toLowerCase() : ""}>
                          {loc.spot ? (wave ? rating(wave.result.score) : "Surf") : snowPeriod(loc)}
                        </small>
                      )}
                    </span>
                    <Icon name="next" />
                  </button>
                );
              })}
              <button className="see" onClick={() => open("find")}>
                <Icon name="find" />
                Find a break or mountain
              </button>
            </section>
            </div>}
          </aside>
        </div>
        <div className="foot">
          <a href="https://www.openstreetmap.org/copyright">© OpenStreetMap contributors</a> · Terrain Tiles (AWS
          Open Data) · Forecast estimates · NOAA ·{" "}
          <a href="https://open-meteo.com/">Weather data by Open-Meteo.com</a> · ECMWF WAM blended with GFS-Wave ·{" "}
          <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a> ·{" "}
          <Link href="/about#sources" prefetch={false}>
            All sources
          </Link>
        </div>
      </main>
      {panel && (
        <Picker browse={browse} setBrowse={setBrowse} create={create} invite={invite} clearInvite={()=>{setInvite("");setShowLogin(false);setCreate(false)}} showLogin={showLogin}
          key={panel}
          panel={panel}
          open={next=>{setCreate(false);open(next)}}
          places={places}
          saved={saved}
          select={(p) => select(p, wx && panel === "find" ? "weather" : natural(p.id))}
          hills={mountains === null ? "Loading mountains…" : mountains.length ? "" : "Mountain list unavailable."}
          source={source}
          when={legend}
          reading={(loc) => {
            const wave = point(loc, time),
              amount = dailySnow(loc, time)?.newIn[0];
            const primary = loc.spot
              ? wave
                ? faceLabel(wave.result.face_ft, unit) + " · " + rating(wave.result.score)
                : "Surf unavailable"
              : amount == null
                ? "Snow unavailable"
                : snowText(amount) + " " + snowUnit + " · " + snowPeriod(loc);
            const forecast = temp(air(loc, time));
            return primary + (forecast === "—" ? "" : " · " + forecast);
          }}
        />
      )}
    </div>
  );
}
