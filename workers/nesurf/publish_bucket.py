"""
Publish the served cache to an S3-compatible bucket (Cloudflare R2, AWS S3, Backblaze B2, MinIO ...) that the app reads through
NEXT_PUBLIC_CACHE_BASE. The workers keep writing the local tree exactly as they do for the dev server; this mirrors it.

- Only what the browser reads (SERVE): the manifest and forecast runs, calibration, buoys and tides, radar, the 3D radar,
  weather, snow and the seafloor tiles. Never worker scratch (.npy, .npz, temp files, locks, radar/ec/), the dev-only ocean
  frames, the demo folders or the snow replays.
- Data first, index last. Each pass reads the index files (index.json, manifest.json) BEFORE it looks for data, uploads the
  changed data files, then the index bytes it read, deepest first (a run's own index before the root manifest). A worker
  writes its data before its index, so everything an uploaded index names is already in the bucket.
- Deletes late. A file gone from the local tree is deleted from the bucket GRACE_S later, so a viewer still holding the
  previous index (cached 30 s, polled every minute) never asks for a file that was just removed.
- Cache headers. Names that never change (stamped radar frames, the wave run folders, snow runs) are cached a year and marked
  immutable; everything else 30 s.
- Cheap passes. A state file remembers each uploaded file's size, mtime and MD5, so a pass is two directory walks; the bucket
  is listed only at start-up (or with --reconcile), to adopt what is already there and find what is no longer served.

Configuration, from the environment:
  NESURF_BUCKET          the bucket (required)
  NESURF_S3_ENDPOINT     the S3 API endpoint, e.g. https://<account id>.r2.cloudflarestorage.com (leave unset for AWS S3)
  AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY   a key that may read, write, list and delete in that bucket only
  AWS_REGION             "auto" for R2 (the default when an endpoint is set), the bucket's region for AWS (default us-east-1)
  NESURF_BUCKET_PREFIX   optional folder inside the bucket, e.g. "cache" (the app's base URL then ends in /cache)
  NESURF_S3_ACL          "public-read" where objects are private unless marked (DigitalOcean Spaces); leave unset for R2 (no
                         ACLs; the bucket is made public in its settings) and for S3 with a public-read bucket policy

  python -m nesurf.publish_bucket --once              one pass
  python -m nesurf.publish_bucket --watch 20          a pass every 20 s (the host's publisher service)
  python -m nesurf.publish_bucket --once --dry-run    what a pass would upload and delete, touching nothing
  python -m nesurf.publish_bucket --setup-cors        let any web page read the bucket (GET/HEAD), once per bucket
  python -m nesurf.publish_bucket --once --sources tiles    the seafloor tiles, once, from the machine that has them
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
import re
import sys
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable

from .common import CACHE_DIR, REPO_ROOT, SCRATCH_DIR

# name -> (local folder, key prefix): the cache tree, and the seafloor tiles the Depth layer reads from the same base. The
# tiles are not in git, so a data host built from a clone has no tiles folder: it publishes "cache" only, and the tiles go up
# once from the machine that has them (--sources tiles). A source that is not active here, or whose folder is missing, is
# never deleted from the bucket.
SOURCES: dict[str, tuple[Path, str]] = {"cache": (CACHE_DIR, ""), "tiles": (REPO_ROOT / "public" / "tiles" / "seafloor", "tiles/seafloor/")}
GRACE_S = 20 * 60
LONG = "public, max-age=31536000, immutable"
SHORT = "public, max-age=30"
ORDERED = ("index.json", "manifest.json")
UPLOAD_WORKERS = 8

STAMP = r"\d{8}T\d{6}Z"
# what the browser reads, by key (lib/cache.ts, useForecastData.ts, useRadar.ts, radar3d.ts, useWeather.ts, lib/snow.ts,
# mountainLoad.ts, resortReports.ts, SeafloorLayer.ts)
SERVE = re.compile(rf"""^(?:
    manifest\.json | refresh-status\.json
  | runs/[^/]+/(?:ww3|hrrr|ecmwf|wavefield|swell-chart|wide-wavefield)/.+
  | calibration/latest\.json | ndbc/latest\.json | tides/[^/]+\.json
  | nwps/spots\.json | gefs/spots\.json
  | radar/(?:index\.json | {STAMP}\.[^/]+\.png)
  | radar3d/(?:index\.json | {STAMP}\.[^/]+)
  | weather/[^/]+\.(?:json|bin|png)
  | snow/(?:manifest\.json | status\.json | reports\.json | recent\.json | runs/.+ | past/[^/]+\.json | static/[^/]+)
  | tiles/seafloor/.+\.png
)$""", re.X)
# written once under a name that is never reused (hrrr/ and ecmwf/ are updated inside a run, so they stay short)
IMMUTABLE = re.compile(rf"""^(?:
    radar/{STAMP}\.[^/]+\.png
  | radar3d/{STAMP}\.[^/]+
  | weather/\d{{8}}T\d{{2}}Z-h[^/]+
  | runs/[^/]+/(?:ww3|wavefield|swell-chart|wide-wavefield)/.+
  | snow/runs/.+
  | snow/static/.+
)$""", re.X)
SKIP = re.compile(r"(?:^|/)\.|\.(?:npy|npz|tmp|lock|partial|log)$|\.tmp\.")
TYPES = {".json": "application/json", ".png": "image/png", ".bin": "application/octet-stream", ".gz": "application/gzip"}


def log(msg: str) -> None:
    print(f"{datetime.now(timezone.utc):%Y-%m-%dT%H:%M:%SZ} {msg}", flush=True)


def served(key: str) -> bool:
    return bool(SERVE.match(key)) and not SKIP.search(key)


def cache_control(key: str) -> str:
    return LONG if IMMUTABLE.match(key) and key.rsplit("/", 1)[-1] not in ORDERED else SHORT


def content_type(key: str) -> str:
    """By extension; a .gz stays application/gzip with no Content-Encoding (the app inflates it itself)."""
    return TYPES.get(Path(key).suffix, "application/octet-stream")


def md5_hex(b: bytes) -> str:
    return hashlib.md5(b, usedforsecurity=False).hexdigest()


@dataclass(frozen=True)
class Local:
    key: str
    path: Path
    size: int
    mtime_ns: int


def walk(sources=SOURCES) -> dict[str, Local]:
    """Every served file under the sources, by key (stat only; dot-folders such as snow/.staging are never entered)."""
    out: dict[str, Local] = {}
    for name, (root, prefix) in sources.items():
        if not root.is_dir():
            continue
        for d, dirs, files in os.walk(root):
            dirs[:] = [x for x in dirs if not x.startswith(".")]
            rel_dir = Path(d).relative_to(root).as_posix()
            for f in files:
                key = prefix + (f if rel_dir == "." else f"{rel_dir}/{f}")
                if not served(key) or source_of(key) != name:    # the cache tree never publishes under another source's prefix
                    continue
                p = Path(d) / f
                try:
                    st = p.stat()
                except FileNotFoundError:     # deleted while we walked
                    continue
                out[key] = Local(key, p, st.st_size, st.st_mtime_ns)
    return out


def is_ordered(key: str) -> bool:
    return key.rsplit("/", 1)[-1] in ORDERED


def source_of(key: str) -> str:
    """The source a key belongs to: the one with the longest matching prefix among ALL sources (active or not)."""
    return max(((n, pre) for n, (_, pre) in SOURCES.items() if key.startswith(pre)), key=lambda x: len(x[1]))[0]


class Publisher:
    """One bucket's mirror. `client` is a boto3 S3 client (or a stand-in with put_object, delete_objects, get_paginator)."""

    def __init__(self, client, bucket: str, prefix: str = "", state_path: Path | None = None, sources: dict | None = None,
                 grace_s: float = GRACE_S, clock: Callable[[], float] = time.time, dry_run: bool = False, no_delete: bool = False):
        sources = dict(SOURCES) if sources is None else sources
        self.no_delete = no_delete
        self.acl = os.environ.get("NESURF_S3_ACL") or None
        self.client, self.bucket, self.sources, self.grace_s, self.clock, self.dry_run = client, bucket, sources, grace_s, clock, dry_run
        self.prefix = prefix.strip("/") + "/" if prefix.strip("/") else ""
        tag = "-".join([bucket, *([prefix.strip("/").replace("/", "-")] if self.prefix else []), *sorted(sources)])
        self.state_path = state_path or SCRATCH_DIR / "publish-bucket" / f"state-{tag}.json"
        self.state: dict[str, dict] = {}
        if self.state_path.exists():
            try:
                self.state = json.loads(self.state_path.read_text())
            except (OSError, ValueError):
                self.state = {}

    def manages(self, key: str) -> bool:
        """Ours to upload and delete: served, of an active source, and that source's folder is here."""
        name = source_of(key)
        return served(key) and name in self.sources and self.sources[name][0].is_dir()

    # ---------------------------------------------------------------- bucket calls

    def _put(self, key: str, body: bytes) -> None:
        if self.dry_run:
            return
        extra = {"ACL": self.acl} if self.acl else {}
        self.client.put_object(Bucket=self.bucket, Key=self.prefix + key, Body=body, ContentType=content_type(key),
                               CacheControl=cache_control(key), ContentMD5=base64.b64encode(hashlib.md5(body, usedforsecurity=False).digest()).decode(),
                               **extra)

    def _delete(self, keys: list[str]) -> None:
        if self.dry_run:
            return
        for i in range(0, len(keys), 1000):     # DeleteObjects takes at most 1000 keys
            res = self.client.delete_objects(Bucket=self.bucket, Delete={"Objects": [{"Key": self.prefix + k} for k in keys[i:i + 1000]], "Quiet": True})
            errs = res.get("Errors") if isinstance(res, dict) else None
            if errs:
                raise RuntimeError(f"delete failed for {len(errs)} keys, e.g. {errs[0]}")

    def remote(self) -> dict[str, tuple[int, str]]:
        """{key: (size, etag)} of every object under the prefix (etag is the MD5 of a single-part upload)."""
        out = {}
        for page in self.client.get_paginator("list_objects_v2").paginate(Bucket=self.bucket, Prefix=self.prefix):
            for o in page.get("Contents", []) or []:
                k = o["Key"][len(self.prefix):]
                out[k] = (int(o["Size"]), str(o.get("ETag", "")).strip('"'))
        return out

    # ---------------------------------------------------------------- passes

    def reconcile(self) -> None:
        """Adopt what the bucket already holds: identical files are not uploaded again, and served-looking keys that the local
        tree no longer has are scheduled for deletion. Keys that do not look like ours are left alone."""
        rem = self.remote()
        local = walk(self.sources)
        now = self.clock()
        state: dict[str, dict] = {}
        for k, (size, etag) in rem.items():
            if not self.manages(k):
                continue
            l = local.get(k)
            if l is None:
                state[k] = {"size": size, "mtime_ns": 0, "md5": etag, "gone": now}
                continue
            if l.size == size:
                try:
                    if md5_hex(l.path.read_bytes()) == etag:
                        state[k] = {"size": l.size, "mtime_ns": l.mtime_ns, "md5": etag}
                except FileNotFoundError:
                    pass
        self.state = state
        log(f"reconciled with s3://{self.bucket}/{self.prefix}: {len(rem)} objects, {len(state)} adopted or scheduled")
        self._save()

    def run_pass(self) -> dict:
        """Upload what changed (data, then index files deepest first), then delete what has been gone GRACE_S."""
        t0 = time.time()
        # 1. the index files first, as bytes: everything they name exists locally from this moment on
        first = walk(self.sources)
        snap: dict[str, tuple[bytes, Local]] = {}
        for k, l in first.items():
            if is_ordered(k):
                try:
                    snap[k] = (l.path.read_bytes(), l)
                except FileNotFoundError:
                    pass
        # 2. the data files, found after the snapshot
        local = walk(self.sources)
        data = {k: l for k, l in local.items() if not is_ordered(k)}
        changed: list[tuple[Local, bytes, str]] = []
        for k, l in data.items():
            s = self.state.get(k)
            if s and not s.get("gone") and s["size"] == l.size and s["mtime_ns"] == l.mtime_ns:
                continue
            try:
                body = l.path.read_bytes()
            except FileNotFoundError:
                continue
            h = md5_hex(body)
            if s and not s.get("gone") and s.get("md5") == h:      # rewritten with the same bytes: note the new stamp only
                self.state[k] = {"size": l.size, "mtime_ns": l.mtime_ns, "md5": h}
                continue
            changed.append((l, body, h))
        up_bytes = 0
        state_dirty = False

        def put(item):
            l, body, h = item
            self._put(l.key, body)
            return l, h, len(body)

        try:
            with ThreadPoolExecutor(UPLOAD_WORKERS) as ex:
                futs = [ex.submit(put, item) for item in changed]
                first_err: BaseException | None = None
                for fut in as_completed(futs):
                    try:
                        l, h, n = fut.result()
                    except BaseException as err:
                        if first_err is None:
                            first_err = err
                        continue
                    self.state[l.key] = {"size": l.size, "mtime_ns": l.mtime_ns, "md5": h}
                    up_bytes += n
                    state_dirty = True
                if first_err is not None:
                    raise first_err
            # 3. the index files, deepest first, so a run's own index lands before the manifest that points at the run
            idx_up = 0
            for k in sorted(snap, key=lambda k: (-k.count("/"), k)):
                body, l = snap[k]
                h = md5_hex(body)
                s = self.state.get(k)
                if s and not s.get("gone") and s.get("md5") == h:
                    continue
                self._put(k, body)
                self.state[k] = {"size": len(body), "mtime_ns": l.mtime_ns, "md5": h}
                state_dirty = True
                idx_up += 1
                up_bytes += len(body)
            # 4. late deletes: mark what disappeared, delete what has been gone long enough
            now = self.clock()
            present = set(local) | set(snap)
            due = []
            for k, s in list(self.state.items()):
                if k in present or not self.manages(k):
                    if s.pop("gone", None) is not None:
                        state_dirty = True
                    continue
                if not s.get("gone"):
                    s["gone"] = now
                    state_dirty = True
                elif now - s["gone"] >= self.grace_s:
                    due.append(k)
            if self.no_delete:
                due = []
            if due:
                self._delete(due)
                for k in due:
                    self.state.pop(k, None)
                state_dirty = True
        finally:
            if state_dirty or not self.state_path.exists():
                self._save()
        res = {"data": len(changed), "index": idx_up, "deleted": len(due), "bytes": up_bytes, "seconds": round(time.time() - t0, 2)}
        if changed or idx_up or due:
            log(f"{'(dry run) ' if self.dry_run else ''}uploaded {len(changed)} files and {idx_up} index files "
                f"({up_bytes / 1e6:.1f} MB), deleted {len(due)}, in {res['seconds']} s")
        return res

    def _save(self) -> None:
        if self.dry_run:
            return
        self.state_path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.state_path.with_name(self.state_path.name + ".tmp")
        tmp.write_text(json.dumps(self.state, separators=(",", ":")))
        os.replace(tmp, self.state_path)


