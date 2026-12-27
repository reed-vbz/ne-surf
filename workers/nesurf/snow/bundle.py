"""Input bundle and per-step outputs (CONTRACTS C11, C12): the only interface between fetchers, science and consumers.

On disk (C11) a bundle lives under ``W/.scratch/snow/cache/bundle/<nbm_version>/<YYYYMMDDHH>/``::

    bundle.json                    RunId, step list, forcing list, pct valid times, timings, NBM read count
    static/nbm_mask.npy            bool (1876, 1841)
    static/edge_dist_km.npy        float32 (1876, 1841)
    step_<HHH>/<name>.npy          one uncompressed float32 (1876, 1841) array per StepInputs field; HHH = hours from the NBM
                                   cycle to the step end t1 (zero-padded to 3 digits); optional arrays are simply absent
    forcing_<HHH>/<name>.npy       Forcing arrays; HHH = hours from the NBM cycle to `valid`
    pct/<qpf24|qpf72>_p<10|50|90>.npy

Every array is opened with ``np.load(path, mmap_mode="r")`` (an ``.npz`` cannot be memory-mapped), so opening a bundle reads no
data and a consumer holds one step at a time: peak RSS < 2 GB per process (DESIGN O12).

`StepFields` (C12) is what `compose.compose_run` yields per output hour.
"""
from __future__ import annotations

import json
import os
import shutil
import sys
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterator, Protocol, Sequence, runtime_checkable

import numpy as np

from .grid import NODES, SOLVE, LEVELS

BUNDLE_VERSION = 1
E_SHAPE = SOLVE.shape          # (1876, 1841)
N_SHAPE = NODES.shape          # (1001, 1151)
GFS_LEVELS_HPA = (1000, 975, 950, 925, 900, 850, 800, 750, 700, 650, 600, 550, 500)
FILL_LEVELS_HPA = (1000, 925, 850, 700, 600, 500)

STEP_REQUIRED = ("qpf_mm", "snowlvl_m", "psnow", "psleet", "snowlr", "t2m_c")
STEP_OPTIONAL = ("qpf_fill_mm", "nbm_snowamt_in")
FORCING_3D = ("u", "v", "t_k", "rh_pct", "gh_m")
FORCING_2D = ("t_sfc_k", "land", "icec")
FORCING_FILL = ("fill_t_k", "fill_rh_pct", "fill_gh_m")


# ---------------------------------------------------------------- time helpers

