"""Canada fill gate (DESIGN 4.6 "Fill source"; family f3 of DESIGN 4.3): Canadian GEM models vs ECMWF and GFS as the QPF source
outside / at the edge of NBM, scored on the 2025-26 backtest events without CaSPAr. Owned by the C-canada-fill task.

Data: Open-Meteo previous-runs API [V docs https://open-meteo.com/en/docs/previous-runs-api, read 2026-10-02]
  endpoint  https://previous-runs-api.open-meteo.com/v1/forecast
  "_previous_day1 is the value that was predicted 24 hours before valid time, _previous_day2 48 hours before, and so on up to
  day 7"; most models archived from January 2024. Terms [V https://open-meteo.com/en/terms]: free non-commercial use under
  10,000 calls/day, 5,000/hour, 600/minute; data under CC BY 4.0. Scoring only: nothing displayed uses it, so no map credit
  (listed in docs/snow-engine.md). The single-runs API (exact run times) starts 2026-04-02 [V docs], so it cannot serve 2025-26.

Probes [V .scratch/snow-backtest/openmeteo/probe_*.json, 2026-10-02]:
  * comma lists of latitude/longitude return a JSON list (one object per location); several `models` suffix each variable with
    `_<model>`; hourly precipitation in mm (preceding-hour sum [K: Open-Meteo convention]).
  * gem_hrdps_continental has day0..day1 and an all-null day2 (HRDPS runs end at 48 h) -> day N holds leads of about
    [24 N, 24 N + run interval) [I from the null pattern]; gem_regional has day0..day2; gem_seamless, ecmwf_ifs025, gfs_global
    have day0..day4+.
  * `gfs025` precipitation is null ("undefined" unit); `gfs_global` has values -> GFS = gfs_global [V probe].
  * pressure-level variables have NO `_previous_dayN` form (HTTP 400); the plain form (= day0, the latest run) works.

Like for like (task rule: the SAME phase/SLR treatment as our fill, never re-implemented):
  * every source's hourly QPF goes through `fill_snow_cm`, which calls the exact phase functions the compose fill side calls
    (compose.py "fill side": ramp about the column snow level x clip(Kuchera(Tmax above z), FILL_SLR), cfg.slr_min/max; no
    sleet), with ONE shared column for all sources: ECMWF IFS 0.25 on the fill's 6 levels (1000/925/850/700/600/500 hPa
    [V DESIGN 2]) from Open-Meteo day0. So the sources differ only in QPF. Deviation (reported): our live fill uses the forecast
    column at the forecast lead; a day0 column is shared here because Open-Meteo has no previous-day pressure levels.
  * lead mapping, identical for every source: the hourly value ending at t of use (event, L) takes day N = floor(mid lead / 24)
    where mid lead = t - 0.5 h - cycle. Day N is about 24 N + 0..5 h old, i.e. on average ~8.5 h fresher than our 12z cycle at
    the same N [I]; every source gets the same advantage, so the RANKING is fair, absolute MAE is optimistic.
  * HRDPS is scored two ways: `hrdps` alone where every hour of the use has N <= 1 (lead < 48 h), and `hrdps_ec` = HRDPS for
    N <= 1, ECMWF beyond (the live plan "HRDPS 0-48 h, then ECMWF"; a hard switch here, a time feather live).
  * "our ECMWF tp / GFS APCP fill": B5 has no fill predictions yet (preds/ empty on 2026-10-02) and the archive fetch is slow,
    so ECMWF = Open-Meteo `ecmwf_ifs025` (the same IFS 0.25 open-data product our fill reads [I]) and GFS = `gfs_global`.
    Deviation (reported).
"""
from __future__ import annotations

import argparse
import json
import math
import time
import urllib.parse
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Sequence

import numpy as np

from . import backtest as bt
from . import phase as ph
from .compose import FILL_SLR

OM_URL = "https://previous-runs-api.open-meteo.com/v1/forecast"
USER_AGENT = "ne-surf-research/1.0"
CACHE = bt.BT_ROOT / "openmeteo"
RESULTS = bt.RESULTS / "canada_fill"
# source name -> (Open-Meteo model, highest previous-day index used)
# (day 7 is the API's last previous day [V docs]; L48 of a 96 h window needs day 5)
MODELS = {"hrdps": ("gem_hrdps_continental", 1), "rdps": ("gem_regional", 2), "gem": ("gem_seamless", 7),
          "ecmwf": ("ecmwf_ifs025", 7), "gfs": ("gfs_global", 7)}
