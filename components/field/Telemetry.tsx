"use client";

import { useEffect, useState, type ComponentProps, type ReactNode } from "react";
import type { ForecastPoint } from "@/lib/forecast";
import { reportUrl, type Level, type Period, type Span } from "@/lib/fieldClock";
import type { SnowIndex, SnowPoints } from "@/lib/snow";
import { snowPointSeries, snowRange } from "@/lib/snow";
import type { StationOut } from "@/lib/liveBuoys/types";
import type { Unit } from "@/lib/units";
import type { LoadedData } from "@/lib/useForecastData";
import { energyLabel, energyNumber, type SwellEnergy } from "@/lib/swellEnergy";
import { assessWind } from "@/lib/quality";
import { TIER_WORD, tierFor } from "@/lib/colors";
import { faceRangeLabel, heightLabel } from "@/lib/display";
import { toggleStar, useStars } from "@/lib/stars";
import { kmBetween } from "@/lib/useLiveBuoys";
import { RADAR_STALE_MIN, useRadar } from "@/lib/useRadar";
import { loadPast } from "../mountains/mountainLoad";
import { useMountainWeather } from "../mountains/useMountainWeather";
import { higherSummitsForecast, pointHourAt } from "@/lib/mountainWeather";
import { latestDepth, snowSamplingNote, type MountainPast } from "../mountains/mountainData";
import type { Place } from "../feed/model";
import Icon from "../feed/Icon";
import Webcam from "../feed/Webcam";
import { EcmwfCredit } from "../surf/EcmwfCredit";
import ResortReportBlock, { useResortStatus } from "../mountains/ResortReportBlock";
import type { Panel } from "./Controls";
import type { Weather } from "./grids";
import { sampleWeather } from "./grids";
import { type Clock, type Bar, cycle, elevationText, metric, snowQty, surfQty, readingLabel, phase, H } from "./series";
import { names, modes, FT, direction, clamp } from "./layers";

export type TelemetryProps = {
  place: Place;
  blended: boolean;
  unit: Unit;
  at: number;
  start: number;
  local: Clock;
  level: Level;
  span: Span;
  period: Period | null;
  rate: Bar | null;
  bars: Bar[];
  elevations: number[];
  totals: (number | null)[];
  weather: Weather | null;
  snow: SnowPoints | null;
  index: SnowIndex | null;
  line: { value: number; time: number } | null;
  wave?: ForecastPoint;
  energy: SwellEnergy | null;
  data: LoadedData;
  stations: StationOut[];
  selectLevel: (z: Level) => void;
  open: (panel: Panel) => void;
  notice: string;
};
const levels = [0, 1, 2] as const;
function Fact({
  icon,
  children,
  value,
}: {
  icon: ComponentProps<typeof Icon>["name"];
  children: ReactNode;
  value: ReactNode;
}) {
  return (
    <div className="f-fact">
      <span>
        <Icon name={icon} />
        {children}
      </span>
      <strong>{value}</strong>
    </div>
  );
}
function Spark({ bars, at, start, sea }: { bars: Bar[]; at: number; start: number; sea: boolean }) {
  if (!bars.length) return null;
  let sum = 0;
  const x = (t: number) => clamp((t - start) / (168 * H), 0, 1) * 130 + 1;
  const heights = bars.map((b) =>
    sea ? b.value : (sum += (b.value * (Math.min(b.end, start + 168 * H) - Math.max(b.start, start))) / H),
  );
  const max = Math.max(0.01, ...heights);
  let d = sea ? "" : "M1 42";
  for (const [i, b] of bars.entries()) {
    const gap = i > 0 && bars[i - 1].end !== b.start;
    d +=
      (!d || gap ? "M" : "L") + x(sea ? b.start : b.end).toFixed(1) + " " + (42 - (heights[i] * 36) / max).toFixed(1);
  }
  return (
    <svg className="f-spark" viewBox="0 0 132 46" aria-hidden>
      <path stroke="#31414e" strokeDasharray="2 3" d="M1 6H131M1 24H131M1 42H131" />
      <path stroke="var(--ice-text)" strokeWidth="1.4" fill="none" d={d} />
      <path stroke="var(--orange)" d={"M" + x(at) + " 1v44"} />
    </svg>
  );
}

