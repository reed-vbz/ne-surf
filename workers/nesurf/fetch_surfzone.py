"""
NWS surf-zone forecasts (SRF products) for every coastal zone we have a spot in: the free, daily, professionally made
reference the face calibration is fitted against (nesurf.calibrate is the buoy side; this is the breaking-wave side).

    python -m nesurf.fetch_surfzone [cache_dir] [--file OFFICE=PATH ...]

Reads  https://tgftp.nws.noaa.gov/data/raw/fz/fzus51.k<office>.srf.<office>.txt for GYX (Gray ME: NH + ME zones) and
       BOX (Boston/Norton: MA + RI zones). --file substitutes a saved product (tests, offline).
Writes <cache_dir>/reference/surfzone.json        {generated_at, products: {gyx: {...}, box: {...}}}
       <ARCHIVE_DIR>/surfzone/<office>-YYYY-MM.jsonl   append-only, one line per (office, issued) never seen before

Each product: {office, issued (ISO, zone-local offset), zones: [{ugc, name, periods: [{label, date (YYYY-MM-DD, local),
night, surf: [{coast: null | "East Coast", lo, hi, raw}]}]}]}. Both offices write "Surf Height....Around 2 feet." or
"4 to 8 feet"; Boston also splits a zone by coast ("East Coast..." / "South Coast...") and the extended days read
".WEDNESDAY...Surf height around 4 feet. ...". Period dates: TODAY-type labels are the issue date, weekday labels the
next such weekday, anything else (COLUMBUS DAY, THANKSGIVING DAY) the day after the previous period. Night periods are
kept but flagged; they carry no surf line in practice.
"""
from __future__ import annotations

import argparse
import json
import logging
import re
import sys
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

from .common import ARCHIVE_DIR, CACHE_DIR, make_session

log = logging.getLogger("nesurf.surfzone")

OFFICES = {"gyx": "https://tgftp.nws.noaa.gov/data/raw/fz/fzus51.kgyx.srf.gyx.txt",
           "box": "https://tgftp.nws.noaa.gov/data/raw/fz/fzus51.kbox.srf.box.txt"}
WEEKDAYS = ["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY", "SUNDAY"]
TODAY_LABELS = {"TODAY", "REST OF TODAY", "THIS AFTERNOON", "THIS MORNING", "TONIGHT", "REST OF TONIGHT", "OVERNIGHT", "THIS EVENING"}
TZ = {"EDT": -4, "EST": -5}
UGC = re.compile(r"^[A-Z]{3}\d{3}(?:-\d{3})*-\d{6}-$")
STAMP = re.compile(r"^(\d{3,4}) (AM|PM) ([A-Z]{3}) [A-Za-z]{3} ([A-Za-z]{3}) (\d{1,2}) (\d{4})$")
PERIOD = re.compile(r"^\.([A-Z][A-Z '\-]*?)\.\.\.(.*)$")
SURF_INLINE = re.compile(r"^Surf Height\.{3,}\s*(.+?)\s*$", re.I)
SURF_HEAD = re.compile(r"^Surf Height\.{3}\s*$", re.I)
SURF_SUB = re.compile(r"^\s+([A-Za-z][A-Za-z /]*?)\.{3,}\s*(.+?)\s*$")
SURF_EXT = re.compile(r"surf height\s+([^.]+?)\.", re.I)
MONTHS = {m: i for i, m in enumerate(["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"], 1)}


def parse_stamp(line: str) -> datetime | None:
    m = STAMP.match(line.strip())
    if not m:
        return None
    hhmm, ampm, tz, mon, day, year = m.groups()
    h, mi = divmod(int(hhmm), 100)
    if ampm == "PM" and h != 12:
        h += 12
    if ampm == "AM" and h == 12:
        h = 0
    off = TZ.get(tz)
    if off is None or mon not in MONTHS:
        return None
    return datetime(int(year), MONTHS[mon], int(day), h, mi, tzinfo=timezone(timedelta(hours=off)))


def parse_height(s: str) -> tuple[float, float] | None:
    """'Around 2 feet.' -> (2, 2); '4 to 8 feet.' -> (4, 8); '2 feet or less' -> (0, 2); 'Around 1 foot' -> (1, 1)."""
    t = s.lower()
    nums = [float(x) for x in re.findall(r"\d+(?:\.\d+)?", t)]
    if not nums:
        return None
    if " to " in t and len(nums) >= 2:
        return (nums[0], nums[1])
    if "or less" in t:
        return (0.0, nums[0])
    return (nums[0], nums[0])


def period_date(label: str, cursor: date, issue: date, last: date | None) -> tuple[date, bool]:
    up = label.upper().strip()
    night = "NIGHT" in up or up in {"TONIGHT", "REST OF TONIGHT", "OVERNIGHT", "THIS EVENING"}
    if up in TODAY_LABELS:
        return issue, night
    for i, wd in enumerate(WEEKDAYS):
        if up.startswith(wd):
            d = cursor
            while d.weekday() != i:
                d += timedelta(days=1)
            return d, night
    return (last + timedelta(days=1)) if last else issue, night   # a holiday name: the day after the previous period