COLUMN_MODEL = "ecmwf_ifs025"
LEVELS_HPA = (1000, 925, 850, 700, 600, 500)     # the fill's 6 levels [V DESIGN 2, work/ec_f24.index]
FEATHER_KM = 75.0                                # DESIGN 2 feather band
REF = "ecmwf"                                    # DESIGN 4.6: ECMWF stays unless another is better (90% CI excludes 0)
GATE_MIN_COVER = 0.9                             # [I] a gated candidate must cover 90% of ECMWF's rows
GATE_MIN_EVENTS = 5                              # [I] and at least 5 events
BATCH = 50                                       # locations per request [I: polite; keeps URLs < 8 kB]
PAUSE_S = 20.0                                   # between requests: one 49-location request weighs ~200 calls of the 600/min limit [V HTTP 429 "Minutely API request limit exceeded" at 2 s]


def precip_var(day: int) -> str:
    return "precipitation" if day == 0 else f"precipitation_previous_day{day}"


def column_vars() -> list[str]:
    return [f"{v}_{p}hPa" for v in ("temperature", "relative_humidity", "geopotential_height") for p in LEVELS_HPA]


def hourly_vars() -> list[str]:
    days = max(d for _, d in MODELS.values())
    return [precip_var(d) for d in range(days + 1)] + column_vars()


def day_index(mid_lead_h: float) -> int:
    """Previous-day bucket for an hourly value whose interval midpoint is `mid_lead_h` after the cycle."""
    return int(math.floor(mid_lead_h / 24.0))


def target_mask(st: bt.Stations, edge_km: np.ndarray, feather_km: float = FEATHER_KM) -> tuple[np.ndarray, np.ndarray]:
    """(outside, band): core stations outside NBM, and core NBM stations within `feather_km` of the edge (0 < d < feather)."""
    core = st.core
    outside = core & ~st.in_nbm
    band = core & st.in_nbm & (edge_km > 0) & (edge_km < feather_km)
    return outside, band


def station_edge_km(st: bt.Stations) -> np.ndarray:
    """Distance inside the NBM edge (km) at each station, nearest E pixel of the cached NBM statics (nbm.nbm_statics)."""
    from . import nbm
    from .grid import E
    _, edge = nbm.nbm_statics()
    i, j = E.nearest(st.lon, st.lat)
    return np.asarray(edge, dtype=np.float64)[j, i]


# ---------------------------------------------------------------- fetching (cached, polite)

def _url(lats: Sequence[float], lons: Sequence[float], hourly: Sequence[str], models: Sequence[str], d0: str, d1: str) -> str:
    q = {"latitude": ",".join(f"{a:.4f}" for a in lats), "longitude": ",".join(f"{a:.4f}" for a in lons),
         "hourly": ",".join(hourly), "models": ",".join(models), "start_date": d0, "end_date": d1, "timezone": "GMT"}
    return OM_URL + "?" + urllib.parse.urlencode(q, safe=",")


def _get_json(url: str, tries: int = 5, timeout: float = 60.0, log=print):
    """GET JSON with requests (certifi CA bundle; the python.org urllib has no CA store here [V CERTIFICATE_VERIFY_FAILED])."""
    import requests
    last = None
    for k in range(tries):
        try:
            r = requests.get(url, headers={"User-Agent": USER_AGENT}, timeout=timeout)
            if r.status_code == 200:
                return r.json()
            if r.status_code == 400:                # bad request: do not retry
                raise ValueError(f"Open-Meteo 400: {r.text[:300]}")
            last = f"HTTP {r.status_code}: {r.text[:300]}"   # 429 / 5xx: back off
        except requests.RequestException as e:      # network
            last = f"{type(e).__name__}: {e}"
        log(f"  retry {k + 1}/{tries}: {last}")
        time.sleep(30.0 * (k + 1))          # 429 says "try again in one minute"
    raise RuntimeError(f"Open-Meteo failed: {last}")