export function reading(p: TelemetryProps) {
  const sea = !!p.place.spot;
  const value = sea ? surfQty(p.wave, p.unit) : snowQty(p.totals[p.level], p.unit);
  const suffix = value === "—" || value === "Flat" ? "" : sea ? p.unit : metric(p.unit);
  const label = sea ? "Surf height" : names[p.level] + " · " + modes[p.span];
  return { value, label, suffix };
}

function Sea({ place, unit, wave, energy, at, local }: TelemetryProps) {
  if (!wave || !place.spot) return <p>Waiting for a valid wave forecast.</p>;
  const { wind, tide } = wave.cond;
  const dominant = energy?.sources.find((source) => source.kj > 0);
  const train = dominant?.train;
  const kJ = energyNumber(energy?.kj);
  return (
    <>
      <div className="f-levels">
        <div>
          <span>Energy</span>
          <strong>
            {kJ} {kJ !== "—" && <small>kJ</small>}
          </strong>
          <small>Est. · 10 s</small>
        </div>
        <div>
          <span>{dominant?.label ?? "Period"}</span>
          <strong>{train ? Math.round(train.tp) + " s" : "—"}</strong>
          <small>{train ? "From " + direction(train.dp) : "—"}</small>
        </div>
        <div>
          <span>Tide</span>
          <strong>{tide ? heightLabel(tide.height_m * FT, unit) : "—"}</strong>
          <small>{tide && tide.phase !== "any" ? tide.phase : "—"}</small>
        </div>
      </div>
      <div className="f-subhead">
        <strong>
          {local.stamp(at)} {local.zone(at)}
        </strong>
        <small>Break estimate</small>
      </div>
      <Fact icon="Surf" value={TIER_WORD[tierFor(wave.result.score)]}>
        {faceRangeLabel(wave.result.faceRange, unit) ?? "Surf quality"}
      </Fact>
      <Fact icon="wind" value={wind ? Math.round(wind.speed_kts) + " kt " + direction(wind.dir_from_deg) : "—"}>
        {wind ? assessWind(place.spot, wind).label : "Wind"}
      </Fact>
      {wind?.gust_kts != null && (
        <Fact icon="wind" value={Math.round(wind.gust_kts) + " kt"}>
          Gusts
        </Fact>
      )}
      <div className="f-kicker">Offshore components · from</div>
      {energy?.sources.map(({ train: t, label, kj }, i) => (
        <div className="f-source" key={i}>
          <span>
            <b>{label}</b>
            <small>
              {heightLabel(t.hs * FT, unit)} · {Math.round(t.tp)} s · {direction(t.dp)}
            </small>
          </span>
          <strong>{energyLabel(kj)}</strong>
        </div>
      ))}
      {!energy?.sources.length && <p>No resolved swell trains at this hour.</p>}
    </>
  );
}

