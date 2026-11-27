"""Mountain catalogue (DESIGN 3.1 `mountains.py`, 5.5; CONTRACTS C8) -> `public/data/mountains.json` (ODbL).

Sources (downloaded at most once per day, cached under `W/.scratch/snow/mountains/`):
- OpenSkiMap ski areas: https://tiles.openskimap.org/geojson/ski_areas.geojson [V snow-data-sources.md:123, "Rebuilt daily.
  Automated downloading at most once per day" :27]. Fields used [V cached file 2026-10-01]: properties.name, status,
  activities, places[].iso3166_2, statistics.maxElevation / minElevation (m), geometry Point | Polygon | MultiPolygon.
- OSM peaks via Overpass (https://overpass-api.de/api/interpreter [V snow-data-sources.md:129]):
  node["natural"="peak"]["name"]["ele"] inside each state/province area (ISO3166-2 tag) of the extent, so every peak carries
  its state/province code (the query was checked live 2026-10-02: `foreach` over the areas returns the area's tags, then its nodes).
- Heights: despiked Terrarium z9 mosaic (B1's DEM cache; lakes filled exactly as for the node geometry).

C8 rules implemented here:
- inclusion: operating, named OpenSkiMap ski areas with downhill skiing [I: nordic-only centres are left out, see
  `SKI_ACTIVITIES`] + named OSM peaks with `ele` >= 900 m + the highest named peak with `ele` >= 400 m in each 0.5 x 0.5 deg
  cell; clipped to the extent; deduped (ski area vs peak within 2 km: keep the ski area, copy the peak's summit; peaks with the
  same name within 1 km: keep the higher [I]); EXCEPT curated (headline.json) peaks, which keep their own entry beside the ski
  area (deviation, see `build_catalogue`); capped at 1,500 (curated first, then ski areas, then peaks by height).
- summit/base: peaks: summit = the OSM node and its `ele`; base = lowest z9 pixel within 3 km. Ski areas: among the z9 pixels in
  the area (polygon, else 3 km of its point) the pixel whose height is closest to `maxElevation` (summit) / `minElevation`
  (base), or the highest / lowest pixel when OpenSkiMap has no elevations; `*_m` = the source heights. mid = the z9 pixel on
  the summit-base line whose height is closest to the mean of summit_m and base_m. z of summit/mid/base = summit_m/mid_m/base_m
  (mid_m clipped into [base_m, summit_m] so summit >= mid >= base always holds).
- id: slug of name + state/province code, stable across rebuilds via `mountain_ids.json` (source id -> id).
- region (C8 list) from the state/province code and position [I boxes below]; tz (IANA) per C8.
- curated = ids in `headline.json`; page = ski areas + curated; minZoom curated 0, ski 7, peaks >= 1200 m 8, other peaks 9.

CLI: `python -m nesurf.snow.mountains [--refresh] [--offline] [--out PATH]` (prints counts per region and kind).
"""
from __future__ import annotations

import argparse
import json
import math
import os
import re
import time
import unicodedata
from collections import Counter, defaultdict
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

import numpy as np

from .grid import EXTENT, haversine_km

SKI_AREAS_URL = "https://tiles.openskimap.org/geojson/ski_areas.geojson"
OVERPASS_URL = "https://overpass-api.de/api/interpreter"
USER_AGENT = os.environ.get("NESURF_USER_AGENT") or "ne-surf-research/1.0"   # no personal identifier (workspace rule)
MAX_AGE_H = 24.0                 # at most one download per day per source [V OpenSkiMap rule]
LICENCE = "ODbL-1.0"
ATTRIBUTION = "© OpenStreetMap contributors, OpenSkiMap"
ATTRIBUTION_TXT = ("© OpenStreetMap contributors, OpenSkiMap. This file is a derivative database of OpenStreetMap and OpenSkiMap "
                   "data, available under the Open Database License (ODbL) 1.0.\n")
