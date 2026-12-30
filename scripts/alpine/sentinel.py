"""Get a window of ESA WorldCover's 2021 Sentinel-2 composite for imagery gaps."""

import numpy as np
import rasterio
from rasterio.windows import Window
from PIL import Image
from region import *


def pixel_axes(b, size):
    u = (np.arange(size) + 0.5) / size
    return (b[0] + u * (b[2] - b[0])) * 360 - 180, np.degrees(
        np.arctan(np.sinh((1 - 2 * (b[1] + u * (b[3] - b[1]))) * np.pi))
    )


def image(b, size, high=False, heights=None):
    lon, lat = pixel_axes(b, size)
    result = np.zeros((size, size, 4), np.float32)
    for x, y in squares(degrees(b)):
        rows = (lat >= y) & (lat < y + 1)
        cols = (lon >= x) & (lon < x + 1)
        if not rows.any() or not cols.any():
            continue
        n = 12000 if high else 750
        v = np.clip((y + 1 - lat[rows]) * n - 0.5, 0, n - 1.001)
        u = np.clip((lon[cols] - x) * n - 0.5, 0, n - 1.001)
        if high:
            uri = f"https://esa-worldcover-s2.s3.amazonaws.com/rgbnir/2021/N{y:02d}/ESA_WorldCover_10m_2021_v200_N{y:02d}W{-x:03d}_S2RGBNIR.tif"
            left, top = int(u.min()), int(v.min())
            window = Window(left, top, int(u.max()) + 2 - left, int(v.max()) + 2 - top)
            if os.environ.get("ALPINE_COG_RANGES"):
                from overview import block_window

                arr = block_window(uri, left, top, window.width, window.height)
            else:
                with rasterio.Env(
                    GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR",
                    GDAL_HTTP_TIMEOUT="200",
                    GDAL_HTTP_MAX_RETRY="1",
                    GDAL_HTTP_RETRY_DELAY="2",
                    GDAL_CACHEMAX=33554432,
                ):
                    with rasterio.open("/vsicurl/" + uri) as src:
                        arr = src.read(window=window)
            u = u - left
            v = v - top
        elif satellite_path(x, y).exists():
            arr = np.load(satellite_path(x, y))
        else:
            # Ocean-only cells can lack an optical tile. Reject any actual
            # land coverage gap rather than presenting it as open water.
            if heights is None or heights[np.ix_(rows, cols)].max() > 0:
                raise ValueError(f"Missing regional imagery {x} {y}")
            continue
        col = u.astype(int)
        row = v.astype(int)
        data = arr.transpose((1, 2, 0))
        a = (u - col)[None, :, None]
        d = (v - row)[:, None, None]
        result[np.ix_(rows, cols)] = sum(
            weight * data[np.ix_(row + j, col + i)]
            for i, j, weight in (
                (0, 0, (1 - a) * (1 - d)),
                (1, 0, a * (1 - d)),
                (0, 1, (1 - a) * d),
                (1, 1, a * d),
            )
        )
    rgb = ((np.maximum(result[:, :, :3] - [70, 95, 65], 0) / 2250) ** 0.78) * 255
    rgb[(result[:, :, 3] < 310) & (result[:, :, 0] < 880)] = [29, 57, 73]
    return Image.fromarray(np.clip(rgb, 0, 255).astype("u1"))


def missing(k):
    forest = CACHE / (k + "-forest.jpg")
    qc = CACHE / (k + "-qc.png")
    if qc.exists():
        a = Image.open(qc).convert("RGBA").resize((96, 96))
        return np.mean(np.array(a)[:, :, 3] < 245) > 0.001
    if forest.exists():
        a = np.array(Image.open(forest).resize((96, 96)))
        return np.mean(a.min(axis=2) > 247) > 0.001 or np.mean(a.max(axis=2) < 6) > 0.008
    return True


def patch(k):
    out = CACHE / (k + "-s2.png")
    if out.exists():
        return True
    for i in range(3):
        try:
            val = image(area(k, False), min(1200, max(256, int(places[k]["header"]["span"] / 8))), True)
            val.save(out)
            print(k, val.width, flush=True)
            return True
        except Exception as e:
            print(k, str(e)[:128], flush=True)
            time.sleep(1 + i)
    return False


if __name__ == "__main__":
    requested = sys.argv[1:]
    wanted = (
        [k for k, p in places.items() if p["ca"] and p["province"] != "qc"]
        if requested == ["canada"]
        else requested or [k for k in places if missing(k)]
    )
    if not batch(patch, wanted, 2):
        sys.exit(1)
