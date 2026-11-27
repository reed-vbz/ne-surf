"""
Lay the served cache out as a static site that Vercel serves straight from a git branch: the free data path, with no
bucket, no server and no keys.

    python -m nesurf.publish_site --out ../site            # ../site may already hold the branch's previous contents
    python -m nesurf.publish_site --out ../site --keep 2

The scheduled GitHub build (.github/workflows/ingest.yml) checks out the previous `forecast-data` branch into --out, runs
this, and force-pushes the folder back as one fresh commit. Vercel's GitHub integration deploys every branch, and the
vercel.json written here tells it this one is plain files (no framework, no install, no build), so the branch's stable
address (https://<project>-git-forecast-data-<team>.vercel.app) is what NEXT_PUBLIC_CACHE_BASE points at.

- Same file set as the bucket publisher (publish_bucket.SERVE): nothing the browser does not read.
- A runner starts with an empty disk, so the previous contents are carried forward and only overlaid: a viewer still
  holding the last manifest (cached 30 s) keeps finding its run, and files this job never builds (the seafloor tiles,
  uploaded once) stay. Forecast runs beyond the newest `--keep` are dropped, never the one the new manifest serves.
- Data first, manifest last, as in the bucket publisher, though here it only matters if the copy is interrupted: the
  branch is replaced in one commit.
"""
from __future__ import annotations

import argparse
import json
import shutil
import sys
from pathlib import Path

from .prune_bucket import runs_to_delete
from .publish_bucket import LONG, SHORT, is_ordered, walk

DATA = "public"     # Vercel serves this folder of the branch
VERCEL = {
    "$schema": "https://openapi.vercel.sh/vercel.json",
    "framework": None,
    "installCommand": "",
    "buildCommand": "",
    "outputDirectory": DATA,
    "headers": [
        # any page may read the data (the app is on another address); 30 s unless a later rule says the name never changes
        {"source": "/(.*)", "headers": [{"key": "Access-Control-Allow-Origin", "value": "*"}, {"key": "Cache-Control", "value": SHORT}]},
        {"source": "/runs/:run/(ww3|wavefield|swell-chart|wide-wavefield|nearshore)/(.*)", "headers": [{"key": "Cache-Control", "value": LONG}]},
        {"source": "/tiles/(.*)", "headers": [{"key": "Cache-Control", "value": "public, max-age=86400"}]},
        {"source": "/(.*)/(index|manifest)\\.json", "headers": [{"key": "Cache-Control", "value": SHORT}]},
    ],
}


def build(out: Path, keep: int = 2) -> dict:
    """Overlay the served cache onto out/public, drop superseded runs, write vercel.json. Returns what it did."""
    files = walk()
    if "manifest.json" not in files:
        raise SystemExit("no manifest.json in the cache: nothing was built, so the branch is left alone")
    active = json.loads(files["manifest.json"].path.read_text()).get("revision")
    if not active or not any(k.startswith(f"runs/{active}/") for k in files):
        raise SystemExit(f"the manifest serves run {active!r} but the cache does not hold it; the branch is left alone")
    data = out / DATA
    data.mkdir(parents=True, exist_ok=True)
    copied = 0
    for key in sorted(files, key=lambda k: (is_ordered(k), -k.count("/"), k)):     # data, then indexes deepest first
        dst = data / key
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(files[key].path, dst)
        copied += 1
    runs_dir = data / "runs"
    dropped = runs_to_delete([p.name for p in runs_dir.iterdir() if p.is_dir()], active, keep)
    for name in dropped:
        shutil.rmtree(runs_dir / name)
    (out / "vercel.json").write_text(json.dumps(VERCEL, indent=2) + "\n")
    (out / "README.md").write_text(
        "Forecast data for the app, rebuilt by the forecast-refresh workflow and served by Vercel as plain files.\n"
        "One commit, replaced on every run. Do not edit or merge this branch.\n")
    kept = sorted(p.name for p in runs_dir.iterdir() if p.is_dir())
    size = sum(p.stat().st_size for p in data.rglob("*") if p.is_file())
    return {"active": active, "copied": copied, "runs": kept, "dropped": dropped, "bytes": size}


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--keep", type=int, default=2)
    a = ap.parse_args(argv)
    r = build(a.out, a.keep)
    print(f"site: serving {r['active']}, {r['copied']} files copied, runs kept {r['runs']}, dropped {r['dropped']}, {r['bytes'] / 1e6:.0f} MB")
    return 0


if __name__ == "__main__":
    sys.exit(main())