MAX_ENTRIES = 1500
PEAK_MIN_M = 900.0               # every named peak at or above this
CELL_MIN_M = 400.0               # highest named peak per cell at or above this
CELL_DEG = 0.5
DEDUPE_KM = 2.0                  # ski area vs peak
PEAK_DUP_KM = 1.0                # same-name peaks [I]
RADIUS_KM = 3.0                  # base search (peaks) and point ski areas
SKI_ACTIVITIES = ("downhill",)   # [I] ski areas = downhill areas; nordic-only centres (389 of 929 in the box) are not mountains
REGION_CODES = ("US-ME", "US-NH", "US-VT", "US-MA", "US-CT", "US-RI", "US-NY", "US-NJ", "US-PA", "US-DE", "US-MD", "US-VA",
                "US-WV", "US-NC", "CA-QC", "CA-ON", "CA-NB", "CA-NS", "CA-PE", "CA-NL")
REGIONS = ("White Mtns", "Greens", "Adirondacks", "Tug Hill", "Catskills", "Poconos / central PA", "Berkshires", "W Maine",
           "Quebec Appalachians", "Laurentians", "Gaspe / Chic-Chocs", "Cote-Nord", "New Brunswick", "Nova Scotia", "Cape Breton",
           "Western Newfoundland", "Other")
_PKG = Path(__file__).resolve().parent
IDS_PATH = _PKG / "mountain_ids.json"
HEADLINE_PATH = _PKG / "headline.json"


def cache_dir() -> Path:
    env = os.environ.get("NESURF_SNOW_MOUNTAINS_DIR")
    if env:
        return Path(env)
    from ..common import SCRATCH_DIR
    return SCRATCH_DIR / "snow" / "mountains"


def default_out() -> Path:
    from ..common import REPO_ROOT
    return REPO_ROOT / "public" / "data" / "mountains.json"


# ---------------------------------------------------------------- downloads (at most one per day)

def _fresh(p: Path, max_age_h: float = MAX_AGE_H) -> bool:
    return p.is_file() and (time.time() - p.stat().st_mtime) < max_age_h * 3600.0


def _session():
    import requests
    s = requests.Session()
    s.headers["User-Agent"] = USER_AGENT
    return s


def fetch_ski_areas(refresh: bool = False, offline: bool = False, log=print) -> Path:
    """The cached OpenSkiMap ski_areas.geojson (downloaded when missing or older than a day, unless `offline`)."""
    p = cache_dir() / "ski_areas.geojson"
    if p.is_file() and (offline or (_fresh(p) and not refresh)):
        return p
    if offline:
        raise FileNotFoundError(f"{p} missing (offline)")
    t = time.time()
    r = _session().get(SKI_AREAS_URL, timeout=300)
    r.raise_for_status()
    d = r.json()
    if d.get("type") != "FeatureCollection":
        raise ValueError("ski_areas.geojson is not a FeatureCollection")
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_name(p.name + ".tmp")
    tmp.write_bytes(r.content)
    os.replace(tmp, p)
    log(f"ski areas: {len(d['features'])} features, {len(r.content) / 1e6:.1f} MB in {time.time() - t:.1f} s")
    return p


def overpass_query(codes=REGION_CODES, bbox=(EXTENT.south, EXTENT.west, EXTENT.north, EXTENT.east)) -> str:
    areas = "".join(f'area["ISO3166-2"="{c}"];' for c in codes)
    s, w, n, e = bbox
    return (f"[out:json][timeout:600];({areas})->.regions;foreach.regions->.r(.r out tags;"
            f'node["natural"="peak"]["name"]["ele"](area.r)({s},{w},{n},{e});out body;);')


def fetch_peaks(refresh: bool = False, offline: bool = False, log=print) -> Path:
    """Cached Overpass answer (named peaks with ele, grouped by state/province area)."""
    p = cache_dir() / "peaks_overpass.json"
    if p.is_file() and (offline or (_fresh(p) and not refresh)):
        return p
    if offline:
        raise FileNotFoundError(f"{p} missing (offline)")
    t = time.time()
    r = _session().post(OVERPASS_URL, data={"data": overpass_query()}, timeout=900)
    r.raise_for_status()
    d = r.json()
    if "elements" not in d:
        raise ValueError(f"Overpass answer without elements: {str(d)[:200]}")
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_name(p.name + ".tmp")
    tmp.write_bytes(r.content)
    os.replace(tmp, p)
    log(f"peaks: {len(d['elements'])} elements, {len(r.content) / 1e6:.1f} MB in {time.time() - t:.1f} s")
    return p


# ---------------------------------------------------------------- parsing