def make_client():
    """A boto3 S3 client from the environment. Checksums only when an operation requires them: the newer default CRC32 headers
    are not accepted by every S3-compatible store."""
    import boto3
    from botocore.config import Config
    endpoint = os.environ.get("NESURF_S3_ENDPOINT") or None
    region = os.environ.get("AWS_REGION") or ("auto" if endpoint else "us-east-1")
    return boto3.client("s3", endpoint_url=endpoint, region_name=region, config=Config(
        retries={"max_attempts": 5, "mode": "standard"}, connect_timeout=10, read_timeout=60,
        request_checksum_calculation="when_required", response_checksum_validation="when_required"))


def setup_cors(client, bucket: str) -> None:
    """Any page may read the bucket (the app runs on another origin, and the radar frames become WebGL textures, which needs CORS)."""
    client.put_bucket_cors(Bucket=bucket, CORSConfiguration={"CORSRules": [
        {"AllowedOrigins": ["*"], "AllowedMethods": ["GET", "HEAD"], "AllowedHeaders": ["*"], "MaxAgeSeconds": 3600}]})


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0], formatter_class=argparse.RawDescriptionHelpFormatter)
    mode = ap.add_mutually_exclusive_group(required=True)
    mode.add_argument("--once", action="store_true", help="one pass")
    mode.add_argument("--watch", type=float, metavar="SECONDS", help="a pass every SECONDS")
    mode.add_argument("--setup-cors", action="store_true", help="allow GET/HEAD from any origin, then exit")
    ap.add_argument("--dry-run", action="store_true", help="log what would change; upload, delete and save nothing")
    ap.add_argument("--reconcile", action="store_true", help="list the bucket first even when a state file exists")
    ap.add_argument("--no-delete", action="store_true", help="add and update only (a one-off publisher that holds part of the tree)")
    ap.add_argument("--sources", default=os.environ.get("NESURF_PUBLISH_SOURCES", "cache,tiles"),
                    help="comma list of " + ", ".join(SOURCES) + " (default: $NESURF_PUBLISH_SOURCES or cache,tiles)")
    a = ap.parse_args(argv)
    names = [n.strip() for n in a.sources.split(",") if n.strip()]
    if not names or any(n not in SOURCES for n in names):
        print(f"--sources: choose from {', '.join(SOURCES)}", file=sys.stderr)
        return 2
    bucket = os.environ.get("NESURF_BUCKET")
    if not bucket:
        print("NESURF_BUCKET is not set", file=sys.stderr)
        return 2
    client = make_client()
    if a.setup_cors:
        setup_cors(client, bucket)
        log(f"CORS set on {bucket}: GET/HEAD from any origin")
        return 0
    pub = Publisher(client, bucket, os.environ.get("NESURF_BUCKET_PREFIX", ""), sources={n: SOURCES[n] for n in names},
                    dry_run=a.dry_run, no_delete=a.no_delete)
    if a.reconcile or not pub.state:
        pub.reconcile()
    if a.once:
        pub.run_pass()
        return 0
    log(f"publishing {', '.join(str(r) for r, _ in pub.sources.values())} to s3://{bucket}/{pub.prefix} every {a.watch:g} s")
    failures = 0
    while True:
        try:
            pub.run_pass()
            failures = 0
        except KeyboardInterrupt:
            return 0
        except Exception as e:  # noqa: BLE001 - the loop outlives a failed pass; the next one retries what is left
            failures += 1
            log(f"pass failed ({failures} in a row): {type(e).__name__}: {e}")
        time.sleep(a.watch if failures == 0 else min(300.0, a.watch * 2 ** min(failures, 4)))


if __name__ == "__main__":
    raise SystemExit(main())
