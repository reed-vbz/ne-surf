import gzip
import struct
import unittest
from datetime import datetime, timezone, timedelta
import numpy as np
from nesurf.fetch_ocean import FIELDS, MAGIC, pack_fields

class OceanEncodingTests(unittest.TestCase):
    def setUp(self):
        self.cycle=datetime(2026,9,22,12,tzinfo=timezone.utc)
        self.fields={name:np.array([[0.,np.nan],[1.234,359.99 if name.endswith('dp') or name=='wind_dir' else 14.]]) for name in FIELDS}
    def test_values_missing_and_identity_roundtrip(self):
        payload=gzip.decompress(pack_fields(self.fields,(2,2),self.cycle,self.cycle+timedelta(hours=6),6))
        h=struct.unpack('<8I',payload[:32])
        self.assertEqual(h,(MAGIC,1,2,2,int(self.cycle.timestamp()),int(self.cycle.timestamp())+21600,6,len(FIELDS)))
        arrays=np.frombuffer(payload[32:],dtype='<u2').reshape(len(FIELDS),2,2)
        for i,name in enumerate(FIELDS):
            self.assertEqual(int(arrays[i,0,1]),65535)
            finite=np.isfinite(self.fields[name])
            self.assertLessEqual(np.max(np.abs(arrays[i][finite]/100-self.fields[name][finite])),.005)
    def test_bad_values_and_shapes_fail_closed(self):
        for value in (-1,151):
            bad={**self.fields,'hs':np.full((2,2),value)}
            with self.assertRaises(ValueError):pack_fields(bad,(2,2),self.cycle,self.cycle,0)
        with self.assertRaises(ValueError):pack_fields(self.fields,(3,2),self.cycle,self.cycle,0)
    def test_all_three_swell_partitions_retained(self):
        for p in (1,2,3):
            for f in ('hs','tp','dp'):self.assertIn(f'swell{p}_{f}',FIELDS)
    def test_repeated_encoding_is_content_addressable(self):
        self.assertEqual(pack_fields(self.fields,(2,2),self.cycle,self.cycle,0),pack_fields(self.fields,(2,2),self.cycle,self.cycle,0))

if __name__=='__main__':unittest.main()

class OceanFrameCacheTests(unittest.TestCase):
    """A retry reuses a cached frame only if it is whole, unchanged and packed the way the current code packs."""
    def setUp(self):
        import hashlib, tempfile
        from pathlib import Path
        from nesurf import fetch_ocean as F
        self.F=F; self.dir=tempfile.TemporaryDirectory(); self.folder=Path(self.dir.name)
        self.cycle=datetime(2026,9,22,12,tzinfo=timezone.utc); valid=self.cycle+timedelta(hours=3)
        fields={name:np.ones((2,3)) for name in FIELDS}
        self.packed=pack_fields(fields,(2,3),self.cycle,valid,3); digest=hashlib.sha256(self.packed).hexdigest()
        self.meta={"format":F.FORMAT,"cycle":"2026-09-22T12:00:00Z","hour":3,"valid_time":"2026-09-22T15:00:00Z","name":f"f003-{digest[:12]}.bin.gz",
                   "sha256":digest,"bytes":len(self.packed),"shape":[2,3],"lat0":-90.0,"lon0":-180.0}
    def tearDown(self): self.dir.cleanup()
    def cached(self,meta=None,blob=None):
        m=dict(self.meta,**(meta or {})); self.F.store_frame(self.folder,self.packed,m)
        if blob is not None:(self.folder/m["name"]).write_bytes(blob)
        return self.F.cached_frame(self.folder,self.cycle,3)
    def test_whole_frame_is_reused(self):
        self.assertEqual(self.cached()["sha256"],self.meta["sha256"])
        self.assertEqual([p.name for p in self.folder.iterdir() if p.name.endswith(".part")],[])
    def test_other_packing_or_damage_is_redownloaded(self):
        self.assertIsNone(self.cached({"format":"older"}))
        self.assertIsNone(self.cached(blob=self.packed[:-9]))                     # truncated
        self.assertIsNone(self.cached({"shape":[3,2]}))                           # sidecar disagrees with the frame's header
        m=dict(self.meta); del m["lat0"]; self.F.store_frame(self.folder,self.packed,m)
        self.assertIsNone(self.F.cached_frame(self.folder,self.cycle,3))          # sidecar missing a key the index needs
        self.assertIsNone(self.F.cached_frame(self.folder,self.cycle+timedelta(hours=6),3))
