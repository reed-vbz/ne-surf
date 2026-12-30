"""Sample a real DTM over the pistes and the surrounding resort.
The same Web Mercator frames register every raster and path.
"""

from sources import *
from focus import focus
import rasterio
import numpy as np


def trail_box(k):
    x, y, s, length = frame(k)
    a, b, side = focus(k)
    cx = (x - 0.5 + s * a / length) * WORLD
    cy = (0.5 - y + s * b / length) * WORLD
    r = side / 2 * s / length * WORLD
    return cx - r, cy - r, cx + r, cy + r


def dtm(box, n, canada):
    if canada:
        a, b, c, d = box
        # WCS uses inclusive pixel centres. ArcGIS takes outside edges.
        step = (c - a) / n
        r = step * 0.5
        crs = "urn:ogc:def:crs:EPSG::3857"
        args = dict(
            service="WCS",
            version="1.1.1",
            request="GetCoverage",
            identifier="dtm",
            boundingbox=f"{a+r},{b+r},{c-r},{d-r}," + crs,
            format="image/geotiff",
            GridBaseCRS=crs,
            GridOrigin=f"{a+r},{d-r}",
            GridOffsets=f"{step},-{step}",
            GridType="urn:ogc:def:method:WCS:1.1:2dSimpleGrid",
        )
        return "https://datacube.services.geo.ca/ows/elevation?" + urlencode(args)
    args = dict(
        bbox=",".join("%.4f" % v for v in box),
        bboxSR=3857,
        imageSR=3857,
        format="tiff",
        size=f"{n},{n}",
        f="image",
        interpolation="RSP_BilinearInterpolation",
        pixelType="F32",
        renderingRule='{"rasterFunction":"None"}',
    )
    return (
        "https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/exportImage?"
        + urlencode(args)
    )


def read_raster(path, box):
    with rasterio.open(path) as f:
        assert f.crs.to_epsg() == 3857 and abs(f.width - f.height) <= 1 and f.count == 1
        err = max(abs(a - b) for a, b in zip(box, f.bounds)) / f.transform.a
        assert err < 0.25, (path.name, err, f.bounds, box)
        # WCS can round either dimension down a sample even when extents
        # match exactly. Rasterio resamples within the verified bounds.
        n = min(f.width, f.height)
        z = f.read(1, out_shape=(n, n), resampling=rasterio.enums.Resampling.bilinear)
        mask = np.isfinite(z) & (z >= -100) & (z < 2450)
        if f.nodata is not None:
            mask &= z != f.nodata
        return z, mask


def acquire(item):
    k, close = item
    ca = places[k]["ca"]
    out = CACHE / (k + ("-core.tif" if close else "-hrdem.tif"))
    if out.exists():
        return True
    box = trail_box(k) if close else bounds(k)
    n = (896 if close else 1280) if ca else 960
    if close:
        n = min(n, max(512, round(focus(k)[-1] / 1.08)))
    n = projected_size(n)
    for size in [n, n + 8, n - 8]:
        if download(out, dtm(box, size, ca), (b"II", b"MM"), 8192, 1):
            z, valid = read_raster(out, box)
            print(
                out.name,
                len(z),
                round(float(valid.mean()), 4),
                np.percentile(z[valid], [0, 50, 100]).round(2) if valid.any() else "No coverage",
                flush=True,
            )
            return True
    return False


if __name__ == "__main__":
    args = sys.argv[1:]
    keys = sorted([k for k, p in places.items() if p["page"]], key=lambda k: (not places[k]["curated"], k))
    if args == ["canada"]:
        tasks = [(k, False) for k in keys if places[k]["ca"]]
    elif args == ["cores"]:
        tasks = [(k, True) for k in keys if places[k]["kind"] == "ski"]
    else:
        tasks = [(k, True) for k in args] + [(k, False) for k in args if places[k]["ca"]]
    if not batch(acquire, tasks, 2):
        sys.exit(1)
