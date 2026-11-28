"""Physics checks for the nearshore table: a plane beach has an analytic answer (Snell refraction)."""
import math

import numpy as np
import pytest

waveray = pytest.importorskip("waveray")   # optional extra: pip install -e '.[nearshore]'
from waveray import LocalGrid, SiteModel

from nesurf.nearshore import DIRS, FREQS, k2_table, train_k2, wavenumber


def _plane_beach():
    x = np.arange(-1000, 30000, 250.0)
    y = np.arange(-30000, 30000, 250.0)
    depth = np.tile(np.clip(x * 0.002, -5, 60), (y.size, 1))     # 1:500, shore faces east (90 deg)
    grid = LocalGrid(x=x, y=y, depth=depth)
    m = SiteModel.build(bathy=grid, target=(5000.0, 0.0), boundary_points=[(29000.0, 0.0)],
                        freqs=FREQS, dirs=DIRS, nsub=9, cf_jonswap=None)
    return m.operator


def test_plane_beach_matches_snell():
    op = _plane_beach()
    k2 = k2_table(op, 60.0)
    fi = int(np.argmin(abs(FREQS - 0.1)))
    f = FREQS[fi]
    k60, kt = float(wavenumber(f, 60.0)), float(wavenumber(f, op.depth_target))
    for d in (95.0, 115.0, 125.0, 145.0):
        th0 = math.radians(d - 90.0)
        tht = math.asin(math.sin(th0) * k60 / kt)
        kr2 = math.cos(th0) / math.cos(tht)
        j = int(np.argmin(abs(DIRS - d)))
        assert abs(k2[fi, j] - kr2) < 0.05, (d, k2[fi, j], kr2)
    # swell from the land side never arrives
    assert k2[fi, int(np.argmin(abs(DIRS - 265.0)))] == 0.0


def test_train_weighting_is_a_mean():
    tbl = {"k2": np.full((FREQS.size, DIRS.size), 0.7)}
    assert abs(train_k2(tbl, FREQS, DIRS, 1.0, 10.0, 100.0, "swell") - 0.7) < 1e-9
    assert abs(train_k2(tbl, FREQS, DIRS, 1.0, 5.0, 350.0, "windsea") - 0.7) < 1e-9
