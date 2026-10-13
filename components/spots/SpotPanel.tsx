"use client";
/**
 * "Why this score": the selected hour's rating with its reasons, the five component bars, the swell trains in deep water,
 * wind and tide, the bottom profile, the blend and calibration notes and the associated buoys' latest observations. Black
 * glass like the rest of the spot page (spot-page.css); heights in the viewer's unit (lib/units); one rating vocabulary
 * (TIER / TIER_WORD / tierFor, the word plus the score).
 */
import Link from "next/link";
import type { CSSProperties } from "react";
import { buoyFresh, type BathySpot, type NdbcBuoy } from "@/lib/cache";
import { TIER, TIER_WORD, WIND_ALIGN, tierFor } from "@/lib/colors";
import { faceLabel, heightLabel } from "@/lib/display";
import { assessWind, type ScoreBreakdown, type Spot, type Conditions } from "@/lib/quality";
import { useUnit, type Unit } from "@/lib/units";
import "./spot-page.css";

const M_TO_FT = 3.28084;
const vars = (o: Record<string, string | number>) => o as CSSProperties;
const compass = (d: number) => ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"][Math.round((((d % 360) + 360) % 360) / 22.5) % 16];
/** metres → a height in the viewer's unit ("3.3 ft" / "1.0 m") */
const hm = (m: number, unit: Unit) => heightLabel(m * M_TO_FT, unit);
type WindLabel = ReturnType<typeof assessWind>["label"];
const windColor = (l: WindLabel) => (l === "offshore" || l === "cross-off" || l === "glassy" ? WIND_ALIGN.offshore : l === "cross" ? WIND_ALIGN.cross : l === "cross-on" || l === "onshore" ? WIND_ALIGN.onshore : WIND_ALIGN.light);

/**
 * Open-Meteo's CC BY 4.0 terms for its ECMWF data: a link next to wherever the data are shown, a link to the licence and what was
 * changed. Render it wherever blended heights appear (usesEcmwf / cond.blend).
 */
export function EcmwfCredit({ className, style, linkStyle }: { className?: string; style?: CSSProperties; linkStyle?: CSSProperties }) {
  const a = { target: "_blank", rel: "noopener noreferrer", className: "underline", style: linkStyle };
  return (
    <span className={className} style={style} data-credit="open-meteo">
      <a href="https://open-meteo.com/" {...a}>Weather data by Open-Meteo.com</a> · <a href="https://creativecommons.org/licenses/by/4.0/" {...a}>CC BY 4.0</a> ·
      ECMWF WAM, blended 50/50 with NOAA GFS-Wave
    </span>
  );
}

function Bar({ label, v }: { label: string; v: number }) {
  const pct = Math.round(Math.max(0, Math.min(1, v)) * 100);
  return (
    <div className="sp-bar-row" role="img" aria-label={`${label} ${pct} of 100`}>
      <span>{label}</span>
      <div className="sp-bar-track"><div className="sp-bar-fill" style={{ width: `${pct}%` }} /></div>
      <span>{pct}</span>
    </div>
  );
}

/** The bottom under the break, from the shoreline out: depth from NOAA CRM transects, cyan on dark. */
function Profile({ b }: { b: BathySpot }) {
  const pts = (b.profile ?? []).filter((p): p is [number, number] => p[1] != null);
  if (pts.length < 3) return null;
  const W = 260, H = 60, maxD = Math.max(...pts.map((p) => p[1]), 1), maxX = pts[pts.length - 1][0];
  const path = pts.map(([x, d], i) => `${i ? "L" : "M"}${(x / maxX) * W},${(d / maxD) * H}`).join(" ");
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="sp-profile" role="img" aria-label={`Bottom profile: ${maxD.toFixed(0)} m deep at ${maxX / 1000} km`}>
      <path d={`${path} L${W},${H} L0,${H} Z`} fill="rgba(127,211,239,.18)" />
      <path d={path} stroke="#7fd3ef" strokeWidth={1.5} fill="none" vectorEffect="non-scaling-stroke" />
      <text x={2} y={11} fontSize={11} fontWeight={700} fill="#9fb1bc">0 m</text>
      <text x={W - 2} y={11} fontSize={11} fontWeight={700} fill="#9fb1bc" textAnchor="end">{maxD.toFixed(0)} m deep at {maxX / 1000} km</text>
    </svg>
  );
}