def utc(dt: datetime) -> datetime:
    """Normalise to an aware UTC datetime (naive values are taken as UTC)."""
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def iso(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    return utc(dt).strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_iso(s: str | None) -> datetime | None:
    if s is None:
        return None
    return datetime.strptime(s, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)


def hours_between(a: datetime, b: datetime) -> float:
    return (utc(b) - utc(a)).total_seconds() / 3600.0


# ---------------------------------------------------------------- C11 dataclasses

@dataclass(frozen=True)
class RunId:
    nbm_version: str                 # snapshot of the provider archive version
    nbm_cycle: datetime              # UTC
    gfs_cycle: datetime
    fill_source: str                 # "ecmwf" | "gfs" | "hrdps" | "none"
    fill_cycle: datetime | None

    def to_json(self) -> dict:
        return {"nbm_version": self.nbm_version, "nbm_cycle": iso(self.nbm_cycle), "gfs_cycle": iso(self.gfs_cycle),
                "fill_source": self.fill_source, "fill_cycle": iso(self.fill_cycle)}

    @classmethod
    def from_json(cls, d: dict) -> "RunId":
        return cls(d["nbm_version"], parse_iso(d["nbm_cycle"]), parse_iso(d["gfs_cycle"]), d["fill_source"],
                   parse_iso(d.get("fill_cycle")))


@dataclass
class StepInputs:                    # one internal step [t0, t1]; arrays float32 on E (1876, 1841), read-only mmap views; NaN outside NBM
    t0: datetime
    t1: datetime
    qpf_mm: np.ndarray               # NBM liquid precipitation over the step, mm
    snowlvl_m: np.ndarray            # NBM snow level at t1, m (converted from ft, asserted)
    psnow: np.ndarray                # NBM conditional P(snow) at t1, 0..1 (from %)
    psleet: np.ndarray               # NBM conditional P(sleet) at t1, 0..1
    snowlr: np.ndarray               # NBM snow-liquid ratio at t1 (0 where NBM has no snow)
    t2m_c: np.ndarray                # NBM 2 m temperature at t1, degC (from degF)
    qpf_fill_mm: np.ndarray | None   # fill liquid precipitation over the step, mm; NaN where not computed
    nbm_snowamt_in: np.ndarray | None  # NBM snowamt over the step, inches (nbm_raw, proto, diagnostics)

    @property
    def dt_h(self) -> float:
        return hours_between(self.t0, self.t1)


@dataclass
class Forcing:                       # one forcing time; GFS 0.25 subgrid lon -80.5..-54.5, lat 34.5..50.5
    valid: datetime
    lat: np.ndarray                  # (nlat,) descending
    lon: np.ndarray                  # (nlon,) ascending, degrees east in -180..180
    levels_hpa: tuple                # (1000, 975, 950, 925, 900, 850, 800, 750, 700, 650, 600, 550, 500)
    u: np.ndarray                    # (13, nlat, nlon) m/s
    v: np.ndarray
    t_k: np.ndarray
    rh_pct: np.ndarray
    gh_m: np.ndarray
    t_sfc_k: np.ndarray              # (nlat, nlon) TMP:surface (open-water temperature proxy)
    land: np.ndarray                 # (nlat, nlon) LAND:surface, 0/1
    icec: np.ndarray                 # (nlat, nlon) ICEC:surface, 0..1
    fill_levels_hpa: tuple | None    # ECMWF: (1000, 925, 850, 700, 600, 500)
    fill_t_k: np.ndarray | None      # fill-model column (len(fill_levels_hpa), nlat, nlon) for phase/SLR outside NBM
    fill_rh_pct: np.ndarray | None
    fill_gh_m: np.ndarray | None


@runtime_checkable
class StepLoader(Protocol):         # lazy: nothing is read until load()
    t0: datetime
    t1: datetime

    def load(self) -> StepInputs: ...   # np.load(<array>.npy, mmap_mode="r") per array; no copies


@dataclass
class InputBundle:
    run: RunId
    steps: Sequence[StepLoader]      # contiguous, increasing; dt 1 h to f048, 3 h to f192, 6 h to f264 (108 steps)
    forcing: list[Forcing]           # 3-hourly to f192, 6-hourly after
    pct: dict                        # {"qpf24": {10: arr, 50: arr, 90: arr, "valid": datetime}, "qpf72": {...}} on E, mm
    nbm_mask: np.ndarray             # bool (1876, 1841): inside the NBM grid with data
    edge_dist_km: np.ndarray         # float32 distance inside the NBM edge (0 outside)
    timings: dict                    # stage -> seconds
    root: Path | None = None         # store folder (None for an in-memory bundle)
    meta: dict = field(default_factory=dict)  # bundle.json extras (nbm_reads, notes, ...)


# ---------------------------------------------------------------- C12 StepFields

@dataclass
class StepFields:
    h: int                           # hours since origin
    valid: datetime
    cum_in: np.ndarray               # (9, 1001, 1151) float32, cumulative new snow since origin per level, inches
    snowlevel_m: np.ndarray          # (1001, 1151) float32
    rate_mm_h: np.ndarray            # (1001, 1151) float32, mean liquid rate over the interval ending at h
    flag: np.ndarray                 # (1001, 1151) uint8 source flag (C2)
    lift_mm_h: np.ndarray | None     # (1876, 1841) float32, NaN = not estimated, 0 = no lift
    window_sums: dict | None         # only on the step whose valid == a pct window end: {"24h"|"72h": {"q_nbm_mm": (1001,1151),
                                     #   "q_mm": (1001,1151), "ds_in": (9,1001,1151)}} summed over [start, end] (C6 windows)
    diag: dict                       # {"froude": {range_id: {"fr", "u_perp", "n_dry", "h_m"}}, "steady": [per window],
                                     #  "wet_px": [per window], "openwater_frac", "seam_ratio", ...}

    # Optional internal validation sample. Never used to change the displayed level or accumulated snowfall.
    mid_snowlevel_m: np.ndarray | None = None

    def check(self) -> None:
        """Shape/dtype assertions (cheap; consumers call it before encoding)."""
        if self.cum_in.shape != (LEVELS,) + N_SHAPE:
            raise ValueError(f"cum_in shape {self.cum_in.shape}")
        for name in ("snowlevel_m", "rate_mm_h", "flag"):
            if getattr(self, name).shape != N_SHAPE:
                raise ValueError(f"{name} shape {getattr(self, name).shape}")
        if self.flag.dtype != np.uint8:
            raise ValueError(f"flag dtype {self.flag.dtype}")
        if self.lift_mm_h is not None and self.lift_mm_h.shape != E_SHAPE:
            raise ValueError(f"lift_mm_h shape {self.lift_mm_h.shape}")
        if int(self.h) != self.h or self.h < 0:
            raise ValueError(f"h {self.h}")


# ---------------------------------------------------------------- the lazy store

def bundle_dir(root: str | Path, nbm_version: str, nbm_cycle: datetime) -> Path:
    """`<root>/<nbm_version>/<YYYYMMDDHH>/` (root is normally W/.scratch/snow/cache/bundle)."""
    return Path(root) / nbm_version / utc(nbm_cycle).strftime("%Y%m%d%H")


def default_bundle_root() -> Path:
    from ..common import SCRATCH_DIR
    return SCRATCH_DIR / "snow" / "cache" / "bundle"


def _hhh(h: float) -> str:
    if abs(h - round(h)) > 1e-9 or h < 0:
        raise ValueError(f"store keys need whole non-negative hours from the NBM cycle, got {h}")
    return f"{int(round(h)):03d}"


def _save(path: Path, arr: np.ndarray, dtype, shape=None) -> None:
    a = np.ascontiguousarray(arr, dtype=dtype)
    if shape is not None and a.shape != tuple(shape):
        raise ValueError(f"{path.name}: shape {a.shape} != {tuple(shape)}")
    tmp = path.with_name(path.name + ".tmp.npy")
    np.save(tmp, a, allow_pickle=False)
    os.replace(tmp, path)


def _npy_header(path: Path) -> tuple[tuple, np.dtype]:
    with open(path, "rb") as fh:
        major, _minor = np.lib.format.read_magic(fh)
        if major == 1:
            shape, _fo, dtype = np.lib.format.read_array_header_1_0(fh)
        else:
            shape, _fo, dtype = np.lib.format.read_array_header_2_0(fh)
    return tuple(shape), np.dtype(dtype)


def _mm(path: Path) -> np.ndarray:
    return np.load(path, mmap_mode="r", allow_pickle=False)


@dataclass
class NpyStepLoader:
    """Lazy step: holds only paths; `load()` memory-maps each array (read-only, no copies)."""

    t0: datetime
    t1: datetime
    dir: Path

    def load(self) -> StepInputs:
        arrs = {}
        for name in STEP_REQUIRED:
            arrs[name] = _mm(self.dir / f"{name}.npy")
        for name in STEP_OPTIONAL:
            p = self.dir / f"{name}.npy"
            arrs[name] = _mm(p) if p.exists() else None
        return StepInputs(self.t0, self.t1, **arrs)


@dataclass
class MemoryStepLoader:
    """In-memory step (tests, synthetic bundles)."""

    step: StepInputs

    @property
    def t0(self) -> datetime:
        return self.step.t0

    @property
    def t1(self) -> datetime:
        return self.step.t1

    def load(self) -> StepInputs:
        return self.step


class BundleWriter:
    """Streams a bundle to disk one array at a time (B2). Call `finish()` last; it writes `bundle.json` atomically.

    `register_existing_step()` adopts a step folder already on disk (resume after an interrupted fetch, or arrays hard-linked
    from another step) after checking each array header, without reading the data.
    """

    def __init__(self, root: str | Path, run: RunId, overwrite: bool = False):
        self.run = run
        self.root = Path(root)
        if self.root.exists() and (self.root / "bundle.json").exists() and not overwrite:
            raise FileExistsError(f"{self.root} already holds a finished bundle")
        self.root.mkdir(parents=True, exist_ok=True)
        (self.root / "bundle.json").unlink(missing_ok=True)
        self._steps: list[dict] = []
        self._forcing: list[dict] = []
        self._pct: dict = {}
        self._static = False

    # -- steps
    def _step_dir(self, t1: datetime) -> Path:
        return self.root / f"step_{_hhh(hours_between(self.run.nbm_cycle, t1))}"

    def write_step(self, si: StepInputs) -> Path:
        d = self._step_dir(si.t1)
        d.mkdir(exist_ok=True)
        for name in STEP_REQUIRED:
            _save(d / f"{name}.npy", getattr(si, name), np.float32, E_SHAPE)
        for name in STEP_OPTIONAL:
            a = getattr(si, name)
            if a is not None:
                _save(d / f"{name}.npy", a, np.float32, E_SHAPE)
            else:
                (d / f"{name}.npy").unlink(missing_ok=True)
        self._add_step(si.t0, si.t1, d)
        return d

    def register_existing_step(self, t0: datetime, t1: datetime) -> Path:
        d = self._step_dir(t1)
        for name in STEP_REQUIRED:
            shape, dtype = _npy_header(d / f"{name}.npy")
            if shape != E_SHAPE or dtype != np.float32:
                raise ValueError(f"{d / name}.npy: {shape} {dtype}")
        for name in STEP_OPTIONAL:
            p = d / f"{name}.npy"
            if p.exists():
                shape, dtype = _npy_header(p)
                if shape != E_SHAPE or dtype != np.float32:
                    raise ValueError(f"{p}: {shape} {dtype}")
        self._add_step(t0, t1, d)
        return d

    def _add_step(self, t0, t1, d: Path) -> None:
        if hours_between(t0, t1) <= 0:
            raise ValueError("step t1 must be after t0")
        if self._steps:
            prev = parse_iso(self._steps[-1]["t1"])
            if utc(t0) != prev:
                raise ValueError(f"steps must be contiguous: {iso(t0)} != previous t1 {iso(prev)}")
        self._steps.append({"t0": iso(t0), "t1": iso(t1), "dir": d.name})

    # -- forcing
    def write_forcing(self, f: Forcing) -> Path:
        d = self.root / f"forcing_{_hhh(hours_between(self.run.nbm_cycle, f.valid))}"
        d.mkdir(exist_ok=True)
        nlat, nlon = len(f.lat), len(f.lon)
        if not (np.all(np.diff(f.lat) < 0) and np.all(np.diff(f.lon) > 0)):
            raise ValueError("forcing lat must be descending and lon ascending")
        _save(d / "lat.npy", f.lat, np.float64)
        _save(d / "lon.npy", f.lon, np.float64)
        nl = len(f.levels_hpa)
        for name in FORCING_3D:
            _save(d / f"{name}.npy", getattr(f, name), np.float32, (nl, nlat, nlon))
        for name in FORCING_2D:
            _save(d / f"{name}.npy", getattr(f, name), np.float32, (nlat, nlon))
        has_fill = f.fill_levels_hpa is not None
        if has_fill:
            nf = len(f.fill_levels_hpa)
            for name in FORCING_FILL:
                _save(d / f"{name}.npy", getattr(f, name), np.float32, (nf, nlat, nlon))
        if self._forcing and parse_iso(self._forcing[-1]["valid"]) >= utc(f.valid):
            raise ValueError("forcing times must increase")
        self._forcing.append({"valid": iso(f.valid), "dir": d.name, "levels_hpa": list(f.levels_hpa),
                              "fill_levels_hpa": list(f.fill_levels_hpa) if has_fill else None})
        return d

    # -- percentiles and statics
    def write_pct(self, key: str, arrays: dict, valid: datetime) -> None:
        """key "qpf24" | "qpf72"; arrays {10: E, 50: E, 90: E} in mm."""
        if key not in ("qpf24", "qpf72"):
            raise ValueError(key)
        d = self.root / "pct"
        d.mkdir(exist_ok=True)
        for p in (10, 50, 90):
            _save(d / f"{key}_p{p}.npy", arrays[p], np.float32, E_SHAPE)
        self._pct[key] = {"valid": iso(valid)}

    def write_static(self, nbm_mask: np.ndarray, edge_dist_km: np.ndarray) -> None:
        d = self.root / "static"
        d.mkdir(exist_ok=True)
        _save(d / "nbm_mask.npy", nbm_mask, np.bool_, E_SHAPE)
        _save(d / "edge_dist_km.npy", edge_dist_km, np.float32, E_SHAPE)
        self._static = True

    def finish(self, timings: dict | None = None, **meta) -> Path:
        if not self._static:
            raise ValueError("write_static() was not called")
        doc = {"version": BUNDLE_VERSION, "run": self.run.to_json(), "steps": self._steps, "forcing": self._forcing,
               "pct": self._pct, "timings": timings or {}, "meta": meta}
        tmp = self.root / "bundle.json.tmp"
        tmp.write_text(json.dumps(doc, indent=1))
        os.replace(tmp, self.root / "bundle.json")
        return self.root


def _load_forcing(d: Path, entry: dict) -> Forcing:
    fill = entry.get("fill_levels_hpa")
    return Forcing(
        valid=parse_iso(entry["valid"]),
        lat=np.load(d / "lat.npy"), lon=np.load(d / "lon.npy"),
        levels_hpa=tuple(entry["levels_hpa"]),
        **{n: _mm(d / f"{n}.npy") for n in FORCING_3D + FORCING_2D},
        fill_levels_hpa=tuple(fill) if fill else None,
        **{n: (_mm(d / f"{n}.npy") if fill else None) for n in FORCING_FILL},
    )


def open_bundle(root: str | Path) -> InputBundle:
    """Open a finished store lazily: reads bundle.json and memory-maps the statics, forcing and pct; steps stay paths."""
    root = Path(root)
    doc = json.loads((root / "bundle.json").read_text())
    if doc.get("version") != BUNDLE_VERSION:
        raise ValueError(f"{root}: bundle version {doc.get('version')!r}")
    run = RunId.from_json(doc["run"])
    steps = [NpyStepLoader(parse_iso(s["t0"]), parse_iso(s["t1"]), root / s["dir"]) for s in doc["steps"]]
    forcing = [_load_forcing(root / f["dir"], f) for f in doc["forcing"]]
    pct = {}
    for key, ent in doc.get("pct", {}).items():
        pct[key] = {p: _mm(root / "pct" / f"{key}_p{p}.npy") for p in (10, 50, 90)}
        pct[key]["valid"] = parse_iso(ent["valid"])
    return InputBundle(run=run, steps=steps, forcing=forcing, pct=pct,
                       nbm_mask=_mm(root / "static" / "nbm_mask.npy"),
                       edge_dist_km=_mm(root / "static" / "edge_dist_km.npy"),
                       timings=doc.get("timings", {}), root=root, meta=doc.get("meta", {}))


def iter_steps(bundle: InputBundle) -> Iterator[StepInputs]:
    """Load steps one at a time (each StepInputs holds mmap views; drop it before the next for a flat RSS)."""
    for s in bundle.steps:
        yield s.load()


# ---------------------------------------------------------------- internal step schedule (DESIGN 1.1)

def internal_step_ends(max_lead_h: int = 264) -> list[int]:
    """Internal step boundaries as leads from the NBM cycle: hourly to 48, 3-hourly to 192, 6-hourly to `max_lead_h`."""
    out = list(range(1, min(48, max_lead_h) + 1))
    out += list(range(51, min(192, max_lead_h) + 1, 3))
    out += list(range(198, max_lead_h + 1, 6))
    return out


def step_dt_h(lead_end_h: int) -> int:
    """dt of the internal step that ends at a lead."""
    if lead_end_h <= 48:
        return 1
    if lead_end_h <= 192:
        return 3
    return 6


def remove_store(root: str | Path) -> None:
    """Retire a store folder: into ~/.Trash on a Mac (a person's machine: never delete there, workspace rule); deleted on a
    server, which has no Trash (moving ~310 MB per rebuild into a hidden folder only fills its disk), and on a Mac whose Trash
    refuses the move (launchd jobs cannot write it, see publish.discard_stage). Stores are regenerable program output."""
    root = Path(root)
    if not root.exists():
        return
    if sys.platform == "darwin":
        dest = Path.home() / ".Trash" / f"{root.name}-{datetime.now().strftime('%Y%m%d%H%M%S%f')}"
        try:
            shutil.move(str(root), str(dest))
            return
        except OSError:
            pass
    shutil.rmtree(root, ignore_errors=True)


__all__ = [
    "RunId", "StepInputs", "Forcing", "StepLoader", "InputBundle", "StepFields", "NpyStepLoader", "MemoryStepLoader",
    "BundleWriter", "open_bundle", "iter_steps", "bundle_dir", "default_bundle_root", "internal_step_ends", "step_dt_h",
    "GFS_LEVELS_HPA", "FILL_LEVELS_HPA", "E_SHAPE", "N_SHAPE", "utc", "iso", "parse_iso", "hours_between",
]
