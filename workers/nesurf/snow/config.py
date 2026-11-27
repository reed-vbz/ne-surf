"""Snow-engine configuration (CONTRACTS C10): the frozen `SnowConfig`, its hash and id, the backtest presets and `load_method()`.

`config_sha256(cfg)` = sha256 hex of ``json.dumps(asdict(cfg), sort_keys=True, separators=(",", ":"))``.
`method_id(cfg)` = mode + its key parameters (``lt_*``: ``-a<alpha>-t<tau_c>`` always) + every other non-default parameter, e.g.
``lt_additive-a0.5-t1000``; ``-a50v<alpha>`` is appended when the v5.0 alpha rule of DESIGN 1.3 applies.

Before the backtest has run there is no `method.json`, and `load_method()` returns `nbm_raw` (DESIGN 4.7). `START` holds the
DESIGN 1.2 start values, which only `--allow-unscored` (dev) may serve.
"""
from __future__ import annotations

import hashlib
import json
from dataclasses import asdict, dataclass, field, fields, replace
from pathlib import Path
from typing import Any

MODES = ("nbm_raw", "proto", "lapse", "phys0", "lt_additive", "lt_ratio", "lt_redistribute", "clim")
LT_MODES = ("lt_additive", "lt_ratio", "lt_redistribute")
STEERS = ("850", "700", "mean")
FROUDE = ("off", "scale", "gate")
FILL_SOURCES = ("ecmwf", "gfs", "hrdps")
# open-water convection mask variants (DESIGN 1.4; orchestrator decision 2026-10-02 after B3 + review-2 found the rule as written
# firing over the open ocean in synoptic storms): "spec" = the DESIGN 1.4 rule as written; "shallow" = that rule AND RH700 below
# orographic.OW_SHALLOW_RH700_PCT at the source cells (lake/sea-effect is shallow convection under a dry mid-troposphere,
# synoptic storms are deep and saturated); "lakes" = that rule with source cells only on the Great Lakes and Lake Champlain.
OWMASKS = ("spec", "shallow", "lakes")

METHOD_PATH = Path(__file__).resolve().parent / "method.json"


