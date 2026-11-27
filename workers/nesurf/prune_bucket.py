"""
Remove superseded forecast runs from the bucket, for a publisher that starts from an empty disk every time.

    python -m nesurf.prune_bucket               # keep the newest 3 runs and the one manifest.json serves
    python -m nesurf.prune_bucket --dry-run

The data host's publisher (publish_bucket --watch) deletes what leaves its local tree. The scheduled GitHub build has no
tree to compare with: each runner holds only the run it just built, and publishes with --no-delete so it can never remove
what another publisher uploaded (radar, snow, the seafloor tiles). Its runs/ folders would then pile up at about 60 MB
each, four a day. This deletes only keys under runs/<cycle>-<hash>/, never the run the bucket's manifest points at, and
only runs older than the newest `--keep`. Same environment as publish_bucket.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys

RUN = re.compile(r"\d{10}-[0-9a-f]{8}")


def runs_to_delete(names: list[str], active: str | None, keep: int) -> list[str]:
    """Run folders to remove: everything that looks like a run except the newest `keep` (by cycle, then name) and `active`."""
    runs = sorted((n for n in set(names) if RUN.fullmatch(n)), reverse=True)
    return sorted(n for n in runs[max(keep, 0):] if n != active)


def main(argv=None) -> int:
    from .publish_bucket import make_client

    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--keep", type=int, default=3)
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args(argv)
    bucket = os.environ.get("NESURF_BUCKET")
    if not bucket:
        print("NESURF_BUCKET is not set", file=sys.stderr)
        return 2
    prefix = (os.environ.get("NESURF_BUCKET_PREFIX") or "").strip("/")
    prefix = prefix + "/" if prefix else ""
    client = make_client()

    try:
        manifest = json.loads(client.get_object(Bucket=bucket, Key=prefix + "manifest.json")["Body"].read())
        active = str(manifest.get("revision") or "") or None
    except Exception as e:  # noqa: BLE001 — without a readable manifest nothing is safe to delete
        print(f"no readable manifest.json in the bucket ({e}); nothing pruned", file=sys.stderr)
        return 0

    names: list[str] = []
    pager = client.get_paginator("list_objects_v2")
    for page in pager.paginate(Bucket=bucket, Prefix=prefix + "runs/", Delimiter="/"):
        names += [p["Prefix"][len(prefix) + len("runs/"):].strip("/") for p in page.get("CommonPrefixes", []) or []]
    doomed = runs_to_delete(names, active, a.keep)
    print(f"{len(names)} runs in the bucket, serving {active}; removing {len(doomed)}: {', '.join(doomed) or '-'}")
    for run in doomed:
        keys = [o["Key"] for page in pager.paginate(Bucket=bucket, Prefix=f"{prefix}runs/{run}/") for o in page.get("Contents", []) or []]
        if a.dry_run:
            continue
        for i in range(0, len(keys), 1000):
            client.delete_objects(Bucket=bucket, Delete={"Objects": [{"Key": k} for k in keys[i:i + 1000]], "Quiet": True})
    return 0


if __name__ == "__main__":
    sys.exit(main())
