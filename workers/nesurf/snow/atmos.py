"""Upper-air forcing for the snow engine (DESIGN 1.1, 1.2a, 1.4, 1.5, O7, O13; CONTRACTS C11 `Forcing`).

GFS 0.25 deg is the only forcing source (all leads, whole extent). Two transports, same fields:

* NOMADS ``filter_gfs_0p25.pl`` with a subregion (live; NOMADS keeps about 10 days) [V coverage.md 3: HTTP 200, 97 x 65 points]
* AWS ``noaa-gfs-bdp-pds`` ``.idx`` + HTTP Range (fallback when NOMADS fails, and every archive cycle) [V protocol 2: 181/181]

Fields per forcing time (O13): UGRD, VGRD, TMP, RH, HGT at the 13 isobaric levels 1000..500 hPa, plus ``TMP:surface``,
``LAND:surface`` and ``ICEC:surface`` [V names in a GFS .idx, 2026-10-02 06z f000/f003/f123 and bt_work/gfs_f048.idx], cut to the
C11 subgrid lon -80.5..-54.5, lat 34.5..50.5 (105 x 65 points at 0.25 deg).

The ``.idx`` parser keeps the forecast-time column: rows are ``n:offset:d=YYYYMMDDHH:VAR:level:fcst:[extra...]`` and a wanted
record is the key ``(VAR, level, fcst[, extra])``, matched exactly once (``42-48 hour acc fcst`` is not ``0-2 day acc fcst``;
HRRR's three WEASD rows differ only in fcst) [V bt_work/gfs_f048.idx, work/hrrr_sfc_f24.idx]. NBM core GRIB2 rows carry extra
columns (``prob >0.254:prob fcst 255/255``, ``5% level``, ``ens std dev``), so ``extra`` defaults to "" (the deterministic row).
A key that matches several byte-identical rows (GFS f003 lists ``APCP:surface:0-3 hour acc fcst`` twice: the 3-hour bucket and the
run total coincide [V]) resolves to the first row only when ``identical_ok=True``.

ECMWF IFS open data (fill model, `canada.py`): ``.index`` JSON lines with ``_offset``/``_length`` [V work/ec_f24.index];
``data.ecmwf.int`` (live) or the ``ecmwf-forecasts`` S3 mirror (archive) [V both answered 2026-10-02].

Units: GFS u/v m/s, TMP K, RH %, HGT gpm, LAND 0/1, ICEC 0..1 (eccodes, SI). ICEC is missing over land (bitmap); it is set to 0
there so the array is finite (C11 range 0..1).
"""
from __future__ import annotations

import json
import os
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from functools import lru_cache
from pathlib import Path
from typing import Iterable, Sequence
from urllib.parse import quote

import numpy as np
from requests.exceptions import ChunkedEncodingError, ConnectionError as TransferError, Timeout

from ..common import BBox, SCRATCH_DIR, decode_grib_messages, make_session
from .bundle import FILL_LEVELS_HPA, GFS_LEVELS_HPA, Forcing, iso, utc

USER_AGENT = os.environ.get("NESURF_USER_AGENT") or "ne-surf-research/1.0"  # no personal identifier (workspace rule)

GFS_S3 = "https://noaa-gfs-bdp-pds.s3.amazonaws.com"
NOMADS = "https://nomads.ncep.noaa.gov"
NOMADS_FILTER = "/cgi-bin/filter_gfs_0p25.pl"
ECMWF_DATA = "https://data.ecmwf.int/forecasts"
ECMWF_S3 = "https://ecmwf-forecasts.s3.eu-central-1.amazonaws.com"

# C11 forcing subgrid: EXTENT + 0.5 deg, west to -80.5 so eastern Lake Erie is inside (DESIGN 1.4)
SUB_BBOX = BBox(south=34.5, north=50.5, west=-80.5, east=-54.5)
NOMADS_SUBREGION = {"toplat": 50.5, "leftlon": 279.5, "rightlon": 305.5, "bottomlat": 34.5}  # 0..360 lon for NOMADS
SUB_NLAT, SUB_NLON = 65, 105