_FT = re.compile(r"^\s*([-+]?\d[\d,]*(?:\.\d+)?)\s*(ft|feet|foot|')\s*$", re.I)
_M = re.compile(r"^\s*([-+]?\d[\d,]*(?:\.\d+)?)\s*(m|meters|metres|meter|metre)?\s*$", re.I)


def parse_ele(s) -> float | None:
    """OSM `ele` (metres by the OSM convention; '1917', '1917 m', '6288 ft', '1,234'); None if unparseable or implausible."""
    if s is None:
        return None
    if isinstance(s, (int, float)):
        v = float(s)
    else:
        # first of several values ("1917;1916"); the unit stays attached (B4 fix: splitting on whitespace dropped "ft", so
        # "3500 ft" became 3500 m and was refused, and "2000 ft" became a 2000 m peak)
        s = str(s).split(";")[0].strip()
        m = _FT.match(s)
        if m:
            v = float(m.group(1).replace(",", "")) * 0.3048
        else:
            m = _M.match(s)
            if not m:
                return None
            v = float(m.group(1).replace(",", ""))
    if not math.isfinite(v) or v < -50 or v > 2500:   # highest ground in the extent about 1917 m [K]
        return None
    return v


def parse_peaks(doc: dict) -> list[dict]:
    """Overpass elements -> [{osm_id, name, lon, lat, ele, prominence, code}] (code = ISO3166-2 of the enclosing area)."""
    out, code = [], None
    seen = set()
    for e in doc.get("elements", []):
        if e.get("type") == "area":
            code = (e.get("tags") or {}).get("ISO3166-2")
            continue
        if e.get("type") != "node":
            continue
        t = e.get("tags") or {}
        ele = parse_ele(t.get("ele"))
        name = (t.get("name") or "").strip()
        if ele is None or not name or e["id"] in seen:
            continue
        seen.add(e["id"])
        out.append({"osm_id": int(e["id"]), "name": name, "lon": float(e["lon"]), "lat": float(e["lat"]), "ele": ele,
                    "prominence": parse_ele(t.get("prominence")), "code": code})
    return out


def _stats(p: dict) -> tuple[float | None, float | None]:
    st = p.get("statistics") or {}
    mx, mn = st.get("maxElevation"), st.get("minElevation")
    mx = float(mx) if isinstance(mx, (int, float)) and math.isfinite(mx) else None
    mn = float(mn) if isinstance(mn, (int, float)) and math.isfinite(mn) else None
    return mx, mn


def parse_ski_areas(doc: dict) -> list[dict]:
    """Operating, named, downhill ski areas inside the extent -> [{osm_id: None, ski_id, name, geom, lon, lat, max, min, code}]."""
    import shapely.geometry as sgeom
    out = []
    for f in doc.get("features", []):
        p = f.get("properties") or {}
        if p.get("status") != "operating" or not (p.get("name") or "").strip():
            continue
        if not any(a in (p.get("activities") or []) for a in SKI_ACTIVITIES):
            continue
        try:
            g = sgeom.shape(f["geometry"])
        except Exception:  # noqa: BLE001 - a broken geometry is skipped
            continue
        c = g if g.geom_type == "Point" else g.representative_point()
        if not EXTENT.contains(c.x, c.y):
            continue
        codes = [pl.get("iso3166_2") for pl in (p.get("places") or []) if pl.get("iso3166_2")]
        mx, mn = _stats(p)
        out.append({"ski_id": str(p["id"]), "name": p["name"].strip(), "geom": g, "lon": float(c.x), "lat": float(c.y),
                    "max": mx, "min": mn, "code": codes[0] if codes else None})
    return out


# ---------------------------------------------------------------- z9 heights

