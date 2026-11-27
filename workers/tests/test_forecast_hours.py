import json,tempfile,unittest
from datetime import datetime,timedelta,timezone
from pathlib import Path
from nesurf.common import parse_hours,three_hourly
from nesurf.refresh_forecast import WW3_HOURS
from nesurf import wavefield

def steps(cycle,hours):
    c=datetime.fromisoformat(cycle.replace('Z','+00:00'))
    return [{'hour':h,'valid_time':(c+timedelta(hours=h)).strftime('%Y-%m-%dT%H:%M:00Z'),'file':f'steps/f{h:03d}.json'} for h in hours]

class HourSpecTests(unittest.TestCase):
    def test_existing_forms_unchanged(self):
        self.assertEqual(parse_hours('0:168:3'),list(range(0,169,3)))
        self.assertEqual(parse_hours('0,6,12'),[0,6,12])
        self.assertEqual(parse_hours('24'),[24])
        self.assertEqual(parse_hours('0:48'),list(range(0,49,3)))   # step defaults to 3
        self.assertEqual(parse_hours('0:48:1'),list(range(49)))
    def test_range_list_is_noaa_native_ladder(self):
        hours=parse_hours(WW3_HOURS)
        self.assertEqual(WW3_HOURS,'0:120:1,123:168:3')
        self.assertEqual(len(hours),137)
        self.assertEqual(hours[:121],list(range(121)))
        self.assertEqual(hours[121:],list(range(123,169,3)))
        self.assertNotIn(121,hours);self.assertNotIn(122,hours)
        self.assertFalse(any(h>120 and h%3 for h in hours))   # fetch_ww3's own guard accepts it
    def test_mixed_list_sorted_unique(self):
        self.assertEqual(parse_hours('6:9:1, 0,7'),[0,6,7,8,9])
    def test_bad_ranges_rejected(self):
        for spec in ('0:10:0','0:10:-1','0:1:2:3'):
            with self.assertRaises(ValueError):parse_hours(spec)

class LadderTests(unittest.TestCase):
    def test_three_hourly_by_valid_time_across_midnight(self):
        cycle='2026-09-28T18:00:00Z';hourly=steps(cycle,parse_hours(WW3_HOURS))
        picked=three_hourly(hourly,cycle)
        self.assertEqual([s['hour'] for s in picked],list(range(0,169,3)))
        self.assertEqual(picked[2]['valid_time'],'2026-09-29T00:00:00Z')
    def test_wavefield_cache_matches_ladder_not_every_hour(self):
        cycle='2026-09-28T18:00:00Z'
        index={'cycle':cycle,'generated_at':'g','steps':steps(cycle,parse_hours(WW3_HOURS))}
        with tempfile.TemporaryDirectory() as tmp:
            out=Path(tmp);(out/'geometry.png').write_bytes(b'')
            def old(hours):
                st=[{'valid_time':s['valid_time'],'file':f"f{s['hour']:03d}.png"} for s in steps(cycle,hours)]
                for s in st:(out/s['file']).write_bytes(b'')
                return {'solver_version':wavefield.SOLVER_VERSION,'domain_version':wavefield.DOMAIN['version'],'source_hash':'h','cycle':cycle,'generated_at':'g','steps':st}
            self.assertTrue(wavefield.cache_is_current(old(range(0,169,3)),index,out,'h'))
            self.assertFalse(wavefield.cache_is_current(old(parse_hours(WW3_HOURS)),index,out,'h'))
            self.assertFalse(wavefield.cache_is_current(old(range(0,166,3)),index,out,'h'))
if __name__=='__main__':unittest.main()