FORCING_VARS = ("UGRD", "VGRD", "TMP", "RH", "HGT")
FORCING_NAMES = {"UGRD": "u", "VGRD": "v", "TMP": "t_k", "RH": "rh_pct", "HGT": "gh_m"}
SURFACE_VARS = ("TMP", "LAND", "ICEC")
# eccodes shortName of each GRIB variable (used to pick decoded messages)
SHORTNAME = {"UGRD": "u", "VGRD": "v", "TMP": "t", "RH": "r", "HGT": "gh", "LAND": "lsm", "ICEC": "ci", "APCP": "tp"}

FORCING_VERSION = 1  # bump to invalidate the per-lead forcing cache
NOMADS_KEEP_DAYS = 8  # use S3 directly for older GFS cycles


def cache_root() -> Path:
    return SCRATCH_DIR / "snow" / "cache"


def session():
    s = make_session()
    s.headers["User-Agent"] = USER_AGENT
    return s


_SESSION = None


def _sess():
    global _SESSION
    if _SESSION is None:
        _SESSION = session()
    return _SESSION


@lru_cache(maxsize=1)
def analysis_session():
    """One retry for optional ground/history downloads. Keep the forecast retry budget separate."""
    s = make_session(total_retries=1, backoff=0.5)
    s.headers["User-Agent"] = USER_AGENT
    return s


# ---------------------------------------------------------------- .idx parsing (NCEP wgrib2 inventories)

@dataclass(frozen=True)
class IdxRow:
    n: str          # record number ("12" or "12.1" for sub-messages)
    offset: int     # first byte
    end: int | None  # last byte (inclusive); None = to end of file
    date: str       # "d=YYYYMMDDHH"
    var: str
    level: str
    fcst: str
    extra: str      # remaining columns joined by ":" ("" for a deterministic record)

    @property
    def key(self) -> tuple[str, str, str, str]:
        return (self.var, self.level, self.fcst, self.extra)


def parse_idx(text: str) -> list[IdxRow]:
    """Parse a wgrib2 ``.idx``; keeps the forecast-time column and any extra columns. Byte ends come from the next row."""
    raw = []
    for line in text.splitlines():
        line = line.strip()
        if not line:
            continue
        parts = line.split(":")
        if len(parts) < 6:
            raise ValueError(f"idx row has {len(parts)} columns: {line!r}")
        n, off, date, var, level, fcst = parts[:6]
        extra = ":".join(p for p in parts[6:]).strip(":").strip()
        raw.append((n, int(off), date, var, level, fcst, extra))
    rows = []
    for i, (n, off, date, var, level, fcst, extra) in enumerate(raw):
        nxt = None
        for j in range(i + 1, len(raw)):  # sub-messages ("5.1", "5.2") share an offset: take the next larger one
            if raw[j][1] > off:
                nxt = raw[j][1]
                break
        rows.append(IdxRow(n, off, nxt - 1 if nxt is not None else None, date, var, level, fcst, extra))
    return rows


def _norm_key(k: Sequence[str]) -> tuple[str, str, str, str]:
    if len(k) == 3:
        return (k[0], k[1], k[2], "")
    if len(k) == 4:
        return (k[0], k[1], k[2], k[3])
    raise ValueError(f"wanted key must be (var, level, fcst[, extra]): {k!r}")


def select(rows: Sequence[IdxRow], wanted: Iterable[Sequence[str]], identical_ok: bool = False) -> list[IdxRow]:
    """One row per wanted ``(var, level, fcst[, extra])``, in the order asked. Raises KeyError naming every missing key and
    ValueError on an ambiguous key (unless the duplicates are byte-for-byte the same description and ``identical_ok``)."""
    index: dict[tuple, list[IdxRow]] = {}
    for r in rows:
        index.setdefault(r.key, []).append(r)
    out, missing = [], []
    for w in wanted:
        k = _norm_key(w)
        hits = index.get(k, [])
        if not hits:
            missing.append(k)
            continue
        if len(hits) > 1 and not identical_ok:
            raise ValueError(f"idx key {k} matches {len(hits)} rows ({[h.n for h in hits]})")
        out.append(hits[0])
    if missing:
        raise KeyError(f"idx keys not found: {missing}")
    return out