function Snow(p: TelemetryProps) {
  const { local, level, elevations, selectLevel, totals, unit, at, rate, weather, line } = p;
  const sample = sampleWeather(weather, p.place);
  const summit = higherSummitsForecast(p.place.id);
  const u = metric(unit);
  return (
    <>
      <div className="f-levels" role="group" aria-label="Mountain elevation">
        {levels.map((i) => (
          <button key={i} aria-pressed={level === i} onClick={() => selectLevel(i)}>
            <span>{names[i]}</span>
            <strong>
              {snowQty(totals[i], unit)} <small>{totals[i] != null ? u : ""}</small>
            </strong>
            <small>{elevationText(elevations[i], unit)}</small>
          </button>
        ))}
      </div>
      <div className="f-subhead">
        <strong>
          {local.stamp(at)} {local.zone(at)}
        </strong>
        <small>
          {weather
            ? "GFS · " +
              (local.day(weather.time) === local.day(at) ? local.time(weather.time) : local.stamp(weather.time))
            : "GFS unavailable"}
        </small>
      </div>
      <Fact icon="layers" value={rate ? snowQty(rate.value, unit, true) + " " + u + "/h" : "—"}>
        {names[level]} rate
      </Fact>
      {rate && (
        <small className="f-annotation">
          Mean · {readingLabel(rate, local)} {local.zone(rate.end)}
        </small>
      )}
      <Fact icon="Snow" value={sample ? (phase[sample.phase] ?? "—") : "—"}>
        Precipitation
      </Fact>
      <Fact icon="peak" value={elevationText(line?.value, unit)}>
        Rain / snow{line && line.time !== at ? " · " + local.time(line.time) : ""}
      </Fact>
      <Fact icon="thermo" value={elevationText(sample?.ice, unit)}>
        Freezing level
      </Fact>
      <Fact icon="wind" value={sample ? Math.round(sample.speed) + " kt " + direction(sample.dir) : "—"}>
        10 m grid wind
      </Fact>
      {summit && (
        <a className="f-peak-check" href={summit} target="_blank" rel="noopener noreferrer">
          Summit winds can be much stronger.
          <span>Higher Summits Forecast ↗</span>
        </a>
      )}
      {sample && (
        <Fact icon="gauge" value={Math.round(sample.pressure) + " hPa"}>
          Sea-level pressure
        </Fact>
      )}
      {sample && line && line.value > sample.ice && (
        <p className="f-alert">Snow line above the GFS freezing level. Check sources.</p>
      )}
    </>
  );
}

export function Details(p: TelemetryProps) {
  const { place, level, weather, at, period, wave, open, local } = p;
  const barometer = sampleWeather(weather, place);
  const { value, label, suffix } = reading(p);
  const saved = useStars().includes(place.id);
  const canOpen = !!place.spot || !!place.mountain?.page;
  const run = place.spot ? p.data.revision : p.snow?.run;
  const url = reportUrl(place.id, !!place.spot, at, p.span, level, p.start, run);
  return (
    <article className="f-readings">
      <div className="f-place">
        <button className="f-name" onClick={() => open("pick")}>
          <span className="f-kicker">{place.region}</span>
          <strong>
            {place.name} <Icon name="down" />
          </strong>
        </button>
        {canOpen && (
          <button
            aria-label={(saved ? "Remove from" : "Add to") + " favorites"}
            className="f-star"
            aria-pressed={saved}
            onClick={() => toggleStar(place.id)}
          >
            <Icon name="Saved" />
          </button>
        )}
      </div>
      <div className="f-hero">
        <div>
          <div className="f-kicker">{label}</div>
          <strong>
            {value}
            <small>{suffix}</small>
          </strong>
        </div>
        <Spark bars={p.bars} sea={!!place.spot} at={at} start={p.start} />
      </div>
      <div className="f-window">
        {place.spot
          ? local.stamp(at) + " " + local.zone(at) + (wave ? " · Face height" : "")
          : period
            ? local.window(period) + " " + local.zone(period.end) + (period.partial ? " · Partial" : "")
            : "Window outside forecast"}
      </div>
      {p.notice && <p className="f-alert">{p.notice}</p>}
      {place.spot ? <Sea {...p} /> : <Snow {...p} />}
      {place.spot && weather && barometer && (
        <Fact icon="gauge" value={Math.round(barometer.pressure) + " hPa"}>
          Pressure · {local.time(weather.time)}
        </Fact>
      )}
      <div className="f-actions">
        <button onClick={() => open("compare")}>
          <Icon name="layers" />
          Compare
        </button>
        <button onClick={() => open("sensors")}>
          <Icon name="cam" />
          Sensors
        </button>
      </div>
      <button onClick={() => open("receipt")} className="f-source-button">
        <Icon name="info" />
        {place.spot ? "Swell sources & energy" : names[level] + " range & sources"}
        <Icon name="next" />
      </button>
      {canOpen && (
        <a href={url} className="f-report">
          Full {place.spot ? "surf" : "mountain"} report <Icon name="next" />
        </a>
      )}
    </article>
  );
}

