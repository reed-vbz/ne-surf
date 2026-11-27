"""One seafloor for the whole map: depth tiles public/tiles/seafloor/{z}/{x}/{y}.png (512 px, two-byte depth, see encode_tile).

    python -m nesurf.seafloor_tiles            # ~2k tiles, a few minutes; NCEI OPeNDAP for both sources

Zooms 4-8: NOAA ETOPO 2022 (15 arc-second surface elevation, ~340 m at 43 N) over the map extent W-78..-55, S35..50.
Zoom 9 (512 px = 256-px zoom 10, ~110 m/px at 43 N): NOAA CRM vol. 1 (3 arc-second, ~90 m) where it covers (x -80..-64,
y 40..48), ETOPO where CRM has no data. deck overzooms zoom 9 beyond (Catmull-Rom in the shader); CRM carries no more detail.
Why one pyramid: the Depth look must read the same at every zoom and every place (Reed, 2026-10-13); three stitched sources did not.
Land keeps its elevation (the ocean mask clips the shore in the app). Sources (verified 2026-10-13): ETOPO 2022 THREDDS
https://www.ngdc.noaa.gov/thredds/dodsC/global/ETOPO2022/15s/15s_surface_elev_netcdf/ETOPO_2022_v1_15s_N90W180_surface.nc and
CRM https://www.ngdc.noaa.gov/thredds/dodsC/crm/crm_vol1.nc. Public domain (NOAA NCEI); credit "NOAA NCEI ETOPO 2022 and CRM".
"""
import json, math, shutil, sys, time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import numpy as np
from .common import REPO_ROOT

ETOPO_URL = "https://www.ngdc.noaa.gov/thredds/dodsC/global/ETOPO2022/15s/15s_surface_elev_netcdf/ETOPO_2022_v1_15s_N90W180_surface.nc"
CRM_URL = "https://www.ngdc.noaa.gov/thredds/dodsC/crm/crm_vol1.nc"
W, E, S, N = -78.0, -55.0, 35.0, 50.0          # the map's maxBounds (MarineMap BOUNDS are inside this)
CRM_BOX = (-80.0, -64.0, 40.0, 48.0)             # x0, x1, y0, y1 of CRM vol. 1
OUT = REPO_ROOT / "public" / "tiles" / "seafloor"
SIZE = 512
ZOOMS_ETOPO = range(4, 9)
ZOOM_CRM = 9


def lonlat_to_tile(lon, lat, z):
    n = 2 ** z
    x = int((lon + 180) / 360 * n)
    y = int((1 - math.log(math.tan(math.radians(lat)) + 1 / math.cos(math.radians(lat))) / math.pi) / 2 * n)
    return max(0, min(n - 1, x)), max(0, min(n - 1, y))


def tile_lonlat(x, y, z, size=SIZE):
    """Pixel-centre lon (size,) and lat (size,) of one tile."""
    n = 2 ** z
    px = (np.arange(size) + 0.5) / size
    lon = (x + px) / n * 360 - 180
    lat = np.degrees(np.arctan(np.sinh(np.pi * (1 - 2 * (y + px) / n))))
    return lon, lat


def tile_bbox(x, y, z):
    n = 2 ** z
    w = x / n * 360 - 180; e = (x + 1) / n * 360 - 180
    nn = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * y / n)))); s = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * (y + 1) / n))))
    return w, e, s, nn


def sample(grid, lat0, lon0, res, lats, lons):
    """Bilinear sample of a regular lat/lon grid (lat ascending rows, lon ascending cols) at lats (rows) x lons (cols); NaN outside."""
    nlat, nlon = grid.shape
    fi = (lats[:, None] - lat0) / res; fj = (lons[None, :] - lon0) / res
    inside = (fi >= 0) & (fi <= nlat - 1) & (fj >= 0) & (fj <= nlon - 1)
    i0 = np.clip(np.floor(fi).astype(int), 0, nlat - 2); j0 = np.clip(np.floor(fj).astype(int), 0, nlon - 2)
    ti = np.clip(fi - i0, 0, 1); tj = np.clip(fj - j0, 0, 1)
    v = grid[i0, j0] * (1 - ti) * (1 - tj) + grid[i0 + 1, j0] * ti * (1 - tj) + grid[i0, j0 + 1] * (1 - ti) * tj + grid[i0 + 1, j0 + 1] * ti * tj
    return np.where(inside, v, np.nan)


