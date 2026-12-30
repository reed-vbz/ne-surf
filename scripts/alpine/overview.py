"""Retry overviews as single validated COG ranges on slow connections.
WorldCover 2021 stores the coarsest overview (~3 MB) at the start of the TIFF.
"""

from region import *
import zlib, io
import numpy as np
from PIL import TiffImagePlugin


def read_range(url, lo, hi):
    result = subprocess.run(
        [
            "curl",
            "--connect-timeout",
            "20",
            "--max-time",
            "240",
            "--retry",
            "2",
            "-fsSL",
            "-r",
            f"{lo}-{hi}",
            url,
        ],
        capture_output=True,
        check=True,
    )
    assert len(result.stdout) == hi - lo + 1
    return result.stdout


def block_window(url, left, top, width, height):
    """Read just the intersecting original-resolution blocks on slow links."""
    stream = io.BytesIO(read_range(url, 0, 24575))
    header = stream.read(8)
    assert header[:4] == b"II*\x00"
    stream.seek(int.from_bytes(header[4:8], "little"))
    t = TiffImagePlugin.ImageFileDirectory_v2(header)
    t.load(stream)
    assert (t[256], t[257], t[259], t[277], t[317], t[322], t[323], len(t[324])) == (
        12000,
        12000,
        8,
        4,
        2,
        1024,
        1024,
        144,
    )
    result = np.empty((height, width, 4), dtype=np.uint16)
    for y in range(top // 1024, (top + height - 1) // 1024 + 1):
        for x in range(left // 1024, (left + width - 1) // 1024 + 1):
            i = y * 12 + x
            start = t[324][i]
            data = read_range(url, start, start + t[325][i] - 1)
            raw = np.frombuffer(zlib.decompress(data), "<u2").reshape(1024, 1024, 4)
            x0 = x * 1024
            y0 = y * 1024
            l = max(x0, left)
            r = min(x0 + 1024, left + width)
            a = max(y0, top)
            b = min(y0 + 1024, top + height)
            v = np.cumsum(raw[a - y0 : b - y0, : r - x0], axis=1, dtype="uint16")
            result[a - top : b - top, l - left : r - left] = v[:, l - x0 :]
    return result.transpose(2, 0, 1)


def retry(tile):
    x, y = tile
    output = satellite_path(x, y)
    if output.exists():
        return True
    url = f"https://esa-worldcover-s2.s3.amazonaws.com/rgbnir/2021/N{y:02d}/ESA_WorldCover_10m_2021_v200_N{y:02d}W{-x:03d}_S2RGBNIR.tif"
    try:
        data = read_range(url, 0, 3599999)
        f = io.BytesIO(data)
        h = f.read(8)
        assert h[:4] == b"II*\x00"
        i = int.from_bytes(h[4:8], "little")
        for _ in range(5):
            f.seek(i)
            t = TiffImagePlugin.ImageFileDirectory_v2(h)
            t.load(f)
            i = t.next
        assert (t[256], t[257], t[259], t[277], t[317], t[322], t[323]) == (750, 750, 8, 4, 2, 1024, 1024)
        start = t[324][0]
        stop = start + t[325][0]
        if stop > len(data):
            data += read_range(url, len(data), stop - 1)
        raw = np.frombuffer(zlib.decompress(data[start:stop]), "<u2").reshape(1024, 1024, 4)
        a = np.cumsum(raw[:750, :750, :], axis=1, dtype="uint16").transpose(2, 0, 1)
        np.save(output, a)
        print(output.name, a.mean(), flush=True)
        return True
    except Exception as e:
        print("Unavailable", x, y, str(e)[:120], flush=True)
        return False


if __name__ == "__main__":
    tileset = (
        sorted(
            {
                cell
                for k in sys.argv[1:]
                for t in tiles(area(k, True), 9)
                for cell in squares(degrees(extent(t)))
            }
        )
        if len(sys.argv) > 1
        else satellite_cells()
    )
    if not batch(retry, tileset, 1):
        sys.exit(1)