// Only mounted when the skier opens Sources. The atmosphere uses discrete
// model steps, so match the agency forecast to the actual wind field time.
function MountainComparison({ p, now }: { p: TelemetryProps; now: number }) {
  const { place, weather, local, unit } = p;
  const result = useMountainWeather(place.mountain ?? null);
  const wx = result.state === "ok" ? result.data : null;
  const grid = sampleWeather(weather, place);
  const at = grid && weather ? weather.time : p.at;
  const hour = wx && pointHourAt(wx, at, now);
  const summit = higherSummitsForecast(place.id);
  const speed = grid ? Math.round(Math.hypot(grid.u, grid.v) * 2.23694) : null;
  return (
    <>
      <div className="f-kicker">Wind · {local.stamp(at)} {local.zone(at)}</div>
      <Fact icon="wind" value={speed === null ? "—" : speed && grid ? direction(grid.dir) + " " + speed + " mph" : "Calm"}>
        Regional grid
      </Fact>
      {result.state === "loading" ? <p role="status">Checking local wind…</p> :
        <Fact icon="peak" value={hour?.wind ? [hour.windDir, hour.wind].filter(Boolean).join(" ") : "—"}>
          {wx?.source === "nws" ? "NWS point" : wx ? "ECCC town" : "Local forecast"}
        </Fact>}
      {grid && <Fact icon="Snow" value={phase[grid.phase] ?? "—"}>Grid precipitation</Fact>}
      {hour?.short && <p><strong>{wx?.source === "nws" ? "NWS outlook" : "ECCC outlook"}</strong> · {hour.short}</p>}
      <p>
        {wx && <><a href={wx.page} target="_blank" rel="noopener noreferrer">{wx.sourceWord}</a>
          {wx.elevM != null && " · grid elevation " + elevationText(wx.elevM, unit)}.{" "}</>}
        {wx && !hour?.wind && "No local wind forecast for this hour. "}
        Exposed summits can be much windier than the forecast below them. The grid can miss local ice and mixed precipitation.
        {summit && <> <a href={summit} target="_blank" rel="noopener noreferrer">Higher Summits Forecast ↗</a></>}
      </p>
    </>
  );
}