def event_dates(ev: bt.Event) -> tuple[str, str]:
    """Calendar dates (UTC) covering the window (start, end]: the first hourly value ends at start + 1 h."""
    a = ev.start + timedelta(hours=1)
    return a.strftime("%Y-%m-%d"), ev.end.strftime("%Y-%m-%d")


def fetch_event(ev: bt.Event, st: bt.Stations, idx: Sequence[int], cache: Path = CACHE, log=print) -> dict:
    """Both requests (precipitation of every model; ECMWF column) for the stations `idx`, in batches of BATCH, cached as JSON.
    Returns {"precip": [location objects...], "column": [...]} in `idx` order."""
    cache.mkdir(parents=True, exist_ok=True)
    d0, d1 = event_dates(ev)
    days = max(d for _, d in MODELS.values())
    kinds = {"precip": ([precip_var(d) for d in range(days + 1)], [m for m, _ in MODELS.values()]),
             "column": (column_vars(), [COLUMN_MODEL])}
    out = {}
    idx = list(idx)
    for kind, (hv, models) in kinds.items():
        locs = []
        for b in range(0, len(idx), BATCH):
            part = idx[b:b + BATCH]
            key = f"{ev.id}_{kind}{days if kind == 'precip' else ''}_{d0}_{d1}_" + _ids_hash([st.ids[i] for i in part])
            p = cache / f"{key}.json"
            if p.exists():
                data = json.loads(p.read_text())
            else:
                url = _url(st.lat[part], st.lon[part], hv, models, d0, d1)
                log(f"  GET {ev.id} {kind} {len(part)} locations {d0}..{d1}")
                data = _get_json(url, log=log)
                data = data if isinstance(data, list) else [data]
                if len(data) != len(part):
                    raise ValueError(f"{ev.id} {kind}: {len(data)} objects for {len(part)} locations")
                p.write_text(json.dumps({"ids": [st.ids[i] for i in part], "url": url, "data": data}))
                data = json.loads(p.read_text())
                time.sleep(PAUSE_S)
            if data["ids"] != [st.ids[i] for i in part]:
                raise ValueError(f"cache {p.name}: station ids differ")
            locs += data["data"]
        out[kind] = locs
    return out


def _ids_hash(ids: Sequence[str]) -> str:
    import hashlib
    return hashlib.sha256(",".join(ids).encode()).hexdigest()[:10]


# ---------------------------------------------------------------- hourly series -> storm totals

def _key(obj: dict, var: str, model: str) -> str | None:
    h = obj.get("hourly", {})
    for k in (f"{var}_{model}", var):
        if k in h:
            return k
    return None


def series(obj: dict, var: str, model: str) -> np.ndarray:
    """Hourly values (NaN for null / missing variable)."""
    k = _key(obj, var, model)
    n = len(obj["hourly"]["time"])
    if k is None:
        return np.full(n, np.nan)
    return np.array([np.nan if v is None else float(v) for v in obj["hourly"][k]], dtype=np.float64)


def times(obj: dict) -> list[datetime]:
    return [datetime.fromisoformat(s).replace(tzinfo=timezone.utc) for s in obj["hourly"]["time"]]


def column(obj: dict, at: Sequence[datetime]) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """(t_k, rh_pct, gh_m), each (6, len(at)), of the shared ECMWF day0 column at the hours `at`."""
    tt = {t: k for k, t in enumerate(times(obj))}
    ix = [tt[t] for t in at]
    t = np.stack([series(obj, f"temperature_{p}hPa", COLUMN_MODEL)[ix] for p in LEVELS_HPA]) + 273.15   # degC -> K [V unit]
    rh = np.stack([series(obj, f"relative_humidity_{p}hPa", COLUMN_MODEL)[ix] for p in LEVELS_HPA])
    gh = np.stack([series(obj, f"geopotential_height_{p}hPa", COLUMN_MODEL)[ix] for p in LEVELS_HPA])
    return t, rh, gh


