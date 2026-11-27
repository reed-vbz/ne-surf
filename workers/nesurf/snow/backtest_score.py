"""Backtest scoring (DESIGN 4.2, 4.5-4.7; backtest-protocol 3, 5). Owned by B5.

Pieces (each usable on its own; the Canada step adds a source with `add_source` + `score_source`):
  truth            station-event storm totals (cm) from the GHCN-D extract with the protocol 3.3 QC
  metrics          MAE, bias (mean error, sum ratio), RMSE, MAE of log1p, CSI 15/30, band-balanced MAE
  holdouts         leave-one-event-out (in-fold selection), chronological split, leave-Canada-out
  bootstrap        event-block bootstrap (10,000 resamples, all stations of an event move together)
  bar              the 6-part adoption bar and parsimony (DESIGN 4.5)

Scoring API for a new candidate source (e.g. a Canadian model at station points):
    tbl = load_table()                                   # truth + every scored config, from results/<run>/table.npz
    tbl = add_source(tbl, "hrdps", preds)                # preds: {use_key: (n_station,) cm}, NaN = no forecast
    rep = score_source(tbl, "hrdps", ref="a")            # metrics by band/lead/region, skill vs NBM raw, bootstrap CI
A source enters the bar through `bar_check(tbl, heldout_pred, ref_pred)`.

Station-event unit (protocol 3.1, 5.1): every core station whose daily SNOW is present on every obs day of the event (qflag
blank; trace = 0) and whose storm total is >= 2.5 cm. Obs days tile the forecast window (12Z the day before the first obs day to
12Z on the last obs day); all networks use the same obs days, so the first obs day of midnight-observing first-order stations
is kept (DESIGN 4.2; the test pins E09 Mt Washington = 39.1 cm).
"""
from __future__ import annotations

import csv
import json
import math
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Iterable, Sequence

import numpy as np

from . import backtest as bt

CM_PER_IN = 2.54
MIN_TOTAL_CM = 2.5             # protocol 3.1: station-events with at least 2.5 cm [V]
BANDS3 = ("<300", "300-600", ">=600")
MWO = "USW00014755"            # Mt Washington summit: reported separately, excluded from ranking (DESIGN 4.2)
PRESIDENTIALS = ("USC00273535", "USC00273860", "USC00271190", "USC00273856")   # Gray Knob, Hermit Lake, Carter Notch, Harvard
#                                                                                Cabin [V stations.json]; bar part 6
BUDDY_KM, BUDDY_DZ_M, BUDDY_MIN_N, BUDDY_FRAC, BUDDY_MED_CM = 25.0, 300.0, 3, 0.25, 10.0   # protocol 3.3 buddy rule [V]
CHRONO_FIT = tuple(f"E{k:02d}" for k in range(1, 8))      # E01-E07 fit, E08-E14 test (protocol 5.2)
CHRONO_TEST = tuple(f"E{k:02d}" for k in range(8, 15))
LAKE_EVENTS = ("E03", "E05", "E08")


def band3(elev_m) -> np.ndarray:
    e = np.asarray(elev_m, float)
    return np.where(e < 300, "<300", np.where(e < 600, "300-600", ">=600"))


# ---------------------------------------------------------------- truth (protocol 3, DESIGN 4.2)

def read_daily_snow(path: Path = bt.GHCND_CSV, ids: Iterable[str] | None = None, days: Iterable[str] | None = None) -> dict:
    """{(station, 'YYYY-MM-DD'): mm or None} for SNOW rows. qflag non-blank -> None (missing); mflag T (trace) -> 0."""
    want_ids = set(ids) if ids is not None else None
    want_days = {d.replace("-", "") for d in days} if days is not None else None
    out: dict = {}
    with open(path, newline="") as f:
        r = csv.reader(f)
        next(r)
        for row in r:
            sid, date, el, val, mflag, qflag = row[0], row[1], row[2], row[3], row[4], row[5]
            if el != "SNOW":
                continue
            if want_ids is not None and sid not in want_ids:
                continue
            if want_days is not None and date not in want_days:
                continue
            key = (sid, f"{date[:4]}-{date[4:6]}-{date[6:]}")
            if qflag.strip():
                out[key] = None
                continue
            v = 0.0 if mflag.strip() == "T" else float(val)
            out[key] = v
    return out


