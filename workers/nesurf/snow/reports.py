"""Resort snow reports: the resort's own posted numbers, read hourly from the feeds the 2026-10-13 census found clean.

    python -m nesurf.snow.reports            one pass: fetch every adapter in data/resort-reports.json, publish reports.json
    python -m nesurf.snow.reports --watch    every hour (the launchd agent com.nesurf.claude.reports runs this)

Registry: `data/resort-reports.json` (the resort's report page for all 61 census ski areas; an `adapter` only where the
report is machine-readable AND the site's terms allow automated reads - resorts whose terms forbid it get the link only).
Output: `public/cache/snow/reports.json` = {version, generated_at, reports: {id: Record}} written atomically; a resort whose
fetch fails keeps its last record with `stale: true` and the error, so one bad hour never blanks the panel.

Record (inches, null = the resort did not report it):
    id, fetched, ok, error, updated (ISO, the resort's own stamp), status (open|closed|unknown), new24, new48, new72, new7d,
    season, baseMin, baseMax, surface, trailsOpen, trailsTotal, liftsOpen, liftsTotal, page, kind (adapter)

Adapters (one per platform, nothing guessed - every URL was fetched 200 in the census):
    boyne       Boyne Resorts' /api/reportpal JSON (Loon, Sugarloaf, Sunday River, Pleasant Mountain)
    cannon      cannonmt.com __NEXT_DATA__ mountainReportEntries[0]
    wachusett   wp-api.wachusett.com/api/SnowReport/Status JSON
    bromley     bromley.com __NEXT_DATA__ pageProps.report
    snowreport  the white-label conditions pages (dl/dt/dd pairs + an "Updated:" stamp): King Pine, Gunstock, Waterville,
                Jay Peak (printable), Bolton Valley, Camelback, Ski Wentworth (cm)
Politeness: one request per resort per hour, our own User-Agent, 1 s between requests, 30 s timeout (Waterville asks
Crawl-delay: 10; Boyne's terms only forbid AI-development use - this is display).
"""
from __future__ import annotations

import argparse
import html as htmlmod
import json
import os
import re
import ssl
import subprocess
import sys
import time
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[3]           # the project (workers/nesurf/snow/reports.py -> ne-surf-claude)
REGISTRY = ROOT / "data" / "resort-reports.json"
OUT = Path(os.environ.get("NESURF_CACHE_DIR") or ROOT / "public" / "cache") / "snow" / "reports.json"   # beside the snow runs
UA = "ne-surf/1.0 (+https://github.com/ne-surf; resort snow reports, hourly)"
EAST = ZoneInfo("America/New_York")


def log(msg: str) -> None:
    print(f"{datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')} {msg}", flush=True)


_SSL: ssl.SSLContext | None = None


def ssl_context() -> ssl.SSLContext:
    """The python.org framework build trusts no roots of its own (CERTIFICATE_VERIFY_FAILED on every site): certifi's bundle
    plus the Mac's own system roots (one resort's chain carries a root certifi lacks; curl, on the keychain, accepts it)."""
    global _SSL
    if _SSL is not None:
        return _SSL
    ctx = ssl.create_default_context()
    try:
        import certifi  # noqa: PLC0415 - optional
        ctx.load_verify_locations(certifi.where())
    except Exception:  # noqa: BLE001
        pass
    try:
        pem = subprocess.run(["/usr/bin/security", "find-certificate", "-a", "-p", "/System/Library/Keychains/SystemRootCertificates.keychain"],
                             capture_output=True, text=True, timeout=30).stdout
        if pem.strip():
            ctx.load_verify_locations(cadata=pem)
    except Exception:  # noqa: BLE001
        pass
    _SSL = ctx
    return ctx