@dataclass
class Dem9:
    """Despiked Terrarium z9 mosaic (sea clamped to 0) with Web-Mercator pixel maths."""
    h: np.ndarray        # (rows, cols) float32 m
    x0: int              # top-left tile x
    y0: int
    z: int = 9

    @classmethod
    def load(cls, root: Path | None = None) -> "Dem9":
        from . import dem
        h, x0, y0 = dem.mosaic(dem.Z_NODES, root)
        h, _ = dem.despike(h, inplace=True)
        dem.apply_lakes(h, dem.Z_NODES, x0, y0)
        np.maximum(h, 0.0, out=h)
        return cls(h, x0, y0, dem.Z_NODES)

    def to_px(self, lon, lat):
        from .dem import lonlat_to_tile
        x, y = lonlat_to_tile(lon, lat, self.z)
        return (np.asarray(x) - self.x0) * 256.0 - 0.5, (np.asarray(y) - self.y0) * 256.0 - 0.5

    def to_lonlat(self, col, row):
        npx = 256 * 2 ** self.z
        gx = self.x0 * 256 + np.asarray(col, dtype=np.float64) + 0.5
        gy = self.y0 * 256 + np.asarray(row, dtype=np.float64) + 0.5
        lon = gx / npx * 360.0 - 180.0
        lat = np.degrees(np.arctan(np.sinh(math.pi * (1.0 - 2.0 * gy / npx))))
        return lon, lat

    def at(self, lon, lat) -> np.ndarray:
        """Nearest-pixel height (m)."""
        c, r = self.to_px(lon, lat)
        c = np.clip(np.rint(c).astype(np.int64), 0, self.h.shape[1] - 1)
        r = np.clip(np.rint(r).astype(np.int64), 0, self.h.shape[0] - 1)
        return self.h[r, c]

    def disc(self, lon: float, lat: float, r_km: float):
        """Pixels whose centres lie within r_km -> (rows, cols, lon, lat, h)."""
        c, r = self.to_px(lon, lat)
        px_km = 40075.016686 * math.cos(math.radians(lat)) / (256 * 2 ** self.z)
        n = int(math.ceil(r_km / max(px_km, 1e-3))) + 2
        r0, r1 = max(int(r) - n, 0), min(int(r) + n + 1, self.h.shape[0])
        c0, c1 = max(int(c) - n, 0), min(int(c) + n + 1, self.h.shape[1])
        rr, cc = np.mgrid[r0:r1, c0:c1]
        lo, la = self.to_lonlat(cc, rr)
        keep = haversine_km(lo, la, lon, lat) <= r_km
        return rr[keep], cc[keep], lo[keep], la[keep], self.h[rr[keep], cc[keep]]

    def polygon(self, geom):
        """Pixels whose centres fall inside a (Multi)Polygon -> same tuple as `disc`; empty arrays if none."""
        import shapely
        minx, miny, maxx, maxy = geom.bounds
        c0, r1 = self.to_px(minx, miny)
        c1, r0 = self.to_px(maxx, maxy)
        r0, r1 = max(int(math.floor(r0)) - 1, 0), min(int(math.ceil(r1)) + 2, self.h.shape[0])
        c0, c1 = max(int(math.floor(c0)) - 1, 0), min(int(math.ceil(c1)) + 2, self.h.shape[1])
        rr, cc = np.mgrid[r0:r1, c0:c1]
        lo, la = self.to_lonlat(cc, rr)
        inside = shapely.contains_xy(geom, lo, la)
        return rr[inside], cc[inside], lo[inside], la[inside], self.h[rr[inside], cc[inside]]

    def line(self, a: tuple[float, float], b: tuple[float, float], step_px: float = 0.5):
        """Pixels along the segment a -> b (lon, lat) -> (lon, lat, h) arrays (pixel centres, de-duplicated, in order)."""
        ca, ra = self.to_px(*a)
        cb, rb = self.to_px(*b)
        n = int(max(abs(cb - ca), abs(rb - ra)) / step_px) + 2
        cs = np.rint(np.linspace(ca, cb, n)).astype(np.int64)
        rs = np.rint(np.linspace(ra, rb, n)).astype(np.int64)
        cs = np.clip(cs, 0, self.h.shape[1] - 1)
        rs = np.clip(rs, 0, self.h.shape[0] - 1)
        key = rs * self.h.shape[1] + cs
        _, first = np.unique(key, return_index=True)
        order = np.sort(first)
        cs, rs = cs[order], rs[order]
        lo, la = self.to_lonlat(cs, rs)
        return lo, la, self.h[rs, cs]


# ---------------------------------------------------------------- regions, time zones, ids

# St. Lawrence mid-channel polyline (lon, lat), west to east [I: hand-placed between the two shores at Montreal, Trois-Rivieres,
# Quebec City, Tadoussac/Riviere-du-Loup, Baie-Comeau/Rimouski, Sept-Iles/Gaspe; separates the north shore (Laurentians,
# Cote-Nord) from the Appalachian south shore].
ST_LAWRENCE = ((-74.6, 45.25), (-73.5, 45.65), (-72.5, 46.25), (-71.2, 46.78), (-70.5, 47.1), (-69.7, 47.95), (-68.6, 48.55),
               (-67.5, 49.05), (-66.4, 49.6), (-64.5, 49.75), (-55.0, 49.8))