def fill_snow_cm(q_mm, z_m: float, t_k, rh_pct, gh_m, cfg=None) -> np.ndarray:
    """Snow (cm) from liquid QPF (mm) by the compose fill-side rule (compose.py "fill side", DESIGN 2): ramp about the column
    snow level (phase.snow_level_from_profile, floor None) x clip(clip(Kuchera(Tmax above z), FILL_SLR), slr_min, slr_max), no
    sleet. Same calls, constants and cfg fields as compose; mm x SLR / 25.4 = inches -> x 2.54 = cm."""
    from . import config as C
    from .compose import MM_PER_IN
    cfg = cfg or C.SnowConfig()
    q = np.asarray(q_mm, dtype=np.float64)
    sl = ph.snow_level_from_profile(t_k, rh_pct, gh_m, LEVELS_HPA, floor=None)
    z = np.full(q.shape, float(z_m))
    ps = ph.ramp(z, sl, cfg.ramp_w_m, cfg.ramp_offset_m)
    slr = np.clip(np.clip(ph.kuchera(ph.tmax_above(z, t_k, gh_m)), *FILL_SLR), cfg.slr_min, cfg.slr_max)
    return q * ps * slr / MM_PER_IN * 2.54


def use_hours(u: bt.Use) -> list[datetime]:
    """Valid times of the hourly values tiling (start, end]."""
    return [u.start + timedelta(hours=k) for k in range(1, u.hours + 1)]


def use_qpf(obj: dict, u: bt.Use, source: str) -> tuple[np.ndarray, np.ndarray]:
    """(hourly QPF mm, day index per hour) for one station object and use. NaN where the source has no value for that hour.
    `hrdps_ec`: HRDPS for day <= 1, ECMWF beyond (hard switch)."""
    hrs = use_hours(u)
    tt = {t: k for k, t in enumerate(times(obj))}
    ix = np.array([tt.get(t, -1) for t in hrs])
    mid = np.array([(t - u.cycle).total_seconds() / 3600.0 - 0.5 for t in hrs])
    day = np.floor(mid / 24.0).astype(int)
    q = np.full(len(hrs), np.nan)
    parts = [("hrdps", day <= 1), ("ecmwf", day > 1)] if source == "hrdps_ec" else [(source, np.ones(len(hrs), bool))]
    for src, sel in parts:
        model, dmax = MODELS[src]
        for d in np.unique(day[sel]):
            if d < 0 or d > dmax:
                continue
            s = series(obj, precip_var(int(d)), model)
            m = sel & (day == d) & (ix >= 0)
            q[m] = s[ix[m]]
    return q, day


SOURCES = ("ecmwf", "gfs", "hrdps", "hrdps_ec", "rdps", "gem")


def predict(events: Sequence[bt.Event], st: bt.Stations, idx: Sequence[int], cfg=None, fetch: bool = True,
            log=print) -> tuple[dict, dict]:
    """Storm totals (cm) per source: {source: {(event, lead): (n_station,) cm, NaN off-target}}, and liquid totals (mm) in the
    same shape under "liquid". `hrdps` is NaN for a use whose hours need day >= 2 (lead >= 48 h)."""
    pred = {s: {} for s in SOURCES}
    liq = {s: {} for s in SOURCES}
    n = len(st)
    for ev in events:
        if fetch:
            data = fetch_event(ev, st, idx, log=log)
        else:
            data = load_event(ev, st, idx)
        for u in [x for x in bt.uses([ev])]:
            hrs = use_hours(u)
            for s in SOURCES:
                pred[s][(ev.id, u.lead)] = np.full(n, np.nan)
                liq[s][(ev.id, u.lead)] = np.full(n, np.nan)
            for k, i in enumerate(idx):
                t_k, rh, gh = column(data["column"][k], hrs)
                for s in SOURCES:
                    q, _ = use_qpf(data["precip"][k], u, s)
                    if not np.isfinite(q).all() or not np.isfinite(t_k).all():
                        continue
                    pred[s][(ev.id, u.lead)][i] = float(fill_snow_cm(q, st.elev[i], t_k, rh, gh, cfg).sum())
                    liq[s][(ev.id, u.lead)][i] = float(q.sum())
    return pred, liq


def load_event(ev: bt.Event, st: bt.Stations, idx: Sequence[int], cache: Path = CACHE) -> dict:
    """Cached responses only (no network)."""
    d0, d1 = event_dates(ev)
    out = {}
    idx = list(idx)
    for kind in ("precip", "column"):
        locs = []
        for b in range(0, len(idx), BATCH):
            part = idx[b:b + BATCH]
            tag = max(d for _, d in MODELS.values()) if kind == "precip" else ""
            p = cache / f"{ev.id}_{kind}{tag}_{d0}_{d1}_{_ids_hash([st.ids[i] for i in part])}.json"
            locs += json.loads(p.read_text())["data"]
        out[kind] = locs
    return out