def parse_zone(lines: list[str], issue: datetime) -> dict:
    name_lines, i = [], 0
    while i < len(lines) and parse_stamp(lines[i]) is None and not lines[i].startswith("."):
        if lines[i].endswith("-") and not lines[i].lower().startswith("including"):
            name_lines.extend(n.strip() for n in lines[i][:-1].split("-") if n.strip())   # "Suffolk MA-Eastern Norfolk MA-" lists two zones
        i += 1
    periods: list[dict] = []
    cur: dict | None = None
    body: list[str] = []
    cursor, last = issue.date(), None

    def close():
        nonlocal cur, body
        if cur is None:
            return
        surf: list[dict] = []
        j = 0
        while j < len(body):
            ln = body[j]
            m = SURF_INLINE.match(ln)
            if m and not SURF_HEAD.match(ln):
                h = parse_height(m.group(1))
                if h:
                    surf.append({"coast": None, "lo": h[0], "hi": h[1], "raw": m.group(1)})
            elif SURF_HEAD.match(ln):
                j += 1
                while j < len(body) and (sm := SURF_SUB.match(body[j])):
                    h = parse_height(sm.group(2))
                    if h:
                        surf.append({"coast": sm.group(1).strip(), "lo": h[0], "hi": h[1], "raw": sm.group(2)})
                    j += 1
                continue
            j += 1
        if not surf:
            em = SURF_EXT.search(cur["_lead"])
            if em:
                h = parse_height(em.group(1))
                if h:
                    surf.append({"coast": None, "lo": h[0], "hi": h[1], "raw": em.group(1)})
        cur["surf"] = surf
        del cur["_lead"]
        periods.append(cur)
        cur, body = None, []

    for ln in lines[i:]:
        if ln.strip() in ("&&", "$$"):
            break
        pm = PERIOD.match(ln)
        if pm:
            close()
            d, night = period_date(pm.group(1), cursor, issue.date(), last)
            cursor = d if not night else d
            last = d
            cur = {"label": pm.group(1).strip(), "date": d.isoformat(), "night": night, "_lead": pm.group(2)}
            body = [pm.group(2)]
            continue
        if cur is not None:
            body.append(ln)
    close()
    return {"name": " / ".join(name_lines), "periods": periods}


def parse_product(text: str, office: str) -> dict:
    lines = text.splitlines()
    issued = next((d for ln in lines[:12] if (d := parse_stamp(ln))), None)
    if issued is None:
        raise ValueError(f"{office}: no issue time in the first lines")
    zones = []
    k = 0
    while k < len(lines):
        if UGC.match(lines[k].strip()):
            ugc = lines[k].strip()
            end = k + 1
            while end < len(lines) and lines[end].strip() != "$$":
                end += 1
            z = parse_zone(lines[k + 1:end], issued)
            z = {"ugc": ugc, **z}
            zones.append(z)
            k = end
        k += 1
    return {"office": office, "issued": issued.isoformat(), "zones": zones}


def fetch(office: str, timeout: int = 30) -> str:
    # the shared requests session (certifi CA bundle: the python.org interpreter's urllib has none and fails TLS on NOAA)
    r = make_session().get(OFFICES[office], timeout=timeout, headers={"User-Agent": "ne-surf (surf-zone reference; github.com/reed-vbz/ne-surf)"})
    r.raise_for_status()
    return r.content.decode("utf-8", "replace")


def archive(product: dict, archive_dir: Path) -> bool:
    """Append the product to the month file unless this (office, issued) is already there. Returns True when appended."""
    d = archive_dir / "surfzone"
    d.mkdir(parents=True, exist_ok=True)
    month = product["issued"][:7]
    path = d / f"{product['office']}-{month}.jsonl"
    if path.exists():
        for ln in path.read_text().splitlines():
            try:
                if json.loads(ln).get("issued") == product["issued"]:
                    return False
            except ValueError:
                continue
    with path.open("a") as fh:
        fh.write(json.dumps(product, separators=(",", ":")) + "\n")
    return True


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("cache_dir", nargs="?", default=str(CACHE_DIR))
    ap.add_argument("--file", action="append", default=[], help="OFFICE=PATH: parse a saved product instead of fetching")
    ap.add_argument("--archive-dir", default=str(ARCHIVE_DIR))
    ap.add_argument("-v", "--verbose", action="store_true")
    a = ap.parse_args(argv)
    logging.basicConfig(level=logging.DEBUG if a.verbose else logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    saved = dict(x.split("=", 1) for x in a.file)
    products = {}
    for office in OFFICES:
        try:
            text = Path(saved[office]).read_text() if office in saved else fetch(office)
            products[office] = parse_product(text, office)
            new = archive(products[office], Path(a.archive_dir))
            n = sum(len(z["periods"]) for z in products[office]["zones"])
            log.info("%s issued %s: %d zones, %d periods%s", office.upper(), products[office]["issued"], len(products[office]["zones"]), n, "" if new else " (already archived)")
        except Exception:
            log.exception("%s surf-zone product unavailable", office.upper())
    if not products:
        return 1
    out = Path(a.cache_dir) / "reference"
    out.mkdir(parents=True, exist_ok=True)
    doc = {"generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"), "source": OFFICES, "products": products}
    tmp = out / "surfzone.json.tmp"
    tmp.write_text(json.dumps(doc, separators=(",", ":")))
    tmp.replace(out / "surfzone.json")
    log.info("wrote %s", out / "surfzone.json")
    return 0


if __name__ == "__main__":
    sys.exit(main())