@dataclass(frozen=True)
class SnowConfig:
    version: int = 1
    mode: str = "nbm_raw"            # nbm_raw | proto | lapse | phys0 | lt_additive | lt_ratio | lt_redistribute | clim
    alpha: float = 0.5               # LT strength (lt_* modes)
    tau_c: float = 1000.0            # s
    tau_f: float = 1000.0            # s
    nm: float | str = 0.005          # s-1, or "diagnose"
    steer: str = "850"               # "850" | "700" | "mean"
    heff_short_km: float = 15.0      # FWHM, leads <= 36 h
    heff_long_km: float = 50.0       # FWHM, leads > 36 h
    heff_fill_km: float = 60.0       # FWHM, fill model
    froude: str = "off"              # off | scale (min(1, Fr/froude_crit)) | gate (0 if Fr < froude_crit/2); Fr per range, DESIGN 1.2a
    froude_crit: float = 1.0         # Muccilli's Greens value [V]; swept 0.75 / 1.0 / 1.25
    window_px: int = 512             # 512 (stride 384) | 256 (stride 192)
    steady: bool = True              # flow-steadiness taper on alpha
    steady_lo: float = 0.5           # |mean vector| / mean speed at which the taper reaches 0 [G]
    steady_hi: float = 0.7           # ... and 1 [G]
    r_min: float = 0.5               # lt_ratio, clim, and the percentile LT factor
    r_max: float = 2.0               # lt_ratio, clim
    clim_gamma: float = 1.0          # clim exponent on C / G(C, heff)
    kcap: float = 3.0                # caps the INCREMENT only: Q <= max(Q_nbm, kcap * window P95 of wet NBM QPF)
    min_wet_px: int = 100            # windows with fewer wet E pixels get no increment
    pct_min_qnbm_mm: float = 0.5     # window Q_nbm below this -> percentile LT factor 1
    wet_qpf_mm_h: float = 0.05
    wet_rh_pct: float = 85.0
    ramp_w_m: float = 300.0
    ramp_offset_m: float = -50.0
    kuchera: bool = False            # kappa
    slr_min: float = 3.0
    slr_max: float = 30.0
    lapse_beta_per_100m: float = 0.0 # lapse mode, fraction per 100 m
    lake_dt_c: float = 13.0          # open-water convection mask (any ice-free water, DESIGN 1.4): T_sfc - T850 threshold
    lake_fetch_km: float = 80.0
    lake_rh_pct: float = 70.0
    lake_icec_max: float = 0.5
    lake_zone_km: float = 150.0
    owmask: str = "shallow"          # spec | shallow (+ RH700 < 60% at the source cells) | lakes (Great Lakes + Champlain only)
    fill_source: str = "ecmwf"       # ecmwf | gfs | hrdps (hrdps only if family h1 exists)
    feather_km: float = 75.0
    widen: float = 1.0
    lift_rh_pct: float = 85.0
    lift_smax_mm_h: float = 20.0

    def __post_init__(self):
        # Canonical field types (review fix): SnowConfig(alpha=1) == SnowConfig(alpha=1.0) as dataclasses, but json.dumps writes
        # "1" vs "1.0", so the two equal configs used to get different config_sha256 values (and a method.json written from the
        # int form failed load_method's hash check). Floats are stored as float, ints as int, bools as bool.
        for f in fields(self):
            v = getattr(self, f.name)
            if f.type == "float" or (f.type == "float | str" and not isinstance(v, str)):
                if isinstance(v, bool) or not isinstance(v, (int, float)):
                    raise ValueError(f"{f.name} must be a number, got {v!r}")
                object.__setattr__(self, f.name, float(v))
            elif f.type == "int":
                if isinstance(v, bool) or not isinstance(v, (int, float)) or float(v) != int(v):
                    raise ValueError(f"{f.name} must be an integer, got {v!r}")
                object.__setattr__(self, f.name, int(v))
            elif f.type == "bool":
                if not isinstance(v, bool):
                    if v in (0, 1) and not isinstance(v, float):
                        object.__setattr__(self, f.name, bool(v))
                    else:
                        raise ValueError(f"{f.name} must be a bool, got {v!r}")
            elif f.type == "str" and not isinstance(v, str):
                raise ValueError(f"{f.name} must be a string, got {v!r}")
        if self.version != 1:
            raise ValueError(f"SnowConfig.version {self.version} != 1")
        if self.mode not in MODES:
            raise ValueError(f"unknown mode {self.mode!r}")
        if self.steer not in STEERS:
            raise ValueError(f"unknown steer {self.steer!r}")
        if self.froude not in FROUDE:
            raise ValueError(f"unknown froude {self.froude!r}")
        if self.owmask not in OWMASKS:
            raise ValueError(f"unknown owmask {self.owmask!r}")
        if self.fill_source not in FILL_SOURCES:
            raise ValueError(f"unknown fill_source {self.fill_source!r}")
        if self.window_px not in (256, 512):
            raise ValueError(f"window_px must be 256 or 512, got {self.window_px}")
        if not (isinstance(self.nm, (int, float)) or self.nm == "diagnose"):
            raise ValueError(f"nm must be a number or 'diagnose', got {self.nm!r}")

    # convenience (not part of the hash: methods, not fields)
    @property
    def window_stride(self) -> int:
        return 384 if self.window_px == 512 else 192

    def heff_km(self, lead_h: float) -> float:
        """FWHM of the NBM effective-terrain filter at a lead (h since the NBM cycle): short <= 36 h, long after."""
        return self.heff_short_km if lead_h <= 36 else self.heff_long_km

    @property
    def is_lt(self) -> bool:
        return self.mode in LT_MODES

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


DEFAULT = SnowConfig()
START = SnowConfig(mode="lt_additive")  # DESIGN 1.2 start values (dev `--allow-unscored` only)


def config_json(cfg: SnowConfig) -> str:
    return json.dumps(asdict(cfg), sort_keys=True, separators=(",", ":"))


def config_sha256(cfg: SnowConfig) -> str:
    return hashlib.sha256(config_json(cfg).encode("utf-8")).hexdigest()


def from_dict(d: dict[str, Any]) -> SnowConfig:
    """Build a SnowConfig from a (possibly partial) dict; unknown keys raise. Missing keys take the defaults."""
    names = {f.name for f in fields(SnowConfig)}
    unknown = set(d) - names
    if unknown:
        raise ValueError(f"unknown SnowConfig keys: {sorted(unknown)}")
    vals = dict(d)
    # JSON has no int/float distinction issues for these, but keep the field types stable for the hash
    for f in fields(SnowConfig):
        if f.name in vals and f.type in ("float",) and isinstance(vals[f.name], int) and not isinstance(vals[f.name], bool):
            vals[f.name] = float(vals[f.name])
    if "nm" in vals and isinstance(vals["nm"], int) and not isinstance(vals["nm"], bool):
        vals["nm"] = float(vals["nm"])
    return SnowConfig(**vals)