def encode_tile(elev):
    """Depth-only, two bytes: depth = (R·256 + G) · step, step = B / 100 m (0.25 m where the tile has shelf water shallower than
    500 m, 1 m where all its water is deeper; land and no data = 0). Deep tiles are smoothed by one cell: at 110 m/px the slope
    canyons are mostly noise and were most of the bytes. Three-byte 0.1 m Terrain-RGB made 290 MB of tiles; this makes a fifth."""
    from scipy.ndimage import gaussian_filter
    depth = np.clip(-np.asarray(elev, np.float64), 0.0, None)
    wet = depth > 0
    shallow = float(depth[wet].min()) < 500.0 if wet.any() else False
    step = 0.25 if shallow else 1.0
    if not shallow and wet.any(): depth = np.where(wet, gaussian_filter(depth, 1.0), 0.0)
    v = np.clip(np.round(depth / step), 0, 65535).astype(np.uint32)
    return np.stack([(v >> 8) & 255, v & 255, np.full(v.shape, int(round(step * 100)), np.uint32)], axis=-1).astype(np.uint8)


def write_tile(z, x, y, elev):
    from PIL import Image
    d = OUT / str(z) / str(x); d.mkdir(parents=True, exist_ok=True)
    Image.fromarray(encode_tile(elev), "RGB").save(d / f"{y}.png", optimize=True)


def reencode_existing():
    """Convert tiles written in the old three-byte Terrain-RGB form (0.1 m, offset 10000) to encode_tile's form, in place."""
    from PIL import Image
    files = sorted(OUT.glob("*/*/*.png")); n = 0
    for f in files:
        a = np.asarray(Image.open(f)).astype(np.int64)
        if a[..., 2].min() == a[..., 2].max() and a[0, 0, 2] in (25, 100): continue   # already converted
        elev = (a[..., 0] * 65536 + a[..., 1] * 256 + a[..., 2]) * 0.1 - 10000
        Image.fromarray(encode_tile(elev), "RGB").save(f, optimize=True); n += 1
        if n % 200 == 0: print(f"  re-encoded {n}/{len(files)}", flush=True)
    print(f"re-encoded {n} tiles")