def merge_ranges(rows: Sequence[IdxRow], gap: int = 0) -> list[tuple[int, int | None]]:
    """Byte ranges covering the rows, adjacent records merged into one range (O13). End inclusive; None = to EOF."""
    spans = sorted((r.offset, r.end) for r in rows)
    out: list[list] = []
    for a, b in spans:
        if out and out[-1][1] is not None and a <= out[-1][1] + 1 + gap:
            out[-1][1] = b if (b is None or out[-1][1] is None) else max(out[-1][1], b)
        else:
            out.append([a, b])
    return [(a, b) for a, b in out]


def _download_record(sess, url, **kwargs):
    # requests consumes the body *after* HTTPAdapter's retries. A dropped
    # connection partway through a GRIB range otherwise discards an entire run.
    try:
        return sess.get(url, **kwargs)
    except (ChunkedEncodingError, TransferError, Timeout):
        time.sleep(1.5)
        return sess.get(url, **kwargs)


def fetch_ranges(url: str, ranges: Sequence[tuple[int, int | None]], workers: int = 8, sess=None, timeout: float = 120) -> bytes:
    """Download byte ranges in parallel and concatenate them in order."""
    sess = sess or _sess()

    def one(rg):
        a, b = rg
        hdr = {"Range": f"bytes={a}-{'' if b is None else b}"}
        for attempt in range(4):
            r = _download_record(sess, url, headers=hdr, timeout=timeout)
            if r.status_code in (200, 206):
                if r.status_code == 200 and a > 0:
                    raise IOError(f"{url}: server ignored Range")
                if b is not None and len(r.content) != b - a + 1:
                    raise IOError(f"{url}: short range {len(r.content)} != {b - a + 1}")
                return r.content
            if r.status_code == 404:
                raise FileNotFoundError(url)
            time.sleep(1.5 * (attempt + 1))
        raise IOError(f"{url}: HTTP {r.status_code}")

    with ThreadPoolExecutor(max(1, min(workers, len(ranges)))) as ex:
        parts = list(ex.map(one, ranges))
    return b"".join(parts)


def get_text(url: str, sess=None, timeout: float = 60) -> str | None:
    sess = sess or _sess()
    r = _download_record(sess, url, timeout=timeout)
    if r.status_code == 404:
        return None
    r.raise_for_status()
    return r.text


# ---------------------------------------------------------------- GFS naming

def gfs_fcst_label(lead: int) -> str:
    """fcst column of an instantaneous GFS record: "anl" at f000, else "<lead> hour fcst" [V f000 and f048 idx]."""
    return "anl" if lead == 0 else f"{lead} hour fcst"


def gfs_apcp_label(lead: int) -> str:
    """fcst column of the run-total APCP: "0-<lead> hour acc fcst", "0-<d> day acc fcst" when lead is a whole day count
    [V gfs_f048.idx "0-2 day acc fcst"; f123 "0-123 hour acc fcst"; f003 "0-3 hour acc fcst" (listed twice)]."""
    if lead <= 0:
        raise ValueError("APCP needs lead >= 1")
    return f"0-{lead // 24} day acc fcst" if lead % 24 == 0 else f"0-{lead} hour acc fcst"


def gfs_s3_url(cycle: datetime, lead: int) -> str:
    c = utc(cycle)
    return f"{GFS_S3}/gfs.{c:%Y%m%d}/{c:%H}/atmos/gfs.t{c:%H}z.pgrb2.0p25.f{lead:03d}"


def nomads_url(cycle: datetime, lead: int, variables: Sequence[str], levels: Sequence[str],
               subregion: dict | None = NOMADS_SUBREGION, base: str = NOMADS) -> str:
    """NOMADS ``filter_gfs_0p25.pl`` URL [V timing/timing.py request, HTTP 200]. ``levels`` are NOMADS level tokens such as
    "850_mb" or "surface"; ``subregion`` uses 0..360 longitudes."""
    c = utc(cycle)
    q = [f"dir={quote(f'/gfs.{c:%Y%m%d}/{c:%H}/atmos', safe='')}", f"file=gfs.t{c:%H}z.pgrb2.0p25.f{lead:03d}"]
    q += [f"var_{v}=on" for v in variables]
    q += [f"lev_{lv}=on" for lv in levels]
    if subregion:
        q.append("subregion=")
        q += [f"{k}={subregion[k]}" for k in ("toplat", "leftlon", "rightlon", "bottomlat")]
    return f"{base}{NOMADS_FILTER}?" + "&".join(q)