def haversine_km(lon1, lat1, lon2, lat2) -> np.ndarray:
    R = 6371.0
    p1, p2 = np.radians(lat1), np.radians(lat2)
    dp = p2 - p1
    dl = np.radians(np.asarray(lon2) - np.asarray(lon1))
    a = np.sin(dp / 2) ** 2 + np.cos(p1) * np.cos(p2) * np.sin(dl / 2) ** 2
    return 2 * R * np.arcsin(np.sqrt(np.minimum(a, 1.0)))


@dataclass
class Truth:
    """Per event: obs storm totals (cm) for every station (NaN = incomplete), the buddy-rule drops, and the scored mask."""
    events: list
    stations: bt.Stations
    total_cm: dict          # event id -> (n,) float, NaN where any obs day is missing
    daily_cm: dict          # event id -> (n, ndays) float
    buddy_drop: dict        # event id -> (n,) bool
    meta: dict = field(default_factory=dict)

    def scored(self, ev: str, buddy: bool = True, min_cm: float = MIN_TOTAL_CM, exclude_mwo: bool = True) -> np.ndarray:
        t = self.total_cm[ev]
        m = np.isfinite(t) & (t >= min_cm)
        if buddy:
            m &= ~self.buddy_drop[ev]
        if exclude_mwo:
            m &= np.array([s != MWO for s in self.stations.ids])
        return m


def build_truth(events: Sequence[bt.Event] | None = None, stations: bt.Stations | None = None,
                csv_path: Path = bt.GHCND_CSV) -> Truth:
    events = events if events is not None else bt.load_events()
    st = stations if stations is not None else bt.load_stations()
    days_all = sorted({d for e in events for d in e.days()})
    snow = read_daily_snow(csv_path, st.ids, days_all)
    total, daily, drop = {}, {}, {}
    n = len(st)
    for e in events:
        ds = e.days()
        D = np.full((n, len(ds)), np.nan)
        for i, sid in enumerate(st.ids):
            for k, d in enumerate(ds):
                v = snow.get((sid, d))
                if v is not None:
                    D[i, k] = v / 10.0       # GHCN-D SNOW is mm [K: GHCN-D readme]; cm
        tot = np.where(np.isfinite(D).all(1), np.nansum(D, 1), np.nan)
        total[e.id], daily[e.id] = tot, D
        drop[e.id] = buddy_rule(tot, st)
    return Truth(list(events), st, total, daily, drop, {"days": days_all, "csv": str(csv_path)})


def buddy_rule(tot: np.ndarray, st: bt.Stations) -> np.ndarray:
    """protocol 3.3: drop when obs < 0.25 x the median of >= 3 neighbours (complete, within 25 km and 300 m of elevation) and
    that median exceeds 10 cm."""
    ok = np.isfinite(tot)
    idx = np.flatnonzero(ok)
    out = np.zeros(tot.size, bool)
    if idx.size == 0:
        return out
    lon, lat, z = st.lon[idx], st.lat[idx], st.elev[idx]
    for a, i in enumerate(idx):
        d = haversine_km(lon[a], lat[a], lon, lat)
        nb = (d <= BUDDY_KM) & (np.abs(z - z[a]) <= BUDDY_DZ_M)
        nb[a] = False
        if nb.sum() >= BUDDY_MIN_N:
            med = float(np.median(tot[idx][nb]))
            if med > BUDDY_MED_CM and tot[i] < BUDDY_FRAC * med:
                out[i] = True
    return out


# ---------------------------------------------------------------- the score table

@dataclass
class Table:
    """Scored station-events (rows identical for every lead and every source) and per-source predictions (cm)."""
    events: list                 # event ids in chronological order
    ev: np.ndarray               # (r,) event id per row
    sta: np.ndarray              # (r,) station index (into stations)
    obs: np.ndarray              # (r,) observed storm total, cm
    band: np.ndarray             # (r,) "<300" | "300-600" | ">=600"
    region: np.ndarray           # (r,) stations.json range box, or "(no box)"
    country: np.ndarray          # (r,) "US" | "CA"
    in_nbm: np.ndarray           # (r,) bool
    elev: np.ndarray             # (r,) m
    station_ids: tuple
    pred: dict = field(default_factory=dict)     # source -> {lead: (r,) cm}  (float path)
    paint: dict = field(default_factory=dict)    # source -> {lead: (r,) cm}  (paint path)
    cfg: dict = field(default_factory=dict)      # source -> SnowConfig dict (configs only)
    extra: dict = field(default_factory=dict)    # rows outside the ranking set: Presidentials incl. Harvard Cabin, MWO

    @property
    def n(self) -> int:
        return int(self.obs.size)

    def mask(self, events: Iterable[str] | None = None, **eq) -> np.ndarray:
        m = np.ones(self.n, bool)
        if events is not None:
            m &= np.isin(self.ev, list(events))
        for k, v in eq.items():
            m &= getattr(self, k) == v
        return m