export function Receipt(p: TelemetryProps & { now: number }) {
  const { place, unit, level, at, local, index, snow, data, wave } = p;
  const series = snow && place.mountain ? snowPointSeries(snow, place.id) : null;
  const u = metric(unit);
  const atm = index?.atmosphere;
  const t = local.stamp(at) + " " + local.zone(at);
  return (
    <>
      <div className="f-kicker">
        {place.name} · {t}
      </div>
      {place.spot ? (
        <>
          <Fact icon="Surf" value={cycle(data.ww3?.index.cycle)}>
            GFS-Wave
          </Fact>
          <Fact icon="layers" value={wave?.cond.blend ? cycle(data.ecmwf?.cycle) : "Not used"}>
            ECMWF WAM
          </Fact>
          <Fact
            icon="wind"
            value={wave?.cond.wind?.source === "hrrr" ? cycle(data.hrrr?.index.cycle) : wave?.cond.wind ? "GFS" : "—"}
          >
            Wind · {wave?.cond.wind?.source === "hrrr" ? "HRRR" : "model"}
          </Fact>
          {wave?.cond.tide && (
            <>
              <Fact icon="gauge" value={heightLabel(wave.cond.tide.height_m * FT, unit)}>Predicted tide</Fact>
              <p>
                NOAA station {place.spot.tide.station_id} · relative to mean lower low water.
                Wind and pressure can shift actual water levels.
              </p>
            </>
          )}
          {wave?.cond.calibration && (
            <Fact icon="gauge" value={wave.cond.calibration.applied.toFixed(2) + "×"}>
              Buoy adjustment · {wave.cond.calibration.buoy}
            </Fact>
          )}
          <p>
            The regional chart shows offshore waves. The local forecast estimates breaking wave faces after accounting
            for direction and shelter. Times between model steps use interpolation.
          </p>
          {data.ww3?.index.outer === "global.0p25" && (
            <p>
              Beyond the Atlantic grid, the chart uses the same NOAA run’s ¼° global waves. Heights use
              interpolated wave energy. Periods use the nearest three-hour peak. Break forecasts stay on the coastal grid.
            </p>
          )}
          <p>
            Energy estimates compare a metre of crest over 10 seconds, using each wave component’s height, period and
            exposure to this break. The seafloor view traces the leading component over NOAA bathymetry. Crest spacing
            and motion are illustrative.
          </p>
        </>
      ) : (
        <>
          <Fact icon="Snow" value={cycle(index?.inputs.nbm.cycle)}>
            {index?.source ?? "Snow model"}
          </Fact>
          <Fact icon="layers" value={cycle(index?.inputs.gfs.cycle)}>
            GFS inputs
          </Fact>
          {index && index.inputs.fill.source !== "none" && (
            <Fact icon="peak" value={cycle(index.inputs.fill.cycle)}>
              Gap fill · {index.inputs.fill.source.toUpperCase()}
            </Fact>
          )}
          {index && (
            <p>
              Built {local.stamp(Date.parse(index.built_at))} {local.zone(Date.parse(index.built_at))}.{" "}
              {snowSamplingNote(index.method.id, series?.flag)}{" "}Regional shading and
              elevation samples can differ. Totals between model steps use proportional amounts. Rates are averages over
              the indicated interval.
            </p>
          )}
          {place.mountain && <MountainComparison p={p} now={p.now} />}
          <div className="f-kicker">
            {names[level]} · estimated range · {u}
          </div>
          {series &&
            (["24h", "72h"] as const).map((k) => {
              const w = series.windows[k],
                start = Date.parse(w.start),
                end = Date.parse(w.end);
              const range = snowRange(series, k, level);
              return (
                <div key={k} className="f-range">
                  <strong>
                    {k} · {local.window({ start, end, partial: false })} {local.zone(end)}
                  </strong>
                  {range ? (
                    <>
                      <div>
                        {range.map((x, i) => (
                          <span key={i}>
                            {["Low", "Middle", "High"][i]} <b>{snowQty(x, unit)}</b>
                          </span>
                        ))}
                      </div>
                      <small>NBM liquid inputs · {cycle(w.source?.cycle)}</small>
                    </>
                  ) : (
                    <p>Range unavailable</p>
                  )}
                </div>
              );
            })}
          <p>
            These fixed windows use liquid precipitation percentiles converted to snow. Rain and mixed precipitation can
            change the outcome. A calibrated seven-day snowfall range and agreement score are unavailable.
          </p>
        </>
      )}
      {atm && (
        <>
          <div className="f-kicker">Storm Mode</div>
          <Fact icon="gauge" value={cycle(atm.cycle)}>
            GFS · projected lows
          </Fact>
          <p>
            Lines follow forecast pressure minima. Where available, shading shows the spread of nearby GEFS lows at
            sampled leads. These are forecast scenarios. They carry no storm warning or arrival probability.
          </p>
          <p>
            Wind and precipitation type are grid estimates. A rain/snow line requires precipitation. The GFS freezing
            level measures the height of 0°C air and can differ from that transition.
          </p>
        </>
      )}
      <div className="f-kicker">Attribution</div>
      {p.blended && (
        <p>
          <EcmwfCredit />
        </p>
      )}
      <p>
        <a href="https://www.openstreetmap.org/copyright">© OpenStreetMap contributors</a> · OpenSkiMap · Natural Earth
        · Terrain Tiles on AWS · NH GRANIT · NOAA / NCEP ·{" "}
        {place.spot ? "NOAA NCEI Coastal Relief Model · NDBC · CDIP · NERACOOS" : index?.credits.join(" · ")} ·{" "}
        <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>
      </p>
      {!!place.mountain && (
        <p>
          <a href="/about#alpine">3D terrain and imagery</a> · USGS 3DEP · NRCan HRDEM · USDA NAIP · Québec MRNF ·
          ESA WorldCover 2021
        </p>
      )}
      <a href="/about#sources" className="f-report">
        All sources <Icon name="next" />
      </a>
    </>
  );
}

