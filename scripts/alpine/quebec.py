"""Québec MRNF open Ecoforest inventory aerial photographs, RGB orthomosaics."""

from sources import *
from functools import cache
import xml.etree.ElementTree as ET

URL = (
    "https://servicesmatriciels.mern.gouv.qc.ca/erdas-iws/ogc/wms/Imagerie_Aeroportee_Forestiere_Historique?"
)


@cache
def layers():
    file = CACHE / "qc.xml"
    if not file.exists():
        subprocess.run(
            ["curl", "-fsSL", URL + "SERVICE=WMS&REQUEST=GetCapabilities&VERSION=1.3.0", "-o", str(file)],
            check=True,
        )
    return ET.parse(file).findall(".//{*}Layer")


def group(key):
    p = places[key]
    choices = []
    for layer in layers():
        name = layer.findtext("{*}Name", "")
        if "Inv_Ecofor" not in name or not name.endswith("_RVB"):
            continue
        b = layer.find("{*}EX_GeographicBoundingBox")
        if b is None:
            continue
        lon = p["lon"]
        lat = p["lat"]
        v = [
            float(b.findtext("{*}" + d + "Bound" + a))
            for d, a in [
                ("west", "Longitude"),
                ("east", "Longitude"),
                ("south", "Latitude"),
                ("north", "Latitude"),
            ]
        ]
        if v[0] - 0.14 < lon < v[1] + 0.14 and v[2] - 0.14 < lat < v[3] + 0.14:
            choices.append(name)
    return sorted(choices)[-14:]


def photo(key):
    names = group(key)
    if not names:
        return False
    n = 1600 if places[key]["curated"] else 1200 if places[key]["page"] else 650
    params = dict(
        SERVICE="WMS",
        VERSION="1.3.0",
        REQUEST="GetMap",
        CRS="EPSG:3857",
        LAYERS=",".join(names),
        STYLES="",
        BBOX=",".join("%.4f" % n for n in bounds(key)),
        WIDTH=n,
        HEIGHT=n,
        FORMAT="image/png",
        TRANSPARENT="TRUE",
    )
    target = CACHE / (key + "-qc.png")
    url = URL + urlencode(params)
    ok = download(target, url, (b"\x89PNG",), 256, 2)
    print(key, len(names), ok, target.stat().st_size if ok else 0, flush=True)
    return ok


if __name__ == "__main__":
    peaks = sys.argv[1:] == ["peaks"]
    keys = [] if peaks else sys.argv[1:]
    batch(
        photo,
        keys or [k for k, p in places.items() if p["province"] == "qc" and p["page"] != peaks],
        1 if peaks else 2,
    )