def forcing_keys(lead: int) -> list[tuple[str, str, str]]:
    fc = gfs_fcst_label(lead)
    keys = [(v, f"{p} mb", fc) for p in GFS_LEVELS_HPA for v in FORCING_VARS]
    keys += [(v, "surface", fc) for v in SURFACE_VARS]
    return keys


# ---------------------------------------------------------------- decode -> Forcing arrays

def _pick(msgs: list[dict], short: str, tol: str, level: int) -> dict:
    hits = [m for m in msgs if m["shortName"] == short and m["typeOfLevel"] == tol and int(m["level"]) == level]
    if not hits:
        raise KeyError(f"GRIB message {short}/{tol}/{level} missing")
    return hits[0]


def decode_forcing(data: bytes, bbox: BBox = SUB_BBOX, shape: tuple[int, int] = (SUB_NLAT, SUB_NLON)) -> dict:
    """Decode a GFS GRIB2 byte string (NOMADS subset or merged S3 ranges) into the C11 forcing arrays (lat descending)."""
    msgs = decode_grib_messages(data, bbox)
    if not msgs:
        raise ValueError("no GRIB messages decoded")
    lat = msgs[0]["lat"]
    lon = msgs[0]["lon"]
    if (len(lat), len(lon)) != tuple(shape):
        raise ValueError(f"forcing subgrid {len(lat)} x {len(lon)} != {shape}")
    out = {"lat": lat[::-1].astype(np.float64), "lon": lon.astype(np.float64)}
    for var in FORCING_VARS:
        stack = []
        for p in GFS_LEVELS_HPA:
            m = _pick(msgs, SHORTNAME[var], "isobaricInhPa", p)
            if m["values"].shape != tuple(shape):
                raise ValueError(f"{var} {p}: shape {m['values'].shape}")
            stack.append(m["values"][::-1])
        out[FORCING_NAMES[var]] = np.asarray(stack, dtype=np.float32)
    out["t_sfc_k"] = _pick(msgs, "t", "surface", 0)["values"][::-1].astype(np.float32)
    out["land"] = _pick(msgs, "lsm", "surface", 0)["values"][::-1].astype(np.float32)
    ice = _pick(msgs, "ci", "surface", 0)["values"][::-1].astype(np.float32)
    out["icec"] = np.where(np.isfinite(ice), ice, 0.0).astype(np.float32)  # missing over land -> 0 (C11 range 0..1)
    check_forcing(out)
    return out


def check_forcing(f: dict) -> None:
    """Unit and sanity assertions on decoded forcing (SI)."""
    for k in ("u", "v", "t_k", "rh_pct", "gh_m", "t_sfc_k", "land", "icec"):
        if not np.all(np.isfinite(f[k])):
            raise ValueError(f"forcing {k}: non-finite values")
    t = f["t_k"]
    if not (180 < float(t.min()) and float(t.max()) < 330):
        raise ValueError(f"forcing TMP outside 180..330 K: {t.min()}..{t.max()}")
    if float(np.abs(f["u"]).max()) > 150 or float(np.abs(f["v"]).max()) > 150:
        raise ValueError("forcing wind > 150 m/s")
    if not (-5 <= float(f["rh_pct"].min()) and float(f["rh_pct"].max()) <= 105):
        raise ValueError("forcing RH outside 0..100 %")
    gh = f["gh_m"]
    # 1000 hPa can be below sea level; 500 hPa sits near 5-6 km
    if not (4000 < float(np.median(gh[-1])) < 6500):
        raise ValueError(f"forcing 500 hPa height median {np.median(gh[-1])} m (unit?)")
    if not np.all(np.diff(gh, axis=0) > 0):
        raise ValueError("forcing heights not increasing with level index (1000 -> 500 hPa)")
    if set(np.unique(f["land"]).tolist()) - {0.0, 1.0}:
        raise ValueError("LAND not 0/1")
    if float(f["icec"].min()) < 0 or float(f["icec"].max()) > 1.0001:
        raise ValueError("ICEC outside 0..1")


# ---------------------------------------------------------------- GFS fetch (cached per cycle and lead)