function Ground({ place, level, unit, now }: TelemetryProps & { now: number }) {
  const [past, set] = useState<MountainPast | null | undefined>();
  const status = useResortStatus(place.mountain?.kind === "ski" ? place.id : null);
  useEffect(() => {
    if (!place.mountain?.page) return;
    const ctl = new AbortController();
    loadPast(place.id, ctl.signal)
      .catch(() => null)
      .then((r) => {
        if (!ctl.signal.aborted) set(r);
      });
    return () => ctl.abort();
  }, [place]);
  const depth = latestDepth(past ?? null);
  const fresh = past?.days.findLast((d) => d.new_in?.[level] != null);
  return (
    <>
      {place.mountain?.kind === "ski" && <ResortReportBlock mountain={place.mountain} st={status} now={now} />}
      <div className="f-kicker">{names[level]} · ground analysis</div>
      {depth?.depth_in?.[level] != null && (
        <>
          <Fact icon="layers" value={snowQty(depth.depth_in[level], unit) + " " + metric(unit)}>
            Estimated depth
          </Fact>
          <small>
            {depth.depth_source} · {depth.date}
          </small>
        </>
      )}
      {fresh && (
        <>
          <Fact icon="Snow" value={snowQty(fresh.new_in?.[level], unit) + " " + metric(unit)}>
            New snow · 24 h
          </Fact>
          <small>
            {fresh.new_source} · ending {fresh.date} 12Z
          </small>
        </>
      )}
      {!fresh && !depth && (
        <p>
          {past === undefined && place.mountain?.page
            ? "Checking ground coverage…"
            : "No local ground analysis available."}
        </p>
      )}
      {(fresh || depth) && <p>Regional estimates can differ from resort measurements.</p>}
      <a href="/crew/mountains" className="f-row">
        <span>Crew reports</span>
        <small>
          Last 6 hours <Icon name="next" />
        </small>
      </a>
    </>
  );
}

export function Sensors(p: TelemetryProps & { now: number }) {
  const { place, stations, local, unit } = p;
  // Read just the scan index while the observations drawer is open. Radar
  // lives on a separate observed clock, never at the forecast cursor.
  const { radar, failed } = useRadar(true);
  const scan = radar?.frames.at(-1)?.t;
  const observed =
    scan != null && radar && radar.ageMin >= 0 && radar.ageMin < RADAR_STALE_MIN
      ? local.time(scan) + " " + local.zone(scan)
      : radar || failed
        ? "Unavailable"
        : "Checking…";
  return (
    <>
      <div className="f-kicker">{place.name} · observations</div>
      <div className="f-camera">
        <Webcam place={place} />
        <span>No playable camera nearby.</span>
      </div>
      <p>
        Camera time comes from its operator and may be unavailable. Observations stay at their recorded time during
        playback.
      </p>
      <a
        className="f-row"
        href={"/?map=1&face=weather&" + (place.spot ? "spot" : "m") + "=" + encodeURIComponent(place.id)}
      >
        <span>
          <Icon name="Weather" />
          MRMS radar
        </span>
        <small>
          {observed}
          <Icon name="next" />
        </small>
      </a>
      {place.spot ? (
        <>
          <div className="f-kicker">Nearest reporting buoys · last 3 hours</div>
          {stations.slice(0, 6).map((s) => {
            const obs = s.latest!,
              time = Date.parse(obs.t),
              km = kmBetween(place, s);
            return (
              <div className="f-source" key={s.id}>
                <span>
                  <b>
                    {s.id} · {s.name}
                  </b>
                  <small>
                    {s.source} · {local.stamp(time)} {local.zone(time)} · {Math.round(unit === "m" ? km : km * 0.62137)}{" "}
                    {unit === "m" ? "km" : "mi"}
                  </small>
                </span>
                <span>
                  <b>{obs.hs_m == null ? "—" : heightLabel(obs.hs_m * FT, unit)}</b>
                  <small>
                    {obs.tp_s ? obs.tp_s + " s" : ""} {obs.dir_deg == null ? "" : direction(obs.dir_deg)}
                  </small>
                </span>
              </div>
            );
          })}
          {!stations.length && <p>No recent offshore readings available.</p>}
          <p>Buoys measure offshore significant height. The break forecast estimates surf faces at the beach.</p>
        </>
      ) : (
        <Ground {...p} key={place.id} />
      )}
    </>
  );
}
