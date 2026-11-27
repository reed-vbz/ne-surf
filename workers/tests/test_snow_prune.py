"""prune_input_caches (nesurf.snow.run): a data host keeps only the newest cycles of each per-cycle snow input cache."""
from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from nesurf.snow import atmos, run


class PruneInputCachesTest(unittest.TestCase):
    def test_keeps_the_newest_cycles_and_leaves_everything_else(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            saved = atmos.cache_root
            atmos.cache_root = lambda: root
            try:
                for sub in ("nbm/blendv5.0", "gfs", "ecmwf"):
                    for c in ("2026101300", "2026101306", "2026101312", "2026101318", "2026101400", "2026101406"):
                        (root / sub / c).mkdir(parents=True)
                (root / "nbm/blendv4.3/2026012412").mkdir(parents=True)     # replay inputs: another version, never touched
                (root / "gfs/static").mkdir()                              # not a cycle folder
                removed = run.prune_input_caches(keep=4, log=lambda m: None)
                self.assertEqual(len(removed), 6)
                self.assertEqual(sorted(p.name for p in (root / "gfs").iterdir()),
                                 ["2026101312", "2026101318", "2026101400", "2026101406", "static"])
                self.assertTrue((root / "nbm/blendv4.3/2026012412").is_dir())
            finally:
                atmos.cache_root = saved


if __name__ == "__main__":
    unittest.main()