def gfs_cache_path(cycle: datetime, lead: int) -> Path:
    return cache_root() / "gfs" / f"{utc(cycle):%Y%m%d%H}" / f"f{lead:03d}.npz"


def _save_npz(path: Path, **arrays) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp.npz")
    np.savez_compressed(tmp, **arrays)
    os.replace(tmp, path)


class NomadsUnavailable(IOError):
    pass


_NOMADS_SESSION = None


def _nomads_sess():
    """NOMADS gets few retries (a blocked or busy NOMADS should fall back to S3 fast, not after ~20 s of back-off)."""
    global _NOMADS_SESSION
    if _NOMADS_SESSION is None:
        _NOMADS_SESSION = make_session(total_retries=1, backoff=0.5)
        _NOMADS_SESSION.headers["User-Agent"] = USER_AGENT
    return _NOMADS_SESSION


def fetch_gfs_nomads(cycle: datetime, lead: int, base: str = NOMADS, sess=None, timeout: float = 90) -> bytes:
    levels = [f"{p}_mb" for p in GFS_LEVELS_HPA] + ["surface"]
    url = nomads_url(cycle, lead, FORCING_VARS + ("LAND", "ICEC"), levels, base=base)
    sess = sess or _nomads_sess()
    try:
        r = sess.get(url, timeout=timeout)
    except Exception as e:  # connection refused, DNS, timeout
        raise NomadsUnavailable(f"NOMADS request failed: {type(e).__name__}: {e}") from e
    if r.status_code != 200 or not r.content.startswith(b"GRIB"):
        raise NomadsUnavailable(f"NOMADS HTTP {r.status_code}, {len(r.content)} bytes, starts {r.content[:40]!r}")
    return r.content


def fetch_gfs_s3(cycle: datetime, lead: int, sess=None, workers: int = 8) -> tuple[bytes, int]:
    url = gfs_s3_url(cycle, lead)
    text = get_text(url + ".idx", sess)
    if text is None:
        raise FileNotFoundError(url + ".idx")
    rows = select(parse_idx(text), forcing_keys(lead))
    rngs = merge_ranges(rows)
    return fetch_ranges(url, rngs, workers=workers, sess=sess), len(rngs)


def fetch_forcing_lead(cycle: datetime, lead: int, via: str = "auto", nomads_base: str = NOMADS, refresh: bool = False,
                       log=None) -> tuple[dict, str]:
    """Forcing arrays for one GFS lead (cached). ``via``: "nomads" | "s3" | "auto" (NOMADS, then S3). Returns (arrays, via used)."""
    p = gfs_cache_path(cycle, lead)
    if p.exists() and not refresh:
        with np.load(p) as z:
            if int(z["version"]) == FORCING_VERSION:
                return {k: z[k] for k in z.files if k not in ("version", "via")}, str(z["via"])
    used = None
    data = None
    if via in ("auto", "nomads"):
        try:
            data = fetch_gfs_nomads(cycle, lead, base=nomads_base)
            used = "nomads"
        except NomadsUnavailable as e:
            if via == "nomads":
                raise
            if log:
                log(f"gfs f{lead:03d}: NOMADS unavailable ({str(e)[:120]}); S3 fallback")
    if data is None:
        data, _n = fetch_gfs_s3(cycle, lead)
        used = "s3"
    arrs = decode_forcing(data)
    _save_npz(p, version=np.int32(FORCING_VERSION), via=np.str_(used), **arrs)
    return arrs, used


def forcing_valid_times(nbm_cycle: datetime, max_lead_h: int = 264) -> list[datetime]:
    """Forcing times (DESIGN 1.1 / O2): the NBM cycle, then 3-hourly to f192 and 6-hourly to the run end."""
    leads = list(range(0, min(192, max_lead_h) + 1, 3)) + list(range(198, max_lead_h + 1, 6))
    return [utc(nbm_cycle) + timedelta(hours=h) for h in leads]


