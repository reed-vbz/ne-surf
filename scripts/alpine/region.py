"""Bounded offline source cache for the shared regional horizon and atlas fallback.
Only request a WorldCover 2021 overview and Terrarium tiles touching a resort.
"""

from sources import *


def area(key, region):
    x, y, s, span = frame(key, region)
    return x - s / 2, y - s / 2, x + s / 2, y + s / 2


def degrees(b):
    x1, y1, x2, y2 = b
    lat = lambda v: math.degrees(math.atan(math.sinh((1 - 2 * v) * math.pi)))
    return 360 * x1 - 180, lat(y2), 360 * x2 - 180, lat(y1)


def squares(b):
    x, y, e, n = b
    for i in range(math.floor(x), math.ceil(e)):
        for j in range(math.floor(y), math.ceil(n)):
            yield i, j


def tiles(b, z):
    return [(z, x, y) for x, y in squares([v * 2**z for v in b])]


def horizon():
    return sorted({tile for key in places for tile in tiles(area(key, True), 9)})


def extent(t):
    z, x, y = t
    return [c / (2**z) for c in (x, y, x + 1, y + 1)]


def satellite_cells():
    # The horizon intersects only open Gulf of St. Lawrence water in these
    # WorldCover cells. The encoder independently checks every absent cell.
    return sorted({tile for t in horizon() for tile in squares(degrees(extent(t)))} - {(-64, 48), (-60, 49)})


def satellite_path(x, y):
    return CACHE / f"S2_N{y:02d}W{-x:03d}.npy"


def satellite(item):
    import rasterio, numpy as np

    x, y = item
    path = satellite_path(x, y)
    if path.exists():
        return True
    url = f"https://esa-worldcover-s2.s3.amazonaws.com/rgbnir/2021/N{y:02d}/ESA_WorldCover_10m_2021_v200_N{y:02d}W{-x:03d}_S2RGBNIR.tif"
    for i in range(3):
        try:
            with rasterio.Env(
                GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR",
                GDAL_HTTP_TIMEOUT="120",
                GDAL_CACHEMAX=16777216,
                GDAL_HTTP_MAX_RETRY="1",
                GDAL_HTTP_RETRY_DELAY="2",
            ):
                with rasterio.open("/vsicurl/" + url) as d:
                    assert d.width == 12000 and d.crs.to_epsg() == 4326 and d.bounds.left == x
                    a = d.read(out_shape=(4, 750, 750))
                    np.save(path, a)
            print(path.name, flush=True)
            return True
        except Exception as e:
            if "404" in str(e):
                break
            print("Retry", item, str(e)[:120], flush=True)
            time.sleep(1 + i)
    print("Unavailable", item, flush=True)
    return False


def dem_path(z, x, y):
    return CACHE / f"t{z}_{x}_{y}.png"


def dem(item):
    z, x, y = item
    return download(
        dem_path(z, x, y),
        f"https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png",
        (b"\x89PNG",),
    )


if __name__ == "__main__":
    if "peaks" in sys.argv:
        wanted = sorted({t for k, p in places.items() if not p["page"] for t in tiles(area(k, False), 12)})
        print("Other peaks", len(wanted), flush=True)
        if not batch(dem, wanted, 3):
            sys.exit(1)
    if "satellite" in sys.argv:
        cells = satellite_cells()
        print("Region overview", len(cells), flush=True)
        batch(satellite, cells, 2)
    if "height" in sys.argv:
        wanted = sorted({t for q in horizon() for t in tiles(extent(q), 10)})
        print("Terrain coverage", len(wanted), flush=True)
        if not batch(dem, wanted, 3):
            sys.exit(1)
    if "canada" in sys.argv:
        wanted = sorted(
            {t for k, p in places.items() if p["ca"] and p["page"] for t in tiles(area(k, False), 13)}
        )
        print("Canadian ski terrain", len(wanted), flush=True)
        if not batch(dem, wanted, 3):
            sys.exit(1)