# ---------------------------------------------------------------- scoring (B5's API) and the gate (DESIGN 4.6)

def gate(deltas: dict, ref: str = REF) -> dict:
    """DESIGN 4.6: `ref` stays unless another source is better with a 90% CI excluding 0. `deltas`: source -> boot_delta_mae
    result of MAE(source) - MAE(ref). Among winners the lowest point delta is chosen."""
    win = {s: d for s, d in deltas.items() if s != ref and d.get("ci90") and d["point"] < 0 and d["ci90"][1] < 0}
    if not win:
        return {"choice": ref, "winners": [], "rule": "ref unless better with 90% CI excluding 0"}
    best = min(win, key=lambda s: win[s]["point"])
    return {"choice": best, "winners": sorted(win), "rule": "ref unless better with 90% CI excluding 0"}


def _lead_ok(tbl, pred_by_lead: dict, mask: np.ndarray) -> np.ndarray:
    m = mask.copy()
    for L in bt.LEADS:
        m &= np.isfinite(pred_by_lead[L])
    return m


def score(pred: dict, truth=None, st: bt.Stations | None = None, edge_km: np.ndarray | None = None, B: int = 10000,
          log=print) -> dict:
    """Metrics by subset (outside NBM, feather band, both) and lead, and the event-block bootstrap of MAE(X) - MAE(ecmwf) on
    the rows where both have a value at all three leads (plain MAE over rows and leads, bar part 2 form; band-balanced
    primary as a secondary line)."""
    from . import backtest_score as bs
    st = st or bt.load_stations()
    truth = truth or bs.build_truth(stations=st)
    edge_km = station_edge_km(st) if edge_km is None else edge_km
    outside, band = target_mask(st, edge_km)
    tbl = bs.build_table(truth, {})
    for s, p in pred.items():
        bs.add_source(tbl, s, p)
    sub = {"outside": outside[tbl.sta], "band": band[tbl.sta]}
    sub["both"] = sub["outside"] | sub["band"]
    W = bs.boot_weights(len(tbl.events), B=B)
    out = {"n_rows": {k: int(v.sum()) for k, v in sub.items()}, "events": tbl.events, "sources": {}, "vs_ref": {}}
    for s in pred:
        rec = {}
        for k, m in sub.items():
            rec[k] = {L: bs.metrics(tbl.pred[s][L][m], tbl.obs[m]) for L in bt.LEADS}
            mm = _lead_ok(tbl, tbl.pred[s], m)
            rec[k]["pooled"] = bs.metrics(np.concatenate([tbl.pred[s][L][mm] for L in bt.LEADS]),
                                          np.concatenate([tbl.obs[mm]] * len(bt.LEADS)))
        out["sources"][s] = rec
    for k, m in sub.items():
        res = {}
        for s in pred:
            if s == REF:
                continue
            mm = _lead_ok(tbl, tbl.pred[REF], _lead_ok(tbl, tbl.pred[s], m))
            if mm.sum() == 0:
                res[s] = {"n_rows": 0}
                continue
            d = bs.boot_delta_mae(tbl, tbl.pred[s], tbl.pred[REF], mm, W, pooled=True)
            d["n_rows"] = int(mm.sum())
            d["n_events"] = int(len(set(tbl.ev[mm])))
            d["mae_x"] = float(np.mean([np.abs(tbl.pred[s][L][mm] - tbl.obs[mm]).mean() for L in bt.LEADS]))
            d["mae_ref"] = float(np.mean([np.abs(tbl.pred[REF][L][mm] - tbl.obs[mm]).mean() for L in bt.LEADS]))
            try:
                d["primary"] = bs.boot_delta_mae(tbl, tbl.pred[s], tbl.pred[REF], mm, W, pooled=False)
            except Exception as e:      # a band with no rows in some event-lead -> nan-safe already; keep the run going
                d["primary"] = {"error": f"{type(e).__name__}: {e}"}
            res[s] = d
        out["vs_ref"][k] = res
    # the gate is decided on outside + band (DESIGN 4.6 "the 109 station-events outside NBM plus those in the feather band"),
    # among candidates scored on the SAME rows as ECMWF at every lead (hrdps alone covers only its <48 h uses: reported, not gated)
    # Eligible: covers >= 90% of ECMWF's rows (all three leads) and >= 5 events (a 1-event bootstrap CI is degenerate) [I]
    n_ref = int(_lead_ok(tbl, tbl.pred[REF], sub["both"]).sum())
    cands = {s: d for s, d in out["vs_ref"]["both"].items()
             if d.get("n_rows", 0) >= GATE_MIN_COVER * n_ref and d.get("n_events", 0) >= GATE_MIN_EVENTS}
    out["gate"] = gate(cands)
    out["gate"].update(subset="both", n_rows_ref=n_ref, eligible=sorted(cands),
                       ineligible={s: d.get("n_rows", 0) for s, d in out["vs_ref"]["both"].items() if s not in cands})
    return out