# ---------------------------------------------------------------- method id

_SHORT = {
    "tau_f": "tf", "nm": "nm", "steer": "s", "heff_short_km": "hs", "heff_long_km": "hl", "heff_fill_km": "hf",
    "froude": "fr", "froude_crit": "fc", "window_px": "w", "steady": "st", "steady_lo": "stlo", "steady_hi": "sthi",
    "r_min": "rmin", "r_max": "rmax", "clim_gamma": "g", "kcap": "k", "min_wet_px": "mw", "pct_min_qnbm_mm": "pq",
    "wet_qpf_mm_h": "wq", "wet_rh_pct": "wrh", "ramp_w_m": "W", "ramp_offset_m": "ro", "kuchera": "ku", "slr_min": "slrmin",
    "slr_max": "slrmax", "lapse_beta_per_100m": "b", "lake_dt_c": "ldt", "lake_fetch_km": "lf", "lake_rh_pct": "lrh",
    "lake_icec_max": "li", "lake_zone_km": "lz", "owmask": "ow", "fill_source": "fill", "feather_km": "fk", "widen": "wd",
    "lift_rh_pct": "lrhl", "lift_smax_mm_h": "lsm", "alpha": "a", "tau_c": "t",
}


def _fmt(v: Any) -> str:
    if isinstance(v, bool):
        return "1" if v else "0"
    if isinstance(v, float):
        return f"{v:g}"
    return str(v)


def method_id(cfg: SnowConfig, alpha_v50: float | None = None) -> str:
    parts = [cfg.mode]
    skip = {"version", "mode"}
    if cfg.is_lt:
        parts += [f"a{_fmt(cfg.alpha)}", f"t{_fmt(cfg.tau_c)}"]
        skip |= {"alpha", "tau_c"}
    for f in fields(SnowConfig):
        if f.name in skip:
            continue
        v, d = getattr(cfg, f.name), getattr(DEFAULT, f.name)
        if v != d or type(v) is not type(d):
            parts.append(f"{_SHORT.get(f.name, f.name)}{_fmt(v)}")
    if alpha_v50 is not None:
        parts.append(f"a50v{_fmt(float(alpha_v50))}")
    return "-".join(parts)


# ---------------------------------------------------------------- backtest presets (DESIGN 4.3)

FAMILIES = ("a", "b", "f1", "p0", "L", "L+heff", "L+steer", "L+Nm", "L+Fr", "L+mode", "L+win", "L+W", "L+ku", "L+ow", "clim")
ALPHAS = (0.25, 0.5, 1.0)
TAUS = (600.0, 1000.0, 1600.0)
HEFF_SCALES = (2.0 / 3.0, 1.0, 2.0)


def _uniq(cfgs: list[SnowConfig]) -> list[SnowConfig]:
    seen, out = set(), []
    for c in cfgs:
        if c not in seen:
            seen.add(c)
            out.append(c)
    return out


def presets(base: SnowConfig | None = None) -> dict[str, list[SnowConfig]]:
    """Backtest candidates per family (DESIGN 4.3), in run order.

    `base` is the L family's in-fold winner (the L+X families fix tau at it and sweep alpha plus their own parameter); it defaults
    to `START` (lt_additive, alpha 0.5, tau 1000 s). Families h1, e1, f2, f3 are not SnowConfig sweeps and are not listed.
    For `lt_ratio` the alpha sweep is kept (B3 decides whether alpha enters the ratio form; duplicates cost one solve set).
    """
    b = START if base is None else base
    if not b.is_lt:
        raise ValueError("presets(base) needs an lt_* base config")
    lt0 = replace(START, tau_c=b.tau_c, tau_f=b.tau_f)
    out: dict[str, list[SnowConfig]] = {}
    out["a"] = [SnowConfig(mode="nbm_raw")]
    out["b"] = [SnowConfig(mode="proto")]
    out["f1"] = [SnowConfig(mode="lapse", lapse_beta_per_100m=x) for x in (0.02, 0.05, 0.10, 0.20)]
    out["p0"] = [SnowConfig(mode="phys0", ramp_w_m=w) for w in (150.0, 300.0, 450.0)]
    out["L"] = [replace(START, alpha=a, tau_c=t, tau_f=t) for a in ALPHAS for t in TAUS]
    out["L+heff"] = [replace(lt0, alpha=a, heff_short_km=round(15.0 * s, 3), heff_long_km=round(50.0 * s, 3))
                     for a in ALPHAS for s in HEFF_SCALES]
    out["L+steer"] = [replace(lt0, alpha=a, steer=s) for a in ALPHAS for s in STEERS]
    out["L+Nm"] = [replace(lt0, alpha=a, nm=n) for a in ALPHAS for n in (0.005, "diagnose")]
    out["L+Fr"] = _uniq([replace(lt0, alpha=a, froude=h, froude_crit=(1.0 if h == "off" else fc))
                         for a in ALPHAS for h in FROUDE for fc in (0.75, 1.0, 1.25)])
    out["L+mode"] = [replace(lt0, alpha=a, mode=m) for a in ALPHAS for m in LT_MODES]
    out["L+win"] = [replace(lt0, alpha=a, window_px=256) for a in ALPHAS]
    out["L+W"] = [replace(lt0, alpha=a, ramp_w_m=w) for a in ALPHAS for w in (150.0, 300.0, 450.0)]
    out["L+ku"] = [replace(lt0, alpha=a, kuchera=k) for a in ALPHAS for k in (False, True)]
    # open-water mask variant x alpha (orchestrator decision 2026-10-02); the mask is a post-factor on the cached LT solve: 0 solve sets
    out["L+ow"] = [replace(lt0, alpha=a, owmask=m) for a in ALPHAS for m in OWMASKS]
    out["clim"] = [SnowConfig(mode="clim", clim_gamma=g, heff_short_km=b.heff_short_km, heff_long_km=b.heff_long_km)
                   for g in (0.5, 0.75, 1.0)]
    assert tuple(out) == FAMILIES
    return out