def build_table(truth: Truth, sources: dict, events: Sequence[str] | None = None, exclude_mwo: bool = True,
                buddy: bool = True) -> Table:
    """`sources`: name -> {"pred": {(event, lead): (n_station,) cm}, "paint": {...} or None, "cfg": dict or None}.
    Rows = truth-scored core station-events of `events` (default: every event every source covers at all three leads)."""
    st = truth.stations
    core = st.core
    evs = [e.id for e in truth.events]
    if events is None:
        evs = [e for e in evs if all(all((e, L) in s["pred"] for L in bt.LEADS) for s in sources.values())]
    else:
        evs = [e for e in evs if e in set(events)]
    ev, sta = [], []
    for e in evs:
        m = truth.scored(e, buddy=buddy, exclude_mwo=exclude_mwo) & core
        idx = np.flatnonzero(m)
        ev += [e] * idx.size
        sta += list(idx)
    ev = np.array(ev, dtype=object).astype(str)
    sta = np.array(sta, dtype=int)
    obs = np.array([truth.total_cm[e][i] for e, i in zip(ev, sta)], float)
    reg = np.array([st.region[i] or "(no box)" for i in sta], dtype=object).astype(str)
    tbl = Table(evs, ev, sta, obs, band3(st.elev[sta]), reg, np.array([st.country[i] for i in sta]).astype(str),
                st.in_nbm[sta].astype(bool), st.elev[sta], st.ids)
    for name, s in sources.items():
        add_source(tbl, name, s["pred"], s.get("paint"), s.get("cfg"))
    # Presidentials (incl. supplementary Harvard Cabin) for bar part 6, and MWO (reported separately)
    ex = {}
    idx = st.index()
    for sid in PRESIDENTIALS + (MWO,):
        if sid not in idx:
            continue
        i = idx[sid]
        for e in evs:
            ok = truth.scored(e, buddy=buddy, exclude_mwo=False)[i]
            if not ok:
                continue
            row = {"obs": float(truth.total_cm[e][i]), "pred": {}}
            for name, s in sources.items():
                row["pred"][name] = {L: float(s["pred"][(e, L)][i]) for L in bt.LEADS if (e, L) in s["pred"]}
            ex.setdefault(sid, {})[e] = row
    tbl.extra = ex
    return tbl


def add_source(tbl: Table, name: str, pred: dict, paint: dict | None = None, cfg: dict | None = None) -> Table:
    """Add a candidate source. `pred[(event, lead)]` = (n_station,) cm over ALL stations (station index order of the truth's
    Stations), NaN where the source has no value. Rows of events the source lacks stay NaN."""
    out = {}
    outp = {} if paint else None
    for L in bt.LEADS:
        a = np.full(tbl.n, np.nan)
        b = np.full(tbl.n, np.nan) if paint else None
        for e in tbl.events:
            if (e, L) not in pred:
                continue
            m = tbl.ev == e
            a[m] = np.asarray(pred[(e, L)], float)[tbl.sta[m]]
            if paint and (e, L) in paint:
                b[m] = np.asarray(paint[(e, L)], float)[tbl.sta[m]]
        out[L] = a
        if paint:
            outp[L] = b
    tbl.pred[name] = out
    if paint:
        tbl.paint[name] = outp
    if cfg is not None:
        tbl.cfg[name] = cfg
    return tbl


# ---------------------------------------------------------------- metrics (protocol 5.1)

def metrics(pred, obs) -> dict:
    p = np.asarray(pred, float)
    o = np.asarray(obs, float)
    ok = np.isfinite(p) & np.isfinite(o)
    p, o = p[ok], o[ok]
    n = int(o.size)
    if n == 0:
        return {"n": 0}
    err = p - o

    def csi(th):
        hit = int(((p >= th) & (o >= th)).sum())
        miss = int(((p < th) & (o >= th)).sum())
        fa = int(((p >= th) & (o < th)).sum())
        return hit / (hit + miss + fa) if (hit + miss + fa) else float("nan")

    return {"n": n, "mae": float(np.abs(err).mean()), "me": float(err.mean()),
            "sum_ratio": float(p.sum() / o.sum()) if o.sum() > 0 else float("nan"),
            "rmse": float(np.sqrt((err ** 2).mean())), "mae_log1p": float(np.abs(np.log1p(np.maximum(p, 0)) - np.log1p(o)).mean()),
            "csi15": csi(15.0), "csi30": csi(30.0), "mean_obs": float(o.mean()), "n_nan_pred": int((~ok).sum())}