def lead_deltas(tbl, pred_x: dict, pred_ref: dict, mask: np.ndarray, W: np.ndarray) -> dict:
    """Per-lead bootstrap of MAE(X) - MAE(ref) (the other leads blanked for both), so `hrdps` alone (lead < 48 h) is scored
    at L0 where its uses fit."""
    from . import backtest_score as bs
    out = {}
    for L in bt.LEADS:
        nanv = np.full(tbl.n, np.nan)
        px = {K: (pred_x[K] if K == L else nanv) for K in bt.LEADS}
        pa = {K: (pred_ref[K] if K == L else nanv) for K in bt.LEADS}
        mm = mask & np.isfinite(pred_x[L]) & np.isfinite(pred_ref[L])
        if mm.sum() == 0:
            out[L] = {"n_rows": 0}
            continue
        d = bs.boot_delta_mae(tbl, px, pa, mm, W, pooled=True)
        d.update(n_rows=int(mm.sum()), mae_x=float(np.abs(pred_x[L][mm] - tbl.obs[mm]).mean()),
                 mae_ref=float(np.abs(pred_ref[L][mm] - tbl.obs[mm]).mean()))
        out[L] = d
    return out


# ---------------------------------------------------------------- outputs

def method_fill_record(res: dict) -> dict:
    g = res["gate"]
    return {"fill_source": g["choice"] if g["choice"] in ("ecmwf", "gfs") else g["choice"],
            "fill_gate": {"rule": "DESIGN 4.6: ECMWF stays unless another source is better with a 90% CI excluding 0",
                          "subset": "outside NBM + 75 km feather band", "winners": g["winners"],
                          "candidates": sorted(res["vs_ref"]["both"]), "data": "Open-Meteo previous-runs (CC BY 4.0)",
                          "results": str(RESULTS / "scores.json")}}


def write_method_fill(res: dict, method_path: Path | None = None, out_dir: Path = RESULTS) -> Path:
    """C10: method.json is B5's. If it exists, set its `fill_source` and add `fill_gate` (everything else kept). If it does not,
    write `fill_choice.json` next to the scores for B5 to merge; never create a partial method.json (production refuses an
    unscored method, and a stub would look scored)."""
    rec = method_fill_record(res)
    mp = method_path or (Path(__file__).resolve().parent / "method.json")
    if mp.exists():
        m = json.loads(mp.read_text())
        m["fill_source"] = rec["fill_source"]
        m["fill_gate"] = rec["fill_gate"]
        mp.write_text(json.dumps(m, indent=1) + "\n")
        return mp
    out_dir.mkdir(parents=True, exist_ok=True)
    p = out_dir / "fill_choice.json"
    p.write_text(json.dumps(rec, indent=1) + "\n")
    return p


def _f(x, nd=2) -> str:
    return "nan" if x is None or not np.isfinite(x) else f"{x:.{nd}f}"


