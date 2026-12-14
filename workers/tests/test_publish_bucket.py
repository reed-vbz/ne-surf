"""The bucket publisher (nesurf.publish_bucket): what is served, data before index, late deletes, cache headers, and adopting
what a bucket already holds. An in-memory stand-in plays the bucket; no network."""
from __future__ import annotations

import hashlib
import os
import tempfile
import unittest
from pathlib import Path

from nesurf import publish_bucket as pb


class FakeS3:
    """put_object, delete_objects and a list_objects_v2 paginator over a dict; `calls` keeps the order of puts."""

    def __init__(self):
        self.objects: dict[str, dict] = {}
        self.calls: list[str] = []

    def put_object(self, Bucket, Key, Body, ContentType, CacheControl, ContentMD5, ACL=None):
        self.objects[Key] = {"body": Body, "type": ContentType, "cache": CacheControl, "etag": hashlib.md5(Body).hexdigest(), "acl": ACL}
        self.calls.append(Key)

    def delete_objects(self, Bucket, Delete):
        for o in Delete["Objects"]:
            self.objects.pop(o["Key"], None)
        return {}

    def get_paginator(self, name):
        fake = self

        class P:
            def paginate(self, Bucket, Prefix):
                yield {"Contents": [{"Key": k, "Size": len(v["body"]), "ETag": f'"{v["etag"]}"'}
                                    for k, v in sorted(fake.objects.items()) if k.startswith(Prefix)]}
        return P()


def write(root: Path, rel: str, text: str = "x") -> Path:
    p = root / rel
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(text)
    return p


class PublishBucketTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        base = Path(self.tmp.name)
        self.cache, self.tiles = base / "cache", base / "tiles"
        self.now = [1_000_000.0]
        self.s3 = FakeS3()
        self.pub = pb.Publisher(self.s3, "b", state_path=base / "state.json", sources={"cache": (self.cache, ""), "tiles": (self.tiles, "tiles/seafloor/")},
                                grace_s=600, clock=lambda: self.now[0])
        for rel in ("manifest.json", "runs/2026101506-51d78688/ww3/index.json", "runs/2026101506-51d78688/ww3/steps/f001.json",
                    "runs/2026101506-51d78688/hrrr/spots.json", "radar/index.json", "radar/20261015T135041Z.r10.png",
                    "radar3d/20261015T142840Z.tops.h.png", "weather/20261015T00Z.bin", "snow/manifest.json", "snow/recent.json",
                    "snow/runs/2026101306-f84b7ad1/index.json", "snow/runs/2026101306-f84b7ad1/step_000.png"):
            write(self.cache, rel)
        write(self.tiles, "7/37/47.png")
        # never served: worker caches, dev-only folders, staging, temp files
        for rel in ("radar/ec/x.png", "radar/ptype.npz", "radar/motion.json", "ocean/index.json", "radar3d-demo/index.json",
                    "snow/.staging/x/index.json", "snow/replay/e09/index.json", "runs/2026101506-51d78688/wavefield/sdf.npy",
                    "weather/index.json.tmp", "calibration/history.jsonl"):
            write(self.cache, rel)

    def tearDown(self):
        self.tmp.cleanup()

    def test_serves_only_what_the_app_reads(self):
        self.pub.run_pass()
        keys = set(self.s3.objects)
        self.assertIn("tiles/seafloor/7/37/47.png", keys)
        self.assertIn("runs/2026101506-51d78688/hrrr/spots.json", keys)
        for k in ("radar/ec/x.png", "radar/ptype.npz", "radar/motion.json", "ocean/index.json", "radar3d-demo/index.json",
                  "snow/.staging/x/index.json", "snow/replay/e09/index.json", "runs/2026101506-51d78688/wavefield/sdf.npy",
                  "weather/index.json.tmp", "calibration/history.jsonl"):
            self.assertNotIn(k, keys)
        self.assertIn("snow/recent.json", keys)
        self.assertEqual(len(keys), 13)

    def test_data_first_then_index_deepest_first(self):
        self.pub.run_pass()
        calls = self.s3.calls
        first_index = min(calls.index(k) for k in calls if k.rsplit("/", 1)[-1] in pb.ORDERED)
        self.assertTrue(all(k.rsplit("/", 1)[-1] not in pb.ORDERED for k in calls[:first_index]))
        self.assertEqual(calls[-1], "manifest.json")          # the root manifest goes last
        self.assertLess(calls.index("runs/2026101506-51d78688/ww3/index.json"), calls.index("manifest.json"))

    def test_cache_headers_and_types(self):
        self.pub.run_pass()
        o = self.s3.objects
        self.assertEqual(o["radar/20261015T135041Z.r10.png"]["cache"], pb.LONG)
        self.assertEqual(o["runs/2026101506-51d78688/ww3/steps/f001.json"]["cache"], pb.LONG)
        self.assertEqual(o["snow/runs/2026101306-f84b7ad1/step_000.png"]["cache"], pb.LONG)
        for k in ("manifest.json", "radar/index.json", "runs/2026101506-51d78688/ww3/index.json",
                  "runs/2026101506-51d78688/hrrr/spots.json", "weather/20261015T00Z.bin", "snow/runs/2026101306-f84b7ad1/index.json"):
            self.assertEqual(o[k]["cache"], pb.SHORT, k)       # updated in place, or an index
        self.assertEqual(o["weather/20261015T00Z.bin"]["type"], "application/octet-stream")
        self.assertEqual(pb.cache_control("weather/20261015T21Z-h1512g1506.t.png"), pb.LONG)   # named by its cycles: never rewritten
        self.assertEqual(o["manifest.json"]["type"], "application/json")

    def test_unchanged_pass_uploads_nothing_and_a_change_uploads_one(self):
        self.pub.run_pass()
        n = len(self.s3.calls)
        self.assertEqual(self.pub.run_pass()["data"], 0)
        self.assertEqual(len(self.s3.calls), n)
        p = write(self.cache, "radar/index.json", "y")
        os.utime(p, ns=(p.stat().st_atime_ns, p.stat().st_mtime_ns + 1_000_000_000))
        r = self.pub.run_pass()
        self.assertEqual((r["data"], r["index"]), (0, 1))
        self.assertEqual(self.s3.calls[-1], "radar/index.json")

    def test_deletes_only_after_the_grace(self):
        self.pub.run_pass()
        (self.cache / "radar/20261015T135041Z.r10.png").unlink()
        self.pub.run_pass()
        self.assertIn("radar/20261015T135041Z.r10.png", self.s3.objects)      # a viewer may still hold the old index
        self.now[0] += 601
        self.assertEqual(self.pub.run_pass()["deleted"], 1)
        self.assertNotIn("radar/20261015T135041Z.r10.png", self.s3.objects)

    def test_reconcile_adopts_identical_files_and_schedules_strays(self):
        self.s3.objects["radar/20261015T135041Z.r10.png"] = {"body": "x", "type": "", "cache": "", "etag": hashlib.md5(b"x").hexdigest()}
        self.s3.objects["radar/20261014T000000Z.r10.png"] = {"body": "old", "type": "", "cache": "", "etag": "e"}
        self.s3.objects["notes/readme.txt"] = {"body": "mine", "type": "", "cache": "", "etag": "e"}
        self.pub.reconcile()
        self.pub.run_pass()
        self.assertNotIn("radar/20261015T135041Z.r10.png", self.s3.calls)     # same bytes: not uploaded again
        self.now[0] += 601
        self.pub.run_pass()
        self.assertNotIn("radar/20261014T000000Z.r10.png", self.s3.objects)  # ours and no longer served: deleted late
        self.assertIn("notes/readme.txt", self.s3.objects)                   # not ours: left alone

    def test_dry_run_touches_nothing(self):
        pub = pb.Publisher(self.s3, "b", state_path=Path(self.tmp.name) / "dry.json", sources={"cache": (self.cache, "")}, dry_run=True)
        self.assertGreater(pub.run_pass()["data"], 0)
        self.assertEqual(self.s3.objects, {})
        self.assertFalse((Path(self.tmp.name) / "dry.json").exists())

    def test_prefix_is_a_folder_in_the_bucket(self):
        pub = pb.Publisher(self.s3, "b", prefix="/cache/", state_path=Path(self.tmp.name) / "p.json", sources={"cache": (self.cache, "")})
        pub.run_pass()
        self.assertIn("cache/manifest.json", self.s3.objects)
        self.assertTrue(all(k.startswith("cache/") for k in self.s3.objects))

    def test_a_source_this_host_lacks_is_never_deleted(self):
        # a data host built from a clone has no seafloor tiles: the copies uploaded from the Mac must survive its passes
        self.s3.objects["tiles/seafloor/7/1/1.png"] = {"body": "t", "type": "", "cache": "", "etag": "e"}
        pub = pb.Publisher(self.s3, "b", state_path=Path(self.tmp.name) / "host.json", sources={"cache": (self.cache, "")},
                           grace_s=0, clock=lambda: self.now[0])
        pub.reconcile()
        pub.run_pass()
        self.now[0] += 10
        pub.run_pass()
        self.assertIn("tiles/seafloor/7/1/1.png", self.s3.objects)
        self.assertNotIn("tiles/seafloor/7/37/47.png", self.s3.objects)   # and it never uploads them either

    def test_no_delete_publisher_only_adds(self):
        self.s3.objects["radar/20261014T000000Z.r10.png"] = {"body": "old", "type": "", "cache": "", "etag": "e"}
        pub = pb.Publisher(self.s3, "b", state_path=Path(self.tmp.name) / "nd.json", sources={"cache": (self.cache, "")},
                           grace_s=0, clock=lambda: self.now[0], no_delete=True)
        pub.reconcile()
        pub.run_pass()
        self.now[0] += 10
        self.assertEqual(pub.run_pass()["deleted"], 0)
        self.assertIn("radar/20261014T000000Z.r10.png", self.s3.objects)

    def test_acl_only_when_asked(self):
        self.pub.run_pass()
        self.assertIsNone(self.s3.objects["manifest.json"]["acl"])        # R2 has no ACLs
        os.environ["NESURF_S3_ACL"] = "public-read"
        try:
            pub = pb.Publisher(FakeS3(), "b", state_path=Path(self.tmp.name) / "acl.json", sources={"cache": (self.cache, "")})
            pub.run_pass()
            self.assertEqual(pub.client.objects["manifest.json"]["acl"], "public-read")   # Spaces: private unless marked
        finally:
            del os.environ["NESURF_S3_ACL"]


if __name__ == "__main__":
    unittest.main()