# ---------------------------------------------------------------- method.json

@dataclass(frozen=True)
class Method:
    """What production serves. `source` = "method.json" or "default" (no file: nbm_raw)."""

    cfg: SnowConfig
    config_sha256: str
    passed: bool
    source: str
    raw: dict = field(default_factory=dict, compare=False, hash=False)

    @property
    def alpha_v50(self) -> float | None:
        """DESIGN 1.3 v5.0 alpha (method.json nbm_imprint.alpha_v50); only meaningful for lt_* configs."""
        a = (self.raw.get("nbm_imprint") or {}).get("alpha_v50")
        return float(a) if (a is not None and self.cfg.is_lt) else None

    @property
    def id(self) -> str:
        return method_id(self.cfg, self.alpha_v50)

    def served_cfg(self, nbm_version: str) -> SnowConfig:
        """The config a run on `nbm_version` must use (review addition): on blendv5.0 with an `alpha_v50`, alpha = alpha_v50
        (DESIGN 1.3: "alpha is adjusted ... written as alpha_v50"); otherwise `cfg` unchanged (v4.3 replays keep the fitted alpha)."""
        a = self.alpha_v50
        if a is not None and nbm_version == "blendv5.0":
            return replace(self.cfg, alpha=a)
        return self.cfg

    def id_for(self, nbm_version: str) -> str:
        """`method.id` for a run on `nbm_version` (the -a50v suffix only where alpha_v50 is actually served)."""
        return method_id(self.cfg, self.alpha_v50 if nbm_version == "blendv5.0" else None)


def load_method(path: str | Path | None = None) -> Method:
    """Read `W/nesurf/snow/method.json` (C10). No file -> `nbm_raw`, passed False, source "default".

    Raises ValueError on a wrong version or when `config_sha256` does not match the config (a hand-edited method.json).
    A file with `passed: false` serves `nbm_raw` whatever its config says (DESIGN 4.7). Provenance against the results file is
    run.py's check (B4/B5), not this function's.
    """
    p = Path(path) if path is not None else METHOD_PATH
    if not p.exists():
        cfg = SnowConfig(mode="nbm_raw")
        return Method(cfg, config_sha256(cfg), False, "default", {})
    raw = json.loads(p.read_text())
    if raw.get("version") != 1:
        raise ValueError(f"{p}: method.json version {raw.get('version')!r} != 1")
    passed = raw.get("passed", False) is True
    if passed and not raw.get("config"):
        raise ValueError(f"{p}: passed method.json without a config")
    cfg = from_dict(raw.get("config") or {"mode": "nbm_raw"})
    want = raw.get("config_sha256")
    got = config_sha256(cfg)
    # review fix: a passed method must carry its hash (C10 always writes it); a missing hash used to be accepted unchecked
    if passed and want is None:
        raise ValueError(f"{p}: passed method.json without config_sha256")
    if want is not None and want != got:
        raise ValueError(f"{p}: config_sha256 {want} does not match the config ({got})")
    if not passed:
        cfg = SnowConfig(mode="nbm_raw")
        got = config_sha256(cfg)
    return Method(cfg, got, passed, "method.json", raw)