def report_md(res: dict) -> str:
    """The clearly separated "Canada fill" section of the backtest report."""
    L = ["## Canada fill (DESIGN 4.6 fill-source gate; Open-Meteo previous runs, no CaSPAr)", ""]
    n = res["n_rows"]
    L.append(f"Station-events: outside NBM {n['outside']}, 75 km feather band {n['band']}, together {n['both']} "
             f"(events {', '.join(res['events'])}). Totals = hourly QPF of each source x the compose fill-side phase/SLR "
             "(one shared ECMWF day0 column), so the sources differ only in QPF.")
    L.append("Lead mapping (all sources alike): Open-Meteo previous day N = floor(mid lead / 24) of our 12z cycle; day N is "
             "~24N+0..5 h old, so absolute MAE is optimistic, the ranking is fair. ECMWF = ecmwf_ifs025, GFS = gfs_global, "
             "HRDPS = gem_hrdps_continental (lead < 48 h only), hrdps_ec = HRDPS < 48 h then ECMWF, RDPS = gem_regional, "
             "GEM = gem_seamless.")
    L += ["", "| source | subset | n | MAE L0 | MAE L24 | MAE L48 | MAE pooled | bias pooled | sum ratio |", "|---|---|---|---|---|---|---|---|---|"]
    for s, rec in res["sources"].items():
        for k in ("outside", "band", "both"):
            r = rec[k]
            p = r["pooled"]
            L.append(f"| {s} | {k} | {p.get('n', 0) // len(bt.LEADS)} | " + " | ".join(_f(r[x].get("mae")) for x in bt.LEADS)
                     + f" | {_f(p.get('mae'))} | {_f(p.get('me'))} | {_f(p.get('sum_ratio'))} |")
    L += ["", "MAE(X) - MAE(ECMWF), cm, event-block bootstrap (10,000 resamples), rows where both have all three leads:", "",
          "| source | subset | rows | events | MAE X | MAE ECMWF | delta | 90% CI |", "|---|---|---|---|---|---|---|---|"]
    for k in ("outside", "band", "both"):
        for s, d in res["vs_ref"][k].items():
            if not d.get("n_rows"):
                L.append(f"| {s} | {k} | 0 | - | - | - | - | - |")
                continue
            ci = d["ci90"]
            L.append(f"| {s} | {k} | {d['n_rows']} | {d['n_events']} | {_f(d['mae_x'])} | {_f(d['mae_ref'])} | "
                     f"{_f(d['point'])} | [{_f(ci[0])}, {_f(ci[1])}] |")
    if res.get("by_lead"):
        L += ["", "Per lead (outside + band), MAE(X) - MAE(ECMWF):", "", "| source | lead | rows | delta | 90% CI |",
              "|---|---|---|---|---|"]
        for s, per in res["by_lead"].items():
            for Lk, d in per.items():
                if d.get("n_rows"):
                    L.append(f"| {s} | {Lk} | {d['n_rows']} | {_f(d['point'])} | [{_f(d['ci90'][0])}, {_f(d['ci90'][1])}] |")
    if res.get("ourfill_check"):
        L += ["", "Stand-in check: Open-Meteo ecmwf_ifs025 vs OUR fill QPF (canada.fill_inputs, B5 slot bundles; different IFS "
              "runs: ours reuses the 00z run for the 12z cycle):", "", "| use | n | corr | mean ours mm | mean OM mm | MAD mm |",
              "|---|---|---|---|---|---|"]
        for k, c in res["ourfill_check"].items():
            L.append(f"| {k} | {c['n']} | {_f(c['corr'])} | {_f(c['mean_ours_mm'], 1)} | {_f(c['mean_om_mm'], 1)} | "
                     f"{_f(c['mad_mm'], 1)} |")
    g = res["gate"]
    L += ["", f"**Gate:** {g['rule']} -> fill source = **{g['choice']}**"
          + (f" (winners: {', '.join(g['winners'])})" if g["winners"] else " (no source beats ECMWF with a 90% CI excluding 0)"),
          "These areas stay flagged lower confidence whatever the result (DESIGN 4.6)."]
    return "\n".join(L) + "\n"


