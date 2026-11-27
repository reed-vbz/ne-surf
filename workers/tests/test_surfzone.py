import unittest
from datetime import date
from pathlib import Path

from nesurf.fetch_surfzone import parse_height, parse_product, period_date

FIX = Path(__file__).parent / "fixtures"


class SurfZoneTests(unittest.TestCase):
  def test_heights(self):
      assert parse_height("Around 2 feet.") == (2, 2)
      assert parse_height("4 to 8 feet.") == (4, 8)
      assert parse_height("Around 1 foot.") == (1, 1)
      assert parse_height("2 feet or less.") == (0, 2)
      assert parse_height("None.") is None


  def test_gray_product(self):
      p = parse_product((FIX / "srf-gyx-2026-10-11.txt").read_text(), "gyx")
      assert p["issued"] == "2026-10-11T20:41:00-04:00"
      names = [z["name"] for z in p["zones"]]
      assert names[:4] == ["Coastal Rockingham", "Coastal York", "Coastal Cumberland", "Sagadahoc"]
      rock = p["zones"][0]
      days = {q["date"]: q for q in rock["periods"]}
      assert [q["label"] for q in rock["periods"]] == ["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY"]
      assert days["2026-10-12"]["surf"] == [{"coast": None, "lo": 2, "hi": 2, "raw": "Around 2 feet."}]
      assert days["2026-10-13"]["surf"][0]["lo"] == 3
      assert days["2026-10-14"]["surf"][0]["raw"] == "around 4 feet"       # extended-day inline form
      assert days["2026-10-16"]["surf"][0]["hi"] == 2
      cumb = p["zones"][2]
      assert {q["date"]: q["surf"][0]["lo"] for q in cumb["periods"]}["2026-10-15"] == 1   # "around 1 foot"


  def test_boston_product_coasts_and_holiday(self):
      p = parse_product((FIX / "srf-box-2026-10-11.txt").read_text(), "box")
      assert p["issued"] == "2026-10-11T16:10:00-04:00"
      barn = p["zones"][0]
      assert barn["name"] == "Barnstable MA"
      labels = [(q["label"], q["date"]) for q in barn["periods"]]
      assert labels[:3] == [("REST OF TODAY", "2026-10-11"), ("COLUMBUS DAY", "2026-10-12"), ("TUESDAY", "2026-10-13")]
      monday = barn["periods"][1]["surf"]
      assert monday == [{"coast": "East Coast", "lo": 4, "hi": 8, "raw": "4 to 8 feet."}]
      assert barn["periods"][2]["surf"] == [{"coast": None, "lo": 5, "hi": 7, "raw": "5 to 7 feet"}]
      nant = next(z for z in p["zones"] if z["name"] == "Nantucket MA")
      south = [s for s in nant["periods"][1]["surf"] if s["coast"] == "South Coast"]
      assert south == [{"coast": "South Coast", "lo": 7, "hi": 10, "raw": "7 to 10 feet."}]
      joint = next(z for z in p["zones"] if z["ugc"].startswith("MAZ015"))
      assert joint["name"] == "Suffolk MA / Eastern Norfolk MA"


  def test_period_dates_wrap_the_week(self):
      d, night = period_date("SUNDAY", date(2026, 10, 12), date(2026, 10, 11), date(2026, 10, 16))
      assert (d, night) == (date(2026, 10, 18), False)
      assert period_date("MONDAY NIGHT", date(2026, 10, 12), date(2026, 10, 11), None) == (date(2026, 10, 12), True)
      assert period_date("THANKSGIVING DAY", date(2026, 11, 25), date(2026, 11, 25), date(2026, 11, 25)) == (date(2026, 11, 26), False)


if __name__ == "__main__":
    unittest.main()