def fetch(url: str, timeout: int = 30) -> str:
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json, text/html;q=0.9, */*;q=0.5"})
    with urllib.request.urlopen(req, timeout=timeout, context=ssl_context()) as r:
        if r.status != 200:
            raise RuntimeError(f"HTTP {r.status}")
        return r.read().decode("utf-8", "replace")


# ------------------------------------------------------------------------------------------------------------ value parsing

def strip_tags(s: str) -> str:
    return re.sub(r"\s+", " ", htmlmod.unescape(re.sub(r"<[^>]+>", " ", s))).strip()


def num(v) -> float | None:
    """'81.5 ”' -> 81.5; '0 cm' -> 0; '- in.' / '”' / '' / None -> None; 12 -> 12.0"""
    if v is None:
        return None
    if isinstance(v, (int, float)):
        return float(v)
    m = re.search(r"-?\d+(?:\.\d+)?", str(v))
    return float(m.group(0)) if m else None


def rng(v) -> tuple[float | None, float | None]:
    """'12 - 36 "' -> (12, 36); '10' -> (10, 10); '' -> (None, None)"""
    if v is None:
        return (None, None)
    ns = re.findall(r"-?\d+(?:\.\d+)?", str(v))
    if not ns:
        return (None, None)
    if len(ns) == 1:
        return (float(ns[0]), float(ns[0]))
    return (float(ns[0]), float(ns[1]))


def count_pair(v) -> tuple[int | None, int | None]:
    """'0 of 17' / '0 / 83' -> (0, 17); '5 Trails' -> (5, None)"""
    if v is None:
        return (None, None)
    ns = re.findall(r"\d+", str(v))
    if not ns:
        return (None, None)
    return (int(ns[0]), int(ns[1]) if len(ns) > 1 else None)


def to_in(x: float | None, units: str) -> float | None:
    if x is None:
        return None
    return round(x / 2.54, 1) if units == "cm" else x


def iso(dt: datetime | None) -> str | None:
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ") if dt else None


def parse_stamp(text: str | None) -> datetime | None:
    """The platforms' own stamps: '08:15am, April 22, 2026' · '10:59 AM, October 4, 2026' · '04/23/2026 11:38am' ·
    'Thursday May 14 at 1:16 PM' (no year: this year unless that is in the future). Eastern time."""
    if not text:
        return None
    t = re.sub(r"^\s*updated:?\s*", "", text.strip(), flags=re.I).strip()
    fmts = ["%I:%M%p, %B %d, %Y", "%I:%M %p, %B %d, %Y", "%m/%d/%Y %I:%M%p", "%m/%d/%Y %I:%M %p", "%B %d, %Y %I:%M%p", "%B %d, %Y %I:%M %p"]
    for f in fmts:
        try:
            return datetime.strptime(t, f).replace(tzinfo=EAST)
        except ValueError:
            pass
    m = re.match(r"(?:[A-Za-z]+\s+)?([A-Za-z]+)\s+(\d{1,2})\s+at\s+(\d{1,2}:\d{2}\s*[AP]M)", t, re.I)
    if m:
        now = datetime.now(EAST)
        for year in (now.year, now.year - 1):
            try:
                d = datetime.strptime(f"{m.group(1)} {m.group(2)} {year} {m.group(3).upper().replace(' ', '')}", "%B %d %Y %I:%M%p").replace(tzinfo=EAST)
            except ValueError:
                continue
            if d <= now + timedelta(days=1):
                return d
    return None


def parse_iso(s) -> datetime | None:
    if not s or not isinstance(s, str):
        return None
    t = s.strip()
    if t.endswith("Z"):
        t = t[:-1] + "+00:00"
    t = re.sub(r"(\.\d{6})\d+", r"\1", t)                    # Wachusett's 7-digit fraction
    try:
        d = datetime.fromisoformat(t)
    except ValueError:
        return None
    return d if d.tzinfo else d.replace(tzinfo=EAST)


def blank() -> dict:
    return {"updated": None, "status": "unknown", "new24": None, "new48": None, "new72": None, "new7d": None, "season": None,
            "baseMin": None, "baseMax": None, "surface": None, "trailsOpen": None, "trailsTotal": None, "liftsOpen": None, "liftsTotal": None}


def status_word(s) -> str:
    w = str(s or "").strip().lower()
    if not w:
        return "unknown"
    if "closed" in w or w in ("0", "false"):
        return "closed"
    if "open" in w or w in ("1", "true"):
        return "open"
    return "unknown"


# ---------------------------------------------------------------------------------------------------------------- adapters

def boyne(text: str, cfg: dict) -> dict:
    d = json.loads(text)
    r = blank()
    r["updated"] = iso(parse_iso(d.get("updated")))
    r["status"] = status_word((d.get("operations") or {}).get("resortStatus"))
    cc = d.get("currentConditions") or {}
    rw = cc.get("resortwide") or {}
    r["trailsOpen"], r["trailsTotal"] = rw.get("numTrailsOpen"), rw.get("numTrailsTotal")
    r["liftsOpen"], r["liftsTotal"] = rw.get("numLiftsOpen"), rw.get("numLiftsTotal")
    locs = (cc.get("resortLocations") or {}).get("location") or []
    if locs:
        loc = locs[0]
        inches = lambda k: num((loc.get(k) or {}).get("inches") if isinstance(loc.get(k), dict) else loc.get(k))  # noqa: E731
        r["new24"], r["new48"], r["new72"], r["new7d"] = inches("snow24Hours"), inches("snow48Hours"), inches("snow72Hours"), inches("snow7Days")
        r["season"] = inches("snowSeasonTotal") if loc.get("snowSeasonTotal") is not None else inches("seasonTotal")
        for k in ("baseDepth", "base", "baseArea", "baseMin"):
            if loc.get(k) is not None:
                v = loc.get(k)
                r["baseMin"], r["baseMax"] = rng(v.get("inches") if isinstance(v, dict) else v)
                break
        r["surface"] = (loc.get("primarySurface") or "").strip() or None
    return r


def next_data(text: str) -> dict:
    m = re.search(r'<script id="__NEXT_DATA__"[^>]*>(.*?)</script>', text, re.S)
    if not m:
        raise RuntimeError("no __NEXT_DATA__")
    return json.loads(m.group(1))


def cannon(text: str, cfg: dict) -> dict:
    e = next_data(text)["props"]["pageProps"]["data"]["mountainReportEntries"][0]
    r = blank()
    r["updated"] = iso(parse_iso(e.get("dateUpdated")))
    r["status"] = status_word(e.get("operatingStatus"))
    r["season"] = num(e.get("seasonTotal"))
    r["new48"] = num(e.get("snowLast48Hours"))
    ns = (e.get("newSnow") or [{}])[0]
    r["new24"] = num(ns.get("max")) if ns.get("max") is not None else num(ns.get("min"))
    bd = (e.get("baseDepth") or [{}])[0]
    r["baseMin"], r["baseMax"] = num(bd.get("min")), num(bd.get("max"))
    sc = (e.get("snowConditions") or [{}])[0]
    r["surface"] = (sc.get("primary") or "").strip() or None
    lifts = e.get("lifts") or []
    if isinstance(lifts, list) and lifts:
        r["liftsTotal"] = len(lifts)
        r["liftsOpen"] = sum(1 for lift in lifts if status_word(lift.get("liftStatus") or lift.get("status")) == "open")
    return r


def wachusett(text: str, cfg: dict) -> dict:
    d = json.loads(text)
    rep = d.get("Report") or d
    r = blank()
    r["updated"] = iso(parse_iso(rep.get("UpdatedOn")))
    r["status"] = status_word(rep.get("Status"))
    r["new24"] = num(rep.get("NewSnow")) if str(rep.get("NewSnowTimeFrame") or "24") == "24" else None
    r["new48"] = num(rep.get("SnowLast48Hours"))
    r["baseMin"], r["baseMax"] = num(rep.get("DepthMin")), num(rep.get("DepthMax"))
    r["surface"] = (rep.get("SurfaceType") or "").replace("_", " ").strip() or None
    lifts, trails = d.get("Lifts") or [], d.get("Trails") or []
    if lifts:
        r["liftsTotal"] = len(lifts)
        r["liftsOpen"] = sum(1 for x in lifts if (x.get("Status") or {}).get("Open"))
    if trails:
        r["trailsTotal"] = len(trails)
        r["trailsOpen"] = sum(1 for x in trails if (x.get("Status") or {}).get("Open"))
    return r


def bromley(text: str, cfg: dict) -> dict:
    e = next_data(text)["props"]["pageProps"]["report"]
    r = blank()
    r["updated"] = iso(parse_iso(e.get("dateUpdated")))
    r["season"] = num(e.get("seasonSnowfallTotal"))
    bd = (e.get("baseDepth") or [{}])[0]
    r["baseMin"], r["baseMax"] = num(bd.get("min")), num(bd.get("max"))
    rs = (e.get("recentSnowfall") or [{}])[0]
    recent = num(rs.get("max")) if rs.get("max") is not None else num(rs.get("min"))
    dur = str(rs.get("duration") or "").lower()
    if recent is not None:
        if "48" in dur:
            r["new48"] = recent
        elif "72" in dur:
            r["new72"] = recent
        else:
            r["new24"] = recent
    ss = (e.get("snowSurface") or [{}])[0]
    r["surface"] = (ss.get("primary") or "").strip() or None
    for key, o, t in (("lifts", "liftsOpen", "liftsTotal"), ("trails", "trailsOpen", "trailsTotal")):
        items = e.get(key) or []
        if items:
            r[t] = len(items)
            r[o] = sum(1 for x in items if status_word(x.get("status")) == "open")
    r["status"] = "open" if (r["liftsOpen"] or 0) > 0 else ("closed" if r["liftsTotal"] else "unknown")
    return r


LABELS = {   # white-label pages: label (lower, punctuation-free) -> field
    "overnight": "overnight", "past 24 hours": "new24", "last 24 hours": "new24", "24 hours": "new24",
    "past 48 hours": "new48", "last 48 hours": "new48", "48 hours": "new48",
    "past 72 hours": "new72", "last 72 hours": "new72",
    "past 7 days": "new7d", "last 7 days": "new7d",
    "season total": "season", "base depth": "base",
    "trails open": "trails", "open trails": "trails", "lifts open": "lifts", "open lifts": "lifts",
    "primary": "surface", "primary surface": "surface",
}


def snowreport(text: str, cfg: dict) -> dict:
    units = cfg.get("units", "in")
    pairs = re.findall(r"(?is)<dt[^>]*>(.*?)</dt>\s*<dd[^>]*>(.*?)</dd>", text)
    if len(pairs) < 3:   # Bolton Valley: the value precedes its label
        pairs = [(b, a) for a, b in re.findall(r"(?is)<dd[^>]*>(.*?)</dd>\s*<dt[^>]*>(.*?)</dt>", text)]
    got: dict[str, str] = {}
    for a, b in pairs:
        label = re.sub(r"[^a-z0-9 ]", "", strip_tags(a).lower()).strip()
        value = strip_tags(b)
        if len(value) > 28 and LABELS.get(label) != "surface":
            continue   # a header block paired with the wrong label (Bolton's value-first layout pairs the stamp with "Last 24 Hours")
        if label in LABELS and LABELS[label] not in got:
            got[LABELS[label]] = value
    r = blank()
    for k in ("new24", "new48", "new72", "new7d", "season"):
        r[k] = to_in(num(got.get(k)), units)
    lo, hi = rng(got.get("base"))
    r["baseMin"], r["baseMax"] = to_in(lo, units), to_in(hi, units)
    r["trailsOpen"], r["trailsTotal"] = count_pair(got.get("trails"))
    r["liftsOpen"], r["liftsTotal"] = count_pair(got.get("lifts"))
    r["surface"] = (got.get("surface") or "").strip() or None
    m = re.search(r'(?is)class="[^"]*date-info[^"]*"[^>]*>(.*?)</(?:dl|div|p|span|h\d)>', text)
    stamp = strip_tags(m.group(1)) if m else None
    if not stamp:
        m = re.search(r"(?i)updated:?\s*([^<]{6,60})", text)
        stamp = strip_tags(m.group(1)) if m else None
    r["updated"] = iso(parse_stamp(stamp))
    r["status"] = "open" if (r["liftsOpen"] or 0) > 0 else ("closed" if r["liftsOpen"] == 0 else "unknown")
    return r


ADAPTERS = {"boyne": boyne, "cannon": cannon, "wachusett": wachusett, "bromley": bromley, "snowreport": snowreport}


# --------------------------------------------------------------------------------------------------------------------- run

def run_once() -> dict:
    reg = json.loads(REGISTRY.read_text())
    prev = {}
    if OUT.exists():
        try:
            prev = (json.loads(OUT.read_text()).get("reports") or {})
        except (OSError, ValueError):
            prev = {}
    reports: dict[str, dict] = {}
    ok = bad = 0
    for e in reg["resorts"]:
        ad = e.get("adapter")
        if not ad:
            continue
        rid, kind = e["id"], ad["kind"]
        fetched = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        try:
            text = fetch(ad["url"])
            rec = ADAPTERS[kind](text, ad)
            rec.update({"id": rid, "fetched": fetched, "ok": True, "error": None, "stale": False, "page": e["page"], "kind": kind})
            reports[rid] = rec
            ok += 1
            log(f"{rid}: {rec['status']} · updated {rec['updated']} · new24 {rec['new24']} base {rec['baseMin']}-{rec['baseMax']} · trails {rec['trailsOpen']}/{rec['trailsTotal']} lifts {rec['liftsOpen']}/{rec['liftsTotal']}")
        except Exception as ex:   # noqa: BLE001 - one resort's failure must not stop the pass
            bad += 1
            old = prev.get(rid)
            if old:
                old = dict(old, stale=True, ok=False, error=str(ex)[:200])
                reports[rid] = old
            log(f"{rid}: FAILED {type(ex).__name__}: {str(ex)[:160]}{' (kept last)' if old else ''}")
        time.sleep(1.0)
    doc = {"version": 1, "generated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), "ok": ok, "failed": bad, "reports": reports}
    OUT.parent.mkdir(parents=True, exist_ok=True)
    tmp = OUT.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(doc, ensure_ascii=False, separators=(",", ":")))
    os.replace(tmp, OUT)
    log(f"published {OUT.name}: {ok} ok, {bad} failed, {len(reports)} records")
    return doc


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="ne-surf resort snow reports")
    ap.add_argument("--watch", action="store_true", help="loop hourly")
    ap.add_argument("--every", type=int, default=3600, help="seconds between passes with --watch")
    a = ap.parse_args(argv)
    while True:
        try:
            run_once()
        except Exception as ex:   # noqa: BLE001
            log(f"pass FAILED {type(ex).__name__}: {ex}")
            if not a.watch:
                return 1
        if not a.watch:
            return 0
        time.sleep(a.every)


if __name__ == "__main__":
    sys.exit(main())