def gfs_cycle_for(nbm_cycle: datetime, valid_times: Sequence[datetime] | None = None, now: datetime | None = None,
                  max_back_h: int = 24, pairing: str = "production", sess=None) -> datetime:
    """GFS cycle paired with an NBM cycle (DESIGN O10, 4.4).

    * ``pairing="production"``: live (NBM cycle within the last 24 h): the newest GFS cycle not newer than the NBM cycle whose
      files reach the last valid time (checked by the ``.idx`` on S3). Archive: GFS C-6 h, the pairing a live build would
      have had when NBM C completed (GFS lands about 3.5-4 h after its cycle, NBM about 1 h [V backend-design 5.1]); this is
      the pairing the backtest ranks on.
    * ``pairing="same"``: GFS C (the protocol-v1 sensitivity)."""
    c = utc(nbm_cycle)
    g = c.replace(hour=(c.hour // 6) * 6, minute=0, second=0, microsecond=0)
    last = max(valid_times) if valid_times else c + timedelta(hours=264)
    now = utc(now or datetime.now(timezone.utc))
    sess = sess or _sess()
    if pairing == "same":
        cands = [g]
    elif pairing != "production":
        raise ValueError(pairing)
    elif now - c > timedelta(hours=24):
        cands = [g - timedelta(hours=6)]
    else:
        cands = [g - timedelta(hours=6 * k) for k in range(0, max_back_h // 6 + 1)]
    for gc in cands:
        lead = int(round((last - gc).total_seconds() / 3600))
        if lead > 384:
            break
        r = sess.head(gfs_s3_url(gc, lead) + ".idx", timeout=30)
        if r.status_code == 200:
            return gc
    raise FileNotFoundError(f"no GFS cycle ({pairing} pairing) reaching {iso(last)} for NBM {iso(c)}")


def fetch_forcing(gfs_cycle: datetime, valid_times: Sequence[datetime], via: str = "auto", workers: int = 4,
                  nomads_base: str = NOMADS, log=print) -> tuple[list[Forcing], dict]:
    """Forcing list (C11) for the valid times, from one GFS cycle. Returns (forcing, info) with timings and transport counts."""
    t0 = time.time()
    g = utc(gfs_cycle)
    leads = []
    for v in valid_times:
        h = (utc(v) - g).total_seconds() / 3600
        if h < 0 or abs(h - round(h)) > 1e-9:
            raise ValueError(f"valid time {iso(v)} is before or off the GFS cycle {iso(g)}")
        leads.append(int(round(h)))
    if via == "auto" and datetime.now(timezone.utc) - g > timedelta(days=NOMADS_KEEP_DAYS):
        via = "s3"  # NOMADS keeps about 10 days [K]; an old cycle answers HTTP 403 there [V 2026-01-24 request]
    nomads_dead = {"flag": via == "s3"}

    def one(lead):
        mode = "s3" if nomads_dead["flag"] else via
        arrs, used = fetch_forcing_lead(g, lead, via=mode, nomads_base=nomads_base, log=log)
        if used == "s3" and via == "auto":
            nomads_dead["flag"] = True  # stop hammering a dead NOMADS
        return lead, arrs, used

    with ThreadPoolExecutor(max(1, workers)) as ex:
        res = list(ex.map(one, leads))
    forcing = []
    counts: dict[str, int] = {}
    for (lead, arrs, used), v in zip(res, valid_times):
        counts[used] = counts.get(used, 0) + 1
        forcing.append(Forcing(valid=utc(v), lat=arrs["lat"], lon=arrs["lon"], levels_hpa=tuple(GFS_LEVELS_HPA),
                               u=arrs["u"], v=arrs["v"], t_k=arrs["t_k"], rh_pct=arrs["rh_pct"], gh_m=arrs["gh_m"],
                               t_sfc_k=arrs["t_sfc_k"], land=arrs["land"], icec=arrs["icec"],
                               fill_levels_hpa=None, fill_t_k=None, fill_rh_pct=None, fill_gh_m=None))
    via_used = "nomads" if counts.get("nomads", 0) == len(leads) else ("s3" if counts.get("s3", 0) == len(leads) else "mixed")
    info = {"gfs_cycle": iso(g), "leads": leads, "via": via_used, "counts": counts, "seconds": round(time.time() - t0, 1)}
    return forcing, info


# ---------------------------------------------------------------- GFS APCP (fill fallback and tail)

def fetch_gfs_apcp(cycle: datetime, lead: int, sess=None, refresh: bool = False) -> dict:
    """Run-total GFS APCP (kg m-2 = mm) at a lead on the forcing subgrid (lat descending), cached."""
    p = cache_root() / "gfs" / f"{utc(cycle):%Y%m%d%H}" / f"apcp_f{lead:03d}.npz"
    if p.exists() and not refresh:
        with np.load(p) as z:
            return {k: z[k] for k in z.files}
    url = gfs_s3_url(cycle, lead)
    text = get_text(url + ".idx", sess)
    if text is None:
        raise FileNotFoundError(url + ".idx")
    rows = select(parse_idx(text), [("APCP", "surface", gfs_apcp_label(lead))], identical_ok=True)
    data = fetch_ranges(url, merge_ranges(rows), sess=sess)
    msgs = decode_grib_messages(data, SUB_BBOX)
    if len(msgs) != 1 or msgs[0]["shortName"] != "tp":
        raise ValueError(f"APCP decode: {[m['shortName'] for m in msgs]}")
    m = msgs[0]
    vals = m["values"][::-1].astype(np.float32)
    if not np.all(np.isfinite(vals)) or float(vals.min()) < 0 or float(np.percentile(vals, 99)) > 600:
        raise ValueError("GFS APCP outside 0..600 mm (p99)")
    out = {"lat": m["lat"][::-1].astype(np.float64), "lon": m["lon"].astype(np.float64), "apcp_mm": vals}
    _save_npz(p, **out)
    return out


# ---------------------------------------------------------------- ECMWF open data (.index JSON lines)

def ecmwf_base(cycle: datetime, step: int, mirror: str = "data") -> str:
    """URL stem (without .index/.grib2) of an IFS 0.25 oper step file [V coverage 3; protocol 2 S3 template]."""
    c = utc(cycle)
    root = ECMWF_DATA if mirror == "data" else ECMWF_S3
    return f"{root}/{c:%Y%m%d}/{c:%H}z/ifs/0p25/oper/{c:%Y%m%d%H}0000-{step}h-oper-fc"


def ecmwf_steps(cycle: datetime) -> list[int]:
    """IFS oper steps: 00/12z 0-144 every 3 h then 150-360 every 6 h; 06/18z 0-144 every 3 h [V coverage 3 listings]."""
    if utc(cycle).hour in (0, 12):
        return list(range(0, 145, 3)) + list(range(150, 361, 6))
    return list(range(0, 145, 3))


def parse_ecmwf_index(text: str) -> list[dict]:
    out = []
    for line in text.splitlines():
        line = line.strip()
        if not line:
            continue
        d = json.loads(line)
        for k in ("param", "levtype", "_offset", "_length"):
            if k not in d:
                raise ValueError(f"ECMWF index line without {k}: {line[:120]}")
        out.append(d)
    return out


def select_ecmwf(entries: Sequence[dict], wanted: Iterable[tuple[str, str, str | None]]) -> list[dict]:
    """Exactly one entry per (param, levtype, levelist or None); raises KeyError on missing, ValueError on ambiguous."""
    out, missing = [], []
    for param, levtype, lev in wanted:
        hits = [e for e in entries if e["param"] == param and e["levtype"] == levtype
                and (lev is None or str(e.get("levelist")) == str(lev))]
        if not hits:
            missing.append((param, levtype, lev))
        elif len(hits) > 1:
            raise ValueError(f"ECMWF index: {param}/{levtype}/{lev} matches {len(hits)} entries")
        else:
            out.append(hits[0])
    if missing:
        raise KeyError(f"ECMWF index entries missing: {missing}")
    return out


def ecmwf_ranges(entries: Sequence[dict]) -> list[tuple[int, int]]:
    spans = sorted((int(e["_offset"]), int(e["_offset"]) + int(e["_length"]) - 1) for e in entries)
    out: list[list[int]] = []
    for a, b in spans:
        if out and a <= out[-1][1] + 1:
            out[-1][1] = max(out[-1][1], b)
        else:
            out.append([a, b])
    return [(a, b) for a, b in out]


ECMWF_FILL_WANTED = [("tp", "sfc", None)] + [(p, "pl", str(lev)) for lev in FILL_LEVELS_HPA for p in ("t", "r", "gh")]


def fetch_ecmwf_step(cycle: datetime, step: int, mirror: str = "auto", refresh: bool = False) -> dict:
    """ECMWF fill fields for one step on the forcing subgrid (lat descending), cached:
    tp_mm (run total, mm; 0 at step 0), and t_k / rh_pct / gh_m on FILL_LEVELS_HPA."""
    p = cache_root() / "ecmwf" / f"{utc(cycle):%Y%m%d%H}" / f"s{step:03d}.npz"
    if p.exists() and not refresh:
        with np.load(p) as z:
            return {k: z[k] for k in z.files}
    mirrors = ["data", "s3"] if mirror == "auto" else [mirror]
    last_err = None
    for mr in mirrors:
        base = ecmwf_base(cycle, step, mr)
        try:
            text = get_text(base + ".index")
            if text is None:
                raise FileNotFoundError(base + ".index")
            wanted = ECMWF_FILL_WANTED if step > 0 else ECMWF_FILL_WANTED[1:]
            ents = select_ecmwf(parse_ecmwf_index(text), wanted)
            data = fetch_ranges(base + ".grib2", ecmwf_ranges(ents))
            break
        except (FileNotFoundError, IOError, KeyError) as e:
            last_err = e
            data = None
    if data is None:
        raise FileNotFoundError(f"ECMWF {iso(cycle)} step {step}: {last_err}")
    msgs = decode_grib_messages(data, SUB_BBOX)
    lat = msgs[0]["lat"][::-1].astype(np.float64)
    lon = msgs[0]["lon"].astype(np.float64)
    out = {"lat": lat, "lon": lon}
    if step > 0:
        tp = [m for m in msgs if m["shortName"] == "tp"]
        if len(tp) != 1:
            raise ValueError(f"ECMWF tp messages: {len(tp)}")
        out["tp_mm"] = (tp[0]["values"][::-1] * 1000.0).astype(np.float32)  # m -> mm [V index units: GRIB tp is m]
    else:
        out["tp_mm"] = np.zeros((len(lat), len(lon)), np.float32)
    for name, short in (("t_k", "t"), ("rh_pct", "r"), ("gh_m", "gh")):
        stack = [_pick(msgs, short, "isobaricInhPa", lev)["values"][::-1] for lev in FILL_LEVELS_HPA]
        out[name] = np.asarray(stack, dtype=np.float32)
    if out["tp_mm"].shape != (SUB_NLAT, SUB_NLON):
        raise ValueError(f"ECMWF subgrid {out['tp_mm'].shape}")
    if float(out["tp_mm"].min()) < -0.01 or float(np.percentile(out["tp_mm"], 99)) > 1500:
        raise ValueError("ECMWF tp outside 0..1500 mm (unit?)")
    if not (180 < float(out["t_k"].min()) and float(out["t_k"].max()) < 330):
        raise ValueError("ECMWF t outside 180..330 K")
    if not (4000 < float(np.median(out["gh_m"][-1])) < 6500):
        raise ValueError("ECMWF 500 hPa gh median outside 4-6.5 km (unit?)")
    _save_npz(p, **out)
    return out


def ecmwf_cycle_complete(cycle: datetime, last_step: int, mirror: str = "data") -> bool:
    """True when the step file reaching ``last_step`` (or the next one) exists."""
    steps = [s for s in ecmwf_steps(cycle) if s >= last_step]
    if not steps:
        return False
    r = _sess().head(ecmwf_base(cycle, steps[0], mirror) + ".index", timeout=30)
    return r.status_code == 200


fetch = fetch_forcing  # the name DESIGN 4.4 uses ("atmos.fetch")

__all__ = [
    "IdxRow", "parse_idx", "select", "merge_ranges", "fetch_ranges", "gfs_fcst_label", "gfs_apcp_label", "gfs_s3_url",
    "nomads_url", "forcing_keys", "decode_forcing", "check_forcing", "fetch_forcing_lead", "fetch_forcing",
    "forcing_valid_times", "gfs_cycle_for", "fetch_gfs_apcp", "ecmwf_base", "ecmwf_steps", "parse_ecmwf_index",
    "select_ecmwf", "ecmwf_ranges", "fetch_ecmwf_step", "ecmwf_cycle_complete", "NomadsUnavailable", "SUB_BBOX",
    "NOMADS_SUBREGION", "USER_AGENT",
]