def bb_mae(pred, obs, band, bands: Sequence[str] = BANDS3) -> float:
    """Band-balanced MAE: mean of the band MAEs (protocol 5.1). NaN predictions count as missing."""
    vals = []
    for b in bands:
        m = (band == b) & np.isfinite(pred) & np.isfinite(obs)
        if m.any():
            vals.append(float(np.abs(pred[m] - obs[m]).mean()))
        else:
            vals.append(float("nan"))
    return float(np.mean(vals))


def primary(tbl: Table, pred: dict, mask: np.ndarray | None = None) -> float:
    """Primary metric: band-balanced MAE averaged over L0/L24/L48 (protocol 5.1). `pred` = {lead: (r,) cm}."""
    m = np.ones(tbl.n, bool) if mask is None else mask
    return float(np.mean([bb_mae(pred[L][m], tbl.obs[m], tbl.band[m]) for L in bt.LEADS]))


# ---------------------------------------------------------------- families and in-fold selection (DESIGN 4.3, 4.5)

FREE_PARAMS = {"a": 0, "b": 0, "f1": 1, "p0": 1, "L": 2, "L+heff": 2, "L+steer": 2, "L+Nm": 2, "L+Fr": 3, "L+mode": 2,
               "L+win": 1, "L+W": 2, "L+ku": 2, "L+ow": 2, "clim": 1}     # DESIGN 4.3 table [V]
LX = ("L+heff", "L+steer", "L+Nm", "L+Fr", "L+mode", "L+win", "L+W", "L+ku", "L+ow")


def source_name(cfg) -> str:
    """Table source name of a config (= its preds file tag)."""
    from . import config as C
    if isinstance(cfg, dict):
        cfg = C.from_dict(cfg)
    return bt.cfg_tag(cfg)


def family_sources(family: str, tau: float | None = None, clim_ok: bool = True) -> list[str]:
    """Source names of a family's candidates; L+X families at L tau `tau` (their in-fold base)."""
    from . import config as C
    fam = bt.family_configs([family], taus=[tau if tau is not None else C.START.tau_c], clim_ok=clim_ok)
    return [source_name(c) for c in fam.get(family, [])]


def select(tbl: Table, cands: Sequence[str], train: Sequence[str]) -> tuple[str, float]:
    """In-fold choice: the candidate with the lowest primary metric on the training events (ties: first listed)."""
    m = tbl.mask(events=train)
    best, bv = None, float("inf")
    for c in cands:
        if c not in tbl.pred:
            raise KeyError(f"source {c} not in the table")
        v = primary(tbl, tbl.pred[c], m)
        if v < bv - 1e-12:
            best, bv = c, v
    return best, bv


def fold_candidates(tbl: Table, family: str, train: Sequence[str]) -> list[str]:
    """Candidates of `family` inside a fold: the L+X families take tau from L's in-fold winner (DESIGN 4.3)."""
    if family in LX:
        lwin, _ = select(tbl, family_sources("L"), train)
        tau = tbl.cfg[lwin]["tau_c"]
        return family_sources(family, tau)
    return family_sources(family)


def fit(tbl: Table, family: str, train: Sequence[str]) -> str:
    return select(tbl, fold_candidates(tbl, family, train), train)[0]


def loeo(tbl: Table, family: str, events: Sequence[str] | None = None) -> dict:
    """Leave-one-event-out held-out predictions {lead: (r,)} + the per-fold choices. Selection never sees the held-out event."""
    evs = list(events or tbl.events)
    out = {L: np.full(tbl.n, np.nan) for L in bt.LEADS}
    choice = {}
    for e in evs:
        train = [x for x in evs if x != e]
        c = fit(tbl, family, train)
        choice[e] = c
        m = tbl.ev == e
        for L in bt.LEADS:
            out[L][m] = tbl.pred[c][L][m]
    return {"pred": out, "choice": choice}


