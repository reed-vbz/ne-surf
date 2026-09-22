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
