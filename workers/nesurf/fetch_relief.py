"""Fetch the source blocks for the coastal atlas, without downloading 1.3 GB.

NOAA Coastal Relief Model v1 Northeast (2023), 1 arc second, EGM2008.
This partial, sparse copy is ONLY for the precise windows in coastal_window.
"""
import argparse
import math
import struct
from pathlib import Path

from .common import load_spots, make_session

URL = "https://www.ngdc.noaa.gov/mgg/coastal/crm/data/geotiff/cudem/crm_vol1_2023.tif"
SIZE = 1324076523


def coastal_window(spot):
    lon, lat = spot["location"]["lon"], spot["location"]["lat"]
    x = round((77 + lon) * 3600)
    y = round((46 - lat) * 3600)
    return x - 373, y - 270, 746, 540


def fetch(path):
    session = make_session()

    def read(a, b):
        response = session.get(URL, headers={"Range": f"bytes={a}-{b-1}"}, timeout=36)
        if (response.status_code != 206 or response.headers.get("Content-Range") != f"bytes {a}-{b-1}/{SIZE}"
                or len(response.content) != b-a):
            raise ValueError("CRM file changed or range unsupported")
        return response.content

    header = read(0, 8)
    offset = struct.unpack_from("<I", header, 4)[0]
    tail = read(offset, SIZE)
    tags = {}
    for i in range(struct.unpack_from("<H", tail, 0)[0]):
        tag, fmt, count, value = struct.unpack_from("<HHII", tail, 2+12*i)
        tags[tag] = value
    if [tags[k] for k in (256, 257, 322, 323)] != [43200, 25200, 256, 256]:
        raise ValueError("CRM grid changed")
    positions = struct.unpack_from("<16731I", tail, tags[324]-offset)
    lengths = struct.unpack_from("<16731I", tail, tags[325]-offset)
    blocks = set()
    for spot in load_spots():
        x, y, w, h = coastal_window(spot)
        blocks.update(i + j*169 for j in range(y//256, math.ceil((y+h)/256))
                      for i in range(x//256, math.ceil((x+w)/256)))
    spans = []
    for a, b in sorted((positions[i], positions[i]+lengths[i]) for i in blocks):
        if spans and a - spans[-1][1] < 32768:
            spans[-1] = (spans[-1][0], b)
        else:
            spans.append((a, b))
    print(len(spans), "ranges", sum(b-a for a,b in spans), "bytes")
    tmp = path.with_suffix(".part")
    with tmp.open("wb") as f:
        f.write(header)
        f.seek(offset)
        f.write(tail)
        for a,b in spans:
            f.seek(a)
            f.write(read(a,b))
    tmp.replace(path)
    print("NOAA blocks complete")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--cache", type=Path, required=True)
    folder = parser.parse_args().cache
    folder.mkdir(parents=True, exist_ok=True)
    fetch(folder / "crm_2023.tif")