def _st_lawrence_lat(lon: float) -> float:
    xs = [p[0] for p in ST_LAWRENCE]
    ys = [p[1] for p in ST_LAWRENCE]
    return float(np.interp(lon, xs, ys))


def region_for(code: str | None, lon: float, lat: float) -> str:
    """C8 region of a mountain from its ISO3166-2 code and position [I boxes; labelled in the module docstring]."""
    c = (code or "").upper()
    if c == "US-NH":
        return "White Mtns" if lat >= 43.75 else "Other"
    if c == "US-VT":
        return "Greens"
    if c == "US-ME":
        if lon < -70.6 and lat >= 44.05:        # Mahoosucs / Evans Notch side of the Whites
            return "W Maine" if lon > -70.95 else "White Mtns"
        return "W Maine" if lon < -68.5 else "Other"
    if c == "US-NY":
        if -76.1 <= lon <= -75.25 and 43.35 <= lat <= 44.0:
            return "Tug Hill"
        if lat >= 43.15 and -75.3 <= lon <= -73.3:
            return "Adirondacks"
        if 41.75 <= lat <= 42.55 and -74.95 <= lon <= -73.75:
            return "Catskills"
        return "Other"
    if c == "US-PA":
        return "Poconos / central PA"
    if c == "US-MA":
        return "Berkshires" if lon < -72.75 else "Other"
    if c == "US-CT":
        return "Berkshires" if (lon < -72.9 and lat > 41.75) else "Other"
    if c == "CA-QC":
        north = lat > _st_lawrence_lat(lon)
        if north:
            return "Cote-Nord" if lon >= -69.7 else "Laurentians"
        return "Gaspe / Chic-Chocs" if lon >= -67.6 else "Quebec Appalachians"
    if c == "CA-NB":
        return "New Brunswick"
    if c == "CA-NS":
        return "Cape Breton" if (lat >= 45.55 and lon >= -61.55) else "Nova Scotia"
    if c == "CA-NL":
        return "Western Newfoundland"
    return "Other"


def tz_for(code: str | None, lon: float, lat: float) -> str:
    """C8 time zones [K]: US -> America/New_York; ON, QC -> America/Toronto (America/Blanc-Sablon east of -63 W on the Cote-Nord;
    [I] mainland only, lat >= 50: Anticosti keeps Eastern time); NB, NS, PE -> America/Halifax; NL -> America/St_Johns."""
    c = (code or "").upper()
    if c.startswith("CA-"):
        if c == "CA-NL":
            return "America/St_Johns"
        if c in ("CA-NB", "CA-NS", "CA-PE"):
            return "America/Halifax"
        if c == "CA-QC" and lon > -63.0 and lat >= 50.0:
            return "America/Blanc-Sablon"
        return "America/Toronto"
    if not c and lon > -61.5 and lat > 46.5:    # no area (should not happen): Newfoundland side of the Cabot Strait [I]
        return "America/St_Johns"
    return "America/New_York"


def slug(name: str, code: str | None) -> str:
    s = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode("ascii").lower()
    s = re.sub(r"[^a-z0-9]+", "-", s).strip("-") or "mountain"
    st = (code or "").split("-")[-1].lower() if code else "xx"
    st = re.sub(r"[^a-z0-9]", "", st) or "xx"
    return f"{s}-{st}"


def load_ids(path: Path = IDS_PATH) -> dict:
    try:
        d = json.loads(Path(path).read_text())
        return dict(d.get("ids") or {})
    except (OSError, ValueError):
        return {}


def save_ids(ids: dict, path: Path = IDS_PATH) -> None:
    from .publish import write_json_atomic
    write_json_atomic(path, {"version": 1, "note": "source id -> catalogue id (CONTRACTS C8); never reuse or rename an id",
                             "ids": dict(sorted(ids.items()))}, indent=1)


def load_headline(path: Path = HEADLINE_PATH) -> list[str]:
    try:
        d = json.loads(Path(path).read_text())
    except (OSError, ValueError):
        return []
    return [str(x) for x in (d.get("ids") if isinstance(d, dict) else d) or []]