def run(B: int = 10000, fetch: bool = True, log=print) -> dict:
    from . import backtest_score as bs
    st = bt.load_stations()
    edge = station_edge_km(st)
    outside, band = target_mask(st, edge)
    idx = list(np.flatnonzero(outside | band))
    events = bt.load_events()
    pred, liq = predict(events, st, idx, fetch=fetch, log=log)
    truth = bs.build_truth(events, st)
    res = score(pred, truth, st, edge, B=B, log=log)
    tbl = bs.build_table(truth, {})
    for s, p in pred.items():
        bs.add_source(tbl, s, p)
    m = (outside | band)[tbl.sta]
    W = bs.boot_weights(len(tbl.events), B=B)
    res["by_lead"] = {s: lead_deltas(tbl, tbl.pred[s], tbl.pred[REF], m, W) for s in pred if s != REF}
    res["liquid_mm_mean"] = {s: {k: float(np.nanmean(np.concatenate([v[i] for v in liq[s].values()]))) for k, i in
                                 (("outside", outside), ("band", band))} for s in liq}
    res["stations"] = {"outside": int(outside.sum()), "band": int(band.sum())}
    res["ourfill_check"] = ourfill_check(log=log)
    RESULTS.mkdir(parents=True, exist_ok=True)
    (RESULTS / "scores.json").write_text(json.dumps(res, indent=1, default=float) + "\n")
    (RESULTS / "report.md").write_text(report_md(res))
    np.savez_compressed(RESULTS / "preds.npz", **{f"{s}|{e}|{L}": v for s, p in pred.items() for (e, L), v in p.items()})
    res["method_written"] = str(write_method_fill(res))
    log(f"gate: {res['gate']}  -> {res['method_written']}")
    return res



def ourfill_check(src: Path = CACHE / "ourfill", log=print) -> dict:
    """Sanity check of the Open-Meteo ECMWF stand-in against OUR fill QPF (canada.fill_inputs output `fill/fill_mm.npy`, mm per
    internal step on the 0.25 deg subgrid, copied from B5 slot bundles): per copied bundle, the use whose cycle is the bundle's
    NBM cycle; station window totals of both (bilinear on the subgrid). Not the same IFS run (our fill reuses the 00z run for a
    12z NBM cycle [V inputs.prev.json run.fill_cycle]; Open-Meteo day N is ~24 N + 0..5 h old), so this checks the product /
    point extraction, not identity."""
    from scipy.interpolate import RegularGridInterpolator
    st = bt.load_stations()
    edge = station_edge_km(st)
    outside, band = target_mask(st, edge)
    idx = list(np.flatnonzero(outside | band))
    evs = {e.id: e for e in bt.load_events()}
    out = {}
    for d in sorted(p for p in src.glob("*") if p.is_dir()):
        meta = json.loads((d / "inputs.prev.json").read_text())
        cyc = bt._pt(meta["run"]["nbm_cycle"])
        lat, lon, mm = (np.load(d / f) for f in ("fill_lat.npy", "fill_lon.npy", "fill_mm.npy"))
        steps = [(bt._pt(x["t0"]), bt._pt(x["t1"])) for x in meta["steps"]]
        for u in bt.uses(list(evs.values())):
            if u.cycle != cyc:
                continue
            sel = [k for k, (a, b) in enumerate(steps) if a >= u.start and b <= u.end]
            if not sel or sum((steps[k][1] - steps[k][0]).total_seconds() for k in sel) != u.hours * 3600:
                continue
            tot = np.nansum(mm[sel], 0)[::-1]                       # lat ascending for the interpolator
            f = RegularGridInterpolator((lat[::-1], lon), tot, bounds_error=False, fill_value=np.nan)
            ours = f(np.c_[st.lat[idx], st.lon[idx]])
            try:
                data = load_event(evs[u.event], st, idx)
            except FileNotFoundError:
                continue
            om_ = np.array([np.sum(use_qpf(data["precip"][k], u, "ecmwf")[0]) for k in range(len(idx))])
            ok = np.isfinite(ours) & np.isfinite(om_)
            r = float(np.corrcoef(ours[ok], om_[ok])[0, 1]) if ok.sum() > 2 else float("nan")
            out[u.key] = {"bundle": d.name, "fill_cycle": meta["run"]["fill_cycle"], "n": int(ok.sum()), "corr": r,
                          "mean_ours_mm": float(ours[ok].mean()), "mean_om_mm": float(om_[ok].mean()),
                          "mad_mm": float(np.abs(ours[ok] - om_[ok]).mean())}
            log(f"ourfill {u.key}: {out[u.key]}")
    return out


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Canada fill gate: GEM (Open-Meteo previous runs) vs ECMWF / GFS")
    ap.add_argument("--no-fetch", action="store_true", help="use cached responses only")
    ap.add_argument("--boot", type=int, default=10000)
    a = ap.parse_args(argv)
    run(B=a.boot, fetch=not a.no_fetch)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