export default function SpotPanel({ spot, result, cond, buoys, bathy, onClose, hideClose = false }:
  { spot: Spot; result: ScoreBreakdown; cond: Conditions; buoys: Array<[string, NdbcBuoy | undefined]>; bathy: BathySpot | null; onClose: () => void; hideClose?: boolean }) {
  const unit = useUnit();
  const tier = tierFor(result.score);
  const wind = assessWind(spot, cond.wind);
  return (
    <aside className="sp-card nesurf-glass sp-panel">
      <header className="sp-panel-head">
        <div>
          <h2>Why this score</h2>
          <p>{spot.name}</p>
          <small>{spot.area ?? spot.state} · {spot.break_type} · faces {compass(spot.facing_deg)}</small>
        </div>
        {!hideClose && <button type="button" onClick={onClose} className="nesurf-glass-btn sp-close hit44" aria-label="Close">✕</button>}
      </header>

      <div className="sp-score">
        <div className="sp-score-num" data-tier={tier} style={vars({ "--c": TIER[tier] })} aria-label={`Score ${result.score} of 100`}>{result.score}</div>
        <div className="sp-score-txt">
          <div className="sp-rating"><span className="sp-chip" data-tier={tier} style={vars({ "--c": TIER[tier] })}>{TIER_WORD[tier]}</span><span>{result.score}/100</span></div>
          <div className="sp-faces">{faceLabel(result.available === false ? null : result.face_ft, unit)} estimated faces</div>
          <small>deep water {hm(result.usable_hs_m, unit)} usable · {result.nearshore.breaker}{result.nearshore.xi !== null ? ` (ξ ${result.nearshore.xi.toFixed(2)})` : ""}</small>
        </div>
      </div>

      {!hideClose && <Link href={`/spots/${spot.id}`} className="sp-more">7-day forecast →</Link>}

      {result.reasons.length > 0 && <ul className="sp-reasons">{result.reasons.map((r) => <li key={r}>{r}</li>)}</ul>}

      <section className="sp-bars" aria-label="Score components">
        <Bar label="angle" v={result.components.swell_angle} />
        <Bar label="size" v={result.components.swell_size} />
        <Bar label="period" v={result.components.swell_period} />
        <Bar label="wind" v={result.components.wind} />
        <Bar label="tide" v={result.components.tide} />
      </section>

      <section className="sp-sec">
        <h3>Swell trains · deep water</h3>
        {cond.trains.length === 0 ? <p className="sp-note">none</p> : (
          <table className="sp-table"><tbody>
            {cond.trains.map((t, i) => (
              <tr key={i} data-dominant={t === result.dominant || undefined}>
                <td>{t.kind === "windsea" ? "wind sea" : `swell ${i + 1}`}</td>
                <td>{hm(t.hs, unit)}</td><td>{t.tp.toFixed(0)} s</td>
                <td>{compass(t.dp)} {Math.round(t.dp)}°</td>
              </tr>))}
          </tbody></table>)}
      </section>

      <div className="sp-two">
        <section className="sp-sec">
          <h3>Wind</h3>
          <p><i className="sp-dot" style={vars({ "--c": windColor(wind.label) })} aria-hidden="true" />{cond.wind ? `${cond.wind.speed_kts.toFixed(0)} kt ${compass(cond.wind.dir_from_deg)}${wind.label === "unknown" ? "" : ` ${wind.label}`}` : "n/a"}</p>
          {cond.wind?.source === "gfs" && <small>GFS-Wave wind (beyond the HRRR&apos;s 48 h; 16 km, coarser near the coast)</small>}
          <small>offshore = {compass(spot.wind.offshore_deg)}</small>
        </section>
        <section className="sp-sec">
          <h3>Tide</h3>
          <p><i className="sp-dot" style={vars({ "--c": "#9fcbe0" })} aria-hidden="true" />{cond.tide ? `${cond.tide.state} · ${cond.tide.phase} · ${hm(cond.tide.height_m, unit)}` : "n/a"}</p>
          <small>likes {spot.tide.preferred.join("/")}{spot.tide.avoid?.length ? `, avoid ${spot.tide.avoid.join("/")}` : ""}</small>
        </section>
      </div>

      {bathy && (
        <section className="sp-sec">
          <h3>Bottom · NOAA CRM</h3>
          <p className="sp-note" style={{ color: "#c7d6de", fontWeight: 600 }}>slope {bathy.slope_tan !== null ? `1:${Math.round(1 / bathy.slope_tan)}` : "n/a"} · {bathy.quality}{bathy.has_bar ? " · sandbar" : ""}
            {bathy.marker_note && bathy.marker_note !== "marker at shoreline" ? ` · ${bathy.marker_note}` : ""}</p>
          <Profile b={bathy} />
        </section>
      )}
      {cond.blend && (
        <p className="sp-note">
          Deep-water height: GFS-Wave {hm(cond.blend.gfs_hs, unit)} and ECMWF {hm(cond.blend.ecmwf_hs, unit)} averaged (×{cond.blend.factor.toFixed(2)}; periods and directions GFS-Wave).{" "}
          <EcmwfCredit />
        </p>
      )}
      {cond.calibration && (
        <p className="sp-note">
          Buoy {cond.calibration.buoy} correction ×{cond.calibration.applied.toFixed(2)} at {Math.round(cond.calibration.lead_h)} h: ×{cond.calibration.factor.toFixed(2)}{" "}
          {cond.calibration.weight >= 1 ? "at full strength" : cond.calibration.weight > 0 ? `faded to ${Math.round(cond.calibration.weight * 100)}%` : "faded out"} (full to 12 h, none from 48 h)
        </p>
      )}
      <section className="sp-sec">
        <h3>Associated buoys · latest observed</h3>
        <div className="sp-buoys">
          {buoys.length === 0 && <p className="sp-note">none listed</p>}
          {buoys.map(([id, b]) => (
            <div key={id}>
              <span>{id}</span>
              <span>{!b ? "no data" : !buoyFresh(b) ? "stale or unavailable" : `${hm(b.wvht_m ?? 0, unit)} @ ${b.dpd_s ?? "–"} s ${b.mwd_deg != null ? compass(b.mwd_deg) : ""}`}</span>
            </div>))}
        </div>
      </section>
    </aside>
  );
}
