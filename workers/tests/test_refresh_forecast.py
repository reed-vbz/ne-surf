import json,tempfile,unittest
from pathlib import Path
from unittest.mock import patch
from PIL import Image
from nesurf import refresh_forecast as refresh

class PublicationTests(unittest.TestCase):
    def fixture(self,root,cycle='2026-09-25T18:00:00Z'):
        def put(name,data):
            p=root/name;p.parent.mkdir(parents=True,exist_ok=True);p.write_text(json.dumps(data))
        step={'file':'f000.json','valid_time':cycle}
        put('ww3/index.json',{'cycle':cycle,'steps':[step]});put('ww3/spots.json',{'cycle':cycle});put('ww3/f000.json',{'valid_time':cycle})
        put('wavefield/index.json',{'cycle':cycle,'shape':[2,2],'steps':[{'file':'f000.png','valid_time':cycle}]})
        for f in ['f000.png','geometry.png']:Image.new('RGBA',(2,2)).save(root/'wavefield'/f)
        put('swell-chart/index.json',{'cycle':cycle,'steps':[{'file':'f000.json','valid_time':cycle}]})
        put('swell-chart/f000.json',{'shape':[2,2],'cells':[None]*4});Image.new('RGBA',(2,2)).save(root/'swell-chart/f000.png')
    def test_complete_run_publishes_immutable_snapshot(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);source=root/'stage';cache=root/'cache';cache.mkdir();self.fixture(source)
            with patch.object(refresh,'CACHE_DIR',cache):
                target=refresh.publish(source)
                self.assertEqual(refresh.current_root(),target)
                (source/'ww3/spots.json').write_text('{}')
                self.assertEqual(refresh.validate_models(target),'2026-09-25T18:00:00Z')
    def test_mixed_run_cannot_replace_existing_manifest(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);source=root/'stage';cache=root/'cache';cache.mkdir();self.fixture(source)
            previous='{"revision":"previous"}';(cache/'manifest.json').write_text(previous)
            (source/'ww3/spots.json').write_text('{"cycle":"wrong"}')
            with patch.object(refresh,'CACHE_DIR',cache),self.assertRaises(AssertionError):refresh.publish(source)
            self.assertEqual((cache/'manifest.json').read_text(),previous)
    def test_incomplete_chart_cannot_publish(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);self.fixture(root)
            (root/'swell-chart/f000.png').unlink()
            with self.assertRaises(AssertionError):refresh.validate_models(root)
if __name__=='__main__':unittest.main()