def heldout_split(tbl: Table, family: str, fit_events: Sequence[str], test_mask: np.ndarray,
                  fit_mask: np.ndarray | None = None) -> dict:
    """Fit on `fit_events` (rows of `fit_mask` only, e.g. US stations), predict the rows of `test_mask`."""
    if fit_mask is None:
        c = fit(tbl, family, fit_events)
    else:
        sub = _subtable(tbl, fit_mask)
        c = fit(sub, family, fit_events)
    out = {L: np.where(test_mask, tbl.pred[c][L], np.nan) for L in bt.LEADS}
    return {"pred": out, "choice": c}


def _subtable(tbl: Table, m: np.ndarray) -> Table:
    t = Table(tbl.events, tbl.ev[m], tbl.sta[m], tbl.obs[m], tbl.band[m], tbl.region[m], tbl.country[m], tbl.in_nbm[m],
              tbl.elev[m], tbl.station_ids)
    t.pred = {k: {L: v[L][m] for L in v} for k, v in tbl.pred.items()}
    t.cfg = tbl.cfg
    return t


# ---------------------------------------------------------------- event-block bootstrap (protocol 5.2)

def boot_weights(n_events: int, B: int = 10000, seed: int = 20261002) -> np.ndarray:
    """(B, n_events) multinomial counts: each resample draws the events with replacement (all stations move together)."""
    rng = np.random.default_rng(seed)
    idx = rng.integers(0, n_events, size=(B, n_events))
    W = np.zeros((B, n_events), np.float64)
    for k in range(n_events):
        W[:, k] = (idx == k).sum(1)
    return W


def _event_sums(tbl: Table, pred: dict, mask: np.ndarray, bands: Sequence[str] = BANDS3):
    """(E, leads, bands) sums of |err| and counts over rows in `mask`."""
    E = len(tbl.events)
    S = np.zeros((E, len(bt.LEADS), len(bands)))
    N = np.zeros_like(S)
    for i, e in enumerate(tbl.events):
        me = mask & (tbl.ev == e)
        for j, L in enumerate(bt.LEADS):
            ok = me & np.isfinite(pred[L])
            for k, b in enumerate(bands):
                mb = ok & (tbl.band == b)
                S[i, j, k] = np.abs(pred[L][mb] - tbl.obs[mb]).sum()
                N[i, j, k] = mb.sum()
    return S, N


def boot_delta_mae(tbl: Table, px: dict, pa: dict, mask: np.ndarray, W: np.ndarray, pooled: bool = True) -> dict:
    """Event-block bootstrap of MAE(X) - MAE(a) over `mask` rows. pooled=True: plain MAE over all rows and leads (bar part 2);
    False: the primary metric (band-balanced, lead-averaged; parsimony)."""
    Sx, N = _event_sums(tbl, px, mask)
    Sa, Na = _event_sums(tbl, pa, mask)
    if not np.array_equal(N, Na):
        raise ValueError("X and a must have the same scored rows")
    if pooled:
        num_x, num_a, den = W @ Sx.sum((1, 2)), W @ Sa.sum((1, 2)), W @ N.sum((1, 2))
        with np.errstate(invalid="ignore", divide="ignore"):
            d = (num_x - num_a) / den
        point = (Sx.sum() - Sa.sum()) / N.sum()
    else:
        B = W.shape[0]
        sx = np.tensordot(W, Sx, axes=(1, 0))      # (B, leads, bands)
        sa = np.tensordot(W, Sa, axes=(1, 0))
        nn = np.tensordot(W, N, axes=(1, 0))
        with np.errstate(invalid="ignore", divide="ignore"):
            d = np.nanmean(np.nanmean(sx / nn, 2), 1) - np.nanmean(np.nanmean(sa / nn, 2), 1)
        with np.errstate(invalid="ignore", divide="ignore"):
            point = float(np.nanmean(np.nanmean(Sx.sum(0) / N.sum(0), 1)) - np.nanmean(np.nanmean(Sa.sum(0) / N.sum(0), 1)))
        del B
    d = d[np.isfinite(d)]
    return {"point": float(point), "ci90": [float(np.percentile(d, 5)), float(np.percentile(d, 95))], "B": int(d.size)}


# ---------------------------------------------------------------- the bar (DESIGN 4.5, protocol 5.3)