def assign_ids(entries: list[dict], ids: dict) -> dict:
    """Give every entry its stable id (existing map entry, else a fresh unique slug). Mutates entries; returns the new map."""
    used = {v: k for k, v in ids.items()}
    out = dict(ids)
    for e in entries:
        src = e["source"]
        if src in out:
            e["id"] = out[src]
            continue
        base = slug(e["name"], e.get("code"))
        cand, n = base, 2
        while cand in used and used[cand] != src:
            cand = f"{base}-{n}"
            n += 1
        out[src] = cand
        used[cand] = src
        e["id"] = cand
    return out


# ---------------------------------------------------------------- selection

def select_peaks(peaks: list[dict]) -> list[dict]:
    """Peaks with ele >= 900 m + the highest named peak with ele >= 400 m in each 0.5 deg cell (inside the extent); same-name
    duplicates within 1 km collapsed to the higher one."""
    pk = [p for p in peaks if EXTENT.contains(p["lon"], p["lat"])]
    pk.sort(key=lambda p: -p["ele"])
    kept: list[dict] = []
    for p in pk:
        if any(q["name"] == p["name"] and haversine_km(q["lon"], q["lat"], p["lon"], p["lat"]) <= PEAK_DUP_KM for q in kept
               if abs(q["lat"] - p["lat"]) < 0.02):
            continue
        kept.append(p)
    sel = {p["osm_id"]: p for p in kept if p["ele"] >= PEAK_MIN_M}
    best: dict = {}
    for p in kept:
        if p["ele"] < CELL_MIN_M:
            continue
        cell = (int((p["lon"] - EXTENT.west) // CELL_DEG), int((p["lat"] - EXTENT.south) // CELL_DEG))
        if cell not in best or p["ele"] > best[cell]["ele"]:
            best[cell] = p
    for p in best.values():
        sel[p["osm_id"]] = p
    return sorted(sel.values(), key=lambda p: -p["ele"])


def _closest(h: np.ndarray, target: float | None, highest: bool) -> int:
    if target is None:
        return int(np.argmax(h) if highest else np.argmin(h))
    return int(np.argmin(np.abs(h - target)))


def _ski_points(dem: Dem9, s: dict):
    """(summit (lon, lat), summit_m, base (lon, lat), base_m) of a ski area (C8)."""
    pix = None
    if s["geom"].geom_type in ("Polygon", "MultiPolygon"):
        pix = dem.polygon(s["geom"])
        if pix[4].size < 2:
            pix = None
    if pix is None:
        pix = dem.disc(s["lon"], s["lat"], RADIUS_KM)
    _, _, lo, la, h = pix
    mx, mn = s["max"], s["min"]
    if mx is not None and mn is not None and mx < mn:
        mx, mn = mn, mx
    ks = _closest(h, mx, True)
    kb = _closest(h, mn, False)
    summit_m = mx if mx is not None else float(h[ks])
    base_m = mn if mn is not None else float(h[kb])
    if summit_m <= base_m:   # degenerate source statistics: fall back to the DEM extremes [I]
        ks, kb = int(np.argmax(h)), int(np.argmin(h))
        summit_m, base_m = float(h[ks]), float(h[kb])
    return (float(lo[ks]), float(la[ks])), summit_m, (float(lo[kb]), float(la[kb])), base_m


def _mid(dem: Dem9, summit, summit_m, base, base_m):
    lo, la, h = dem.line(summit, base)
    target = 0.5 * (summit_m + base_m)
    k = int(np.argmin(np.abs(h - target)))
    mid_m = float(min(max(h[k], base_m), summit_m))
    return (float(lo[k]), float(la[k])), mid_m


def _entry(kind, name, code, source, summit, summit_m, base, base_m, mid, mid_m, prominence) -> dict:
    r1 = lambda v: round(float(v), 5)   # noqa: E731
    zs, zm, zb = int(round(summit_m)), int(round(mid_m)), int(round(base_m))
    zm = min(max(zm, zb), zs)
    return {"id": None, "name": name, "kind": kind, "code": code, "source": source,
            "lon": r1(summit[0]), "lat": r1(summit[1]),
            "summit": [r1(summit[0]), r1(summit[1]), zs], "mid": [r1(mid[0]), r1(mid[1]), zm], "base": [r1(base[0]), r1(base[1]), zb],
            "summit_m": zs, "mid_m": zm, "base_m": zb, "prominence_m": None if prominence is None else int(round(prominence))}


def build_catalogue(ski_doc: dict, peaks_doc: dict, dem: Dem9, ids: dict | None = None, headline: list[str] | None = None,
                    now: datetime | None = None) -> tuple[dict, dict, dict]:
    """-> (mountains.json document, updated id map, stats)."""
    ids = dict(ids or {})
    headline = list(headline or [])
    skis = parse_ski_areas(ski_doc)
    peaks = select_peaks(parse_peaks(peaks_doc))
    stats: dict = {"ski_areas": len(skis), "peaks_selected": len(peaks)}
    # Curated (headline) peaks are never absorbed by a ski area [deviation from C8's dedupe, B4 2026-10-02]: OpenSkiMap lists
    # "Tuckerman Ravine" as an operating downhill area whose 2 km disc holds Mount Washington's summit node, and Stowe's holds
    # Mount Mansfield's, so the plain rule deleted the two best-known summits of the extent. The ski area still copies the peak's
    # summit (C8), and the peak keeps its own entry. A peak is curated when its stable id (mountain_ids.json, else the slug it
    # would get) is listed in headline.json.
    hl0 = set(headline)
    ski_ids = {ids.get(f"openskimap:{s['ski_id']}", slug(s["name"], s["code"])) for s in skis}   # a same-named ski area wins
    keep_peak = {p["osm_id"] for p in peaks
                 if (pid := ids.get(f"osm:node/{p['osm_id']}", slug(p["name"], p["code"]))) in hl0 and pid not in ski_ids}
    absorbed: dict[int, dict] = {}
    entries: list[dict] = []
    for s in skis:
        summit, summit_m, base, base_m = _ski_points(dem, s)
        near = [p for p in peaks if abs(p["lat"] - summit[1]) < 0.05 and
                (haversine_km(p["lon"], p["lat"], summit[0], summit[1]) <= DEDUPE_KM or
                 haversine_km(p["lon"], p["lat"], s["lon"], s["lat"]) <= DEDUPE_KM)]
        prom = None
        if near:
            p = max(near, key=lambda q: q["ele"])
            if p["ele"] > base_m:
                summit, summit_m, prom = (p["lon"], p["lat"]), p["ele"], p["prominence"]
            # the 2 km rule also holds against the copied summit (B4: Mount Clay sat 1.98 km from Tuckerman Ravine's
            # summit once it had copied Mount Washington's)
            near = near + [q for q in peaks if q not in near and abs(q["lat"] - summit[1]) < 0.05 and
                           haversine_km(q["lon"], q["lat"], summit[0], summit[1]) <= DEDUPE_KM]
            for q in near:
                if q["osm_id"] not in keep_peak:
                    absorbed[q["osm_id"]] = s
        mid, mid_m = _mid(dem, summit, summit_m, base, base_m)
        code = s["code"] or next((p["code"] for p in near if p["code"]), None)
        entries.append(_entry("ski", s["name"], code, f"openskimap:{s['ski_id']}", summit, summit_m, base, base_m, mid, mid_m,
                              prom))
    stats["peaks_absorbed_by_ski_areas"] = len(absorbed)
    stats["curated_peaks_kept_beside_ski_areas"] = sorted(
        str(p["name"]) for p in peaks if p["osm_id"] in keep_peak and any(
            haversine_km(p["lon"], p["lat"], e["summit"][0], e["summit"][1]) <= DEDUPE_KM for e in entries))
    for p in peaks:
        if p["osm_id"] in absorbed:
            continue
        _, _, lo, la, h = dem.disc(p["lon"], p["lat"], RADIUS_KM)
        kb = int(np.argmin(h))
        base, base_m = (float(lo[kb]), float(la[kb])), float(h[kb])
        summit, summit_m = (p["lon"], p["lat"]), p["ele"]
        if base_m >= summit_m:     # OSM ele below the DEM floor around it (bad tag or flat summit) [I]
            base_m = max(summit_m - 1.0, 0.0)
            base = summit
        mid, mid_m = _mid(dem, summit, summit_m, base, base_m)
        entries.append(_entry("peak", p["name"], p["code"], f"osm:node/{p['osm_id']}", summit, summit_m, base, base_m, mid, mid_m,
                              p["prominence"]))
    entries = [e for e in entries if all(EXTENT.contains(e[k][0], e[k][1]) for k in ("summit", "mid", "base"))]
    ids = assign_ids(entries, ids)
    hl = set(headline)
    for e in entries:
        e["curated"] = e["id"] in hl
        e["page"] = e["kind"] == "ski" or e["curated"]
        e["minZoom"] = 0 if e["curated"] else (7 if e["kind"] == "ski" else (8 if e["summit_m"] >= 1200 else 9))
        e["region"] = region_for(e["code"], e["lon"], e["lat"])
        e["tz"] = tz_for(e["code"], e["lon"], e["lat"])
    # cap: curated, then ski areas, then peaks by height
    entries.sort(key=lambda e: (not e["curated"], e["kind"] != "ski", -e["summit_m"], e["id"]))
    stats["dropped_by_cap"] = max(0, len(entries) - MAX_ENTRIES)
    entries = entries[:MAX_ENTRIES]
    stats["missing_headline"] = sorted(hl - {e["id"] for e in entries})
    order = {r: n for n, r in enumerate(REGIONS)}
    entries.sort(key=lambda e: (order[e["region"]], -e["summit_m"], e["id"]))
    keys = ("id", "name", "kind", "region", "lon", "lat", "summit", "mid", "base", "summit_m", "mid_m", "base_m", "curated", "page",
            "minZoom", "prominence_m", "tz", "source")
    mountains = [{k: e[k] for k in keys} for e in entries]
    now = now or datetime.now(timezone.utc)
    doc = {"version": 1, "generated_at": now.strftime("%Y-%m-%dT%H:%M:%SZ"), "licence": LICENCE, "attribution": ATTRIBUTION,
           "mountains": mountains}
    stats["total"] = len(mountains)
    stats["by_region"] = dict(Counter(m["region"] for m in mountains))
    stats["by_kind"] = dict(Counter(m["kind"] for m in mountains))
    stats["pages"] = sum(m["page"] for m in mountains)
    stats["curated"] = sum(m["curated"] for m in mountains)
    return doc, ids, stats


def counts_table(doc: dict) -> dict:
    """{region: {"ski": n, "peak": n, "pages": n}} in C8 region order (report / docs)."""
    t: dict = defaultdict(lambda: {"ski": 0, "peak": 0, "pages": 0})
    for m in doc["mountains"]:
        t[m["region"]][m["kind"]] += 1
        t[m["region"]]["pages"] += int(m["page"])
    return {r: dict(t[r]) for r in REGIONS if r in t}


def load_catalogue(path: str | Path | None = None) -> list[dict]:
    """The published catalogue's mountain list (validates version 1)."""
    p = Path(path) if path else default_out()
    d = json.loads(p.read_text())
    if d.get("version") != 1:
        raise ValueError(f"{p}: catalogue version {d.get('version')!r}")
    return d["mountains"]


def write_catalogue(doc: dict, out: Path) -> None:
    from .publish import write_json_atomic
    write_json_atomic(out, doc)
    (out.parent / "mountains-ATTRIBUTION.txt").write_text(ATTRIBUTION_TXT)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Build public/data/mountains.json (CONTRACTS C8)")
    ap.add_argument("--refresh", action="store_true", help="download even if the cached sources are under a day old")
    ap.add_argument("--offline", action="store_true", help="use the cached sources only")
    ap.add_argument("--out", type=Path, default=None)
    ap.add_argument("--no-ids", action="store_true", help="do not write new ids to mountain_ids.json (tests/dry runs)")
    a = ap.parse_args(argv)
    t = time.time()
    ski = json.loads(fetch_ski_areas(a.refresh, a.offline).read_text())
    pk = json.loads(fetch_peaks(a.refresh, a.offline).read_text())
    dem = Dem9.load()
    doc, ids, stats = build_catalogue(ski, pk, dem, load_ids(), load_headline())
    out = a.out or default_out()
    write_catalogue(doc, out)
    if not a.no_ids:
        save_ids(ids)
    stats["seconds"] = round(time.time() - t, 1)
    stats["counts"] = counts_table(doc)
    print(json.dumps(stats, indent=1))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