def main():
    import xarray as xr
    t0 = time.time()
    print("ETOPO 2022 15s: six 15-degree tiles into one grid…", flush=True)
    # ETOPO 2022 15" is published as 15° x 15° files named by their north-west corner; cell centres at ±(k + 0.5)/240 degrees
    eres = 1 / 240
    nrow, ncol = int(round((N - S) / eres)), int(round((E - W) / eres))
    etopo = np.full((nrow, ncol), np.nan, np.float32)
    elat = S + (np.arange(nrow) + 0.5) * eres; elon = W + (np.arange(ncol) + 0.5) * eres
    for north in (45, 60):
        for west in (90, 75, 60):
            url = ETOPO_URL.replace("N90W180", f"N{north:02d}W{west:03d}")
            ds = xr.open_dataset(url)
            sub = ds["z"].sel(lat=slice(S - 0.01, N + 0.01), lon=slice(W - 0.01, E + 0.01))
            if sub.size == 0: continue
            g = sub.values.astype(np.float32); la = sub["lat"].values; lo = sub["lon"].values
            i = np.round((la - S) / eres - 0.5).astype(int); j = np.round((lo - W) / eres - 0.5).astype(int)
            ok_i = (i >= 0) & (i < nrow); ok_j = (j >= 0) & (j < ncol)
            etopo[np.ix_(i[ok_i], j[ok_j])] = g[np.ix_(ok_i, ok_j)]
            print(f"  N{north}W{west}: {g.shape} placed, {time.time() - t0:.0f}s", flush=True)
    missing = int(np.isnan(etopo).sum()); print(f"  grid {etopo.shape}, {missing} cells unfilled", flush=True)
    etopo = np.nan_to_num(etopo, nan=0.0)
    if OUT.exists(): shutil.rmtree(OUT)
    count = 0
    for z in ZOOMS_ETOPO:
        x0, y0 = lonlat_to_tile(W, N, z); x1, y1 = lonlat_to_tile(E, S, z)
        for x in range(x0, x1 + 1):
            for y in range(y0, y1 + 1):
                lon, lat = tile_lonlat(x, y, z)
                v = sample(etopo, elat[0], elon[0], eres, lat, lon)
                write_tile(z, x, y, np.nan_to_num(v, nan=0.0)); count += 1
        print(f"z{z} done ({count} tiles, {time.time() - t0:.0f}s)", flush=True)

    print("CRM 3\" for zoom 9…", flush=True)
    crm = xr.open_dataset(CRM_URL)["z"]
    z = ZOOM_CRM
    x0, y0 = lonlat_to_tile(W, N, z); x1, y1 = lonlat_to_tile(E, S, z)
    jobs = [(x, y) for x in range(x0, x1 + 1) for y in range(y0, y1 + 1)]
    cx0, cx1, cy0, cy1 = CRM_BOX

    def one(xy):
        x, y = xy
        lon, lat = tile_lonlat(x, y, z)
        base = np.nan_to_num(sample(etopo, elat[0], elon[0], eres, lat, lon), nan=0.0)
        w, e, s, n = tile_bbox(x, y, z)
        in_crm = e > cx0 and w < cx1 and n > cy0 and s < cy1
        if in_crm and float(base.min()) < 0:                     # some water here: pull the CRM cells with a margin for the bilinear taps
            m = 0.01
            for attempt in range(3):
                try:
                    piece = crm.sel(y=slice(max(s - m, cy0), min(n + m, cy1)), x=slice(max(w - m, cx0), min(e + m, cx1)))
                    g = piece.values.astype(np.float32); gy = piece["y"].values; gx = piece["x"].values
                    break
                except Exception as ex:                          # OPeNDAP hiccup: retry, then fall back to ETOPO for this tile
                    if attempt == 2: print(f"  CRM {x}/{y} failed ({ex}); ETOPO used", flush=True); g = None
                    else: time.sleep(2 + 3 * attempt)
            if g is not None and g.shape[0] > 1 and g.shape[1] > 1:
                if gy[0] > gy[-1]: g = g[::-1]; gy = gy[::-1]
                v = sample(g, gy[0], gx[0], float(gy[1] - gy[0]), lat, lon)
                base = np.where(np.isnan(v), base, v)
        write_tile(z, x, y, base)
        return in_crm

    with ThreadPoolExecutor(4) as pool:
        done = 0
        for used in pool.map(one, jobs):
            done += 1
            if done % 50 == 0: print(f"  z9 {done}/{len(jobs)} ({time.time() - t0:.0f}s)", flush=True)
    count += len(jobs)
    (OUT / "source.json").write_text(json.dumps({
        "sources": ["NOAA NCEI ETOPO 2022 (15 arc-second surface elevation), zooms 4-8 and zoom 9 outside CRM coverage", "NOAA NCEI Coastal Relief Model vol. 1 (3 arc-second), zoom 9 over x -80..-64, y 40..48"],
        "source_urls": [ETOPO_URL, CRM_URL], "encoding": "depth-only: depth_m = (R*256 + G) * B/100; land 0; B = 25 (0.25 m step, shelf tiles) or 100 (1 m, deep tiles, smoothed 1 cell)", "tile_px": SIZE, "zooms": [ZOOMS_ETOPO.start, ZOOM_CRM],
        "bounds": [W, S, E, N], "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "tiles": count, "display_only": True}, indent=1))
    print(f"wrote {count} tiles under {OUT} in {time.time() - t0:.0f}s")


if __name__ == "__main__":
    sys.exit(reencode_existing() if "--reencode" in sys.argv else main())