def presidentials_check(tbl: Table, family_choice: dict, ref: str = None) -> dict:
    """Part 6: Gray Knob, Hermit Lake, Carter Notch, Harvard Cabin (MWO excluded): not worse than (a) on at least 3 of 4
    stations' summed event totals. Per station: |sum pred - sum obs| over its scored events and the three leads, X using the
    held-out (LOEO) choice of each event. A station with no scored event counts as not evaluated (n/a), not as a pass."""
    res = {}
    for sid in PRESIDENTIALS:
        evs = tbl.extra.get(sid, {})
        sx = sa = so = 0.0
        n = 0
        for e, row in evs.items():
            cx = family_choice.get(e)
            if cx is None or ref not in row["pred"] or cx not in row["pred"]:
                continue
            for L in bt.LEADS:
                if L in row["pred"][cx] and L in row["pred"][ref]:
                    sx += row["pred"][cx][L]
                    sa += row["pred"][ref][L]
                    so += row["obs"]
                    n += 1
        if n == 0:
            res[sid] = {"n": 0, "verdict": "n/a"}
        else:
            ex, ea = abs(sx - so), abs(sa - so)
            res[sid] = {"n": n, "sum_obs": round(so, 1), "sum_x": round(sx, 1), "sum_a": round(sa, 1),
                        "abs_err_x": round(ex, 1), "abs_err_a": round(ea, 1), "verdict": "not_worse" if ex <= ea else "worse"}
    nw = sum(1 for v in res.values() if v["verdict"] == "not_worse")
    return {"stations": res, "not_worse": nw, "evaluated": sum(1 for v in res.values() if v["verdict"] != "n/a"),
            "pass": nw >= 3}


def bar_check(tbl: Table, px: dict, pa: dict, chrono_x: dict, chrono_a: dict, choice: dict, ref: str, W: np.ndarray,
              min_region_n: int = 20) -> dict:
    """The six parts for held-out predictions `px` against the reference `pa` (both {lead: (r,)})."""
    parts = {}
    lead_x = {L: bb_mae(px[L], tbl.obs, tbl.band) for L in bt.LEADS}
    lead_a = {L: bb_mae(pa[L], tbl.obs, tbl.band) for L in bt.LEADS}
    avg_x, avg_a = float(np.mean(list(lead_x.values()))), float(np.mean(list(lead_a.values())))
    gain = 1.0 - avg_x / avg_a
    parts["1"] = {"by_lead_x": lead_x, "by_lead_a": lead_a, "avg_x": avg_x, "avg_a": avg_a, "skill": gain,
                  "pass": all(lead_x[L] < lead_a[L] for L in bt.LEADS) and gain >= 0.05}
    hi = tbl.elev >= 300
    bd = boot_delta_mae(tbl, px, pa, hi, W, pooled=True)
    parts["2"] = dict(bd, n_rows=int(hi.sum()), **{"pass": bd["ci90"][1] < 0})
    worst = {}
    ok3 = True
    for kind, keys in (("band", BANDS3), ("region", sorted(set(tbl.region)))):
        for k in keys:
            m = getattr(tbl, kind) == k
            if kind == "region" and m.sum() < min_region_n:
                continue
            mx = np.mean([np.abs(px[L][m] - tbl.obs[m]).mean() for L in bt.LEADS])
            ma = np.mean([np.abs(pa[L][m] - tbl.obs[m]).mean() for L in bt.LEADS])
            r = mx / ma - 1.0
            worst[f"{kind}:{k}"] = {"n": int(m.sum()), "mae_x": float(mx), "mae_a": float(ma), "rel": float(r)}
            if r > 0.05:
                ok3 = False
    parts["3"] = {"strata": worst, "pass": ok3}
    p4 = {}
    ok4 = True
    for b in ("300-600", ">=600"):
        m = tbl.band == b
        me = float(np.mean([np.mean(px[L][m] - tbl.obs[m]) for L in bt.LEADS]))
        mo = float(tbl.obs[m].mean())
        rel = abs(me) / mo
        p4[b] = {"mean_error_cm": me, "mean_obs_cm": mo, "rel": rel}
        ok4 &= rel <= 0.15
    parts["4"] = {"bands": p4, "pass": bool(ok4)}
    tm = tbl.mask(events=CHRONO_TEST)
    cx = primary(tbl, chrono_x, tm)
    ca = primary(tbl, chrono_a, tm)
    parts["5"] = {"test_events": list(CHRONO_TEST), "mae_x": cx, "mae_a": ca, "pass": cx < ca and gain > 0}
    parts["6"] = presidentials_check(tbl, choice, ref)
    return {"parts": parts, "pass": all(p["pass"] for p in parts.values()),
            "failed": [k for k, p in parts.items() if not p["pass"]]}
