import json

import pytest

from nesurf import publish_bucket, publish_site


def cache(tmp_path, monkeypatch, run):
    c = tmp_path / "cache"
    for rel, body in {
        "manifest.json": json.dumps({"revision": run}),
        f"runs/{run}/ww3/spots.json": "{}",
        f"runs/{run}/wavefield/depth.npy": "scratch",
        "ndbc/latest.json": "{}",
        "radar/ec/work.bin": "scratch",
    }.items():
        p = c / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(body)
    monkeypatch.setattr(publish_bucket, "SOURCES", {"cache": (c, "")})
    monkeypatch.setattr(publish_bucket.walk, "__defaults__", ({"cache": (c, "")},))
    return c


def test_publishes_only_served_files_and_carries_the_previous_run(tmp_path, monkeypatch):
    out = tmp_path / "site"
    old = out / "public" / "runs"
    for name in ("2026112600-aaaaaaaa", "2026112606-bbbbbbbb"):
        (old / name / "ww3").mkdir(parents=True)
        (old / name / "ww3" / "spots.json").write_text("{}")
    (out / "public" / "tiles" / "seafloor").mkdir(parents=True)
    (out / "public" / "tiles" / "seafloor" / "0.png").write_text("tile")
    cache(tmp_path, monkeypatch, "2026112612-cccccccc")
    r = publish_site.build(out, keep=2)
    assert r["active"] == "2026112612-cccccccc"
    assert r["runs"] == ["2026112606-bbbbbbbb", "2026112612-cccccccc"] and r["dropped"] == ["2026112600-aaaaaaaa"]
    assert (out / "public" / "tiles" / "seafloor" / "0.png").exists()
    assert (out / "public" / "ndbc" / "latest.json").exists()
    assert not (out / "public" / "runs" / "2026112612-cccccccc" / "wavefield" / "depth.npy").exists()
    assert not (out / "public" / "radar").exists()
    v = json.loads((out / "vercel.json").read_text())
    assert v["framework"] is None and v["outputDirectory"] == "public" and v["buildCommand"] == ""


def test_refuses_to_publish_a_manifest_whose_run_is_missing(tmp_path, monkeypatch):
    c = cache(tmp_path, monkeypatch, "2026112612-cccccccc")
    (c / "manifest.json").write_text(json.dumps({"revision": "2026112618-dddddddd"}))
    with pytest.raises(SystemExit):
        publish_site.build(tmp_path / "site")
    assert not (tmp_path / "site" / "vercel.json").exists()


def test_tile_pyramid_covers_the_map_box_and_is_not_refetched(tmp_path):
    keys = publish_site.tile_keys()
    assert "4/4/5.png" in keys and all(k.split("/")[0] in "456789" for k in keys) and 800 < len(keys) < 2500
    have = tmp_path / "public" / "tiles" / "seafloor" / "4" / "4"
    have.mkdir(parents=True)
    (have / "5.png").write_bytes(b"\x89PNG")
    assert publish_site.seed_tiles(tmp_path, "http://127.0.0.1:9") == 0


def test_drops_weather_frames_and_snow_runs_the_new_indexes_no_longer_serve(tmp_path):
    data = tmp_path / "public"
    w, s = data / "weather", data / "snow"
    (s / "runs" / "old" ).mkdir(parents=True)
    (s / "runs" / "new").mkdir()
    w.mkdir()
    for p in (w / "a.t.png", w / "a.bin", w / "b.t.png", w / "b.bin", s / "runs" / "old" / "index.json", s / "runs" / "new" / "index.json"):
        p.write_text("x")
    (w / "index.json").write_text(json.dumps({"frames": [{"pic": "b.t.png", "data": "b.bin"}]}))
    (s / "manifest.json").write_text(json.dumps({"revision": "new"}))
    (s / "reports.json").write_text("{}")
    assert publish_site.prune_layers(data) == 3
    assert sorted(p.name for p in w.iterdir()) == ["b.bin", "b.t.png", "index.json"]
    assert [p.name for p in (s / "runs").iterdir()] == ["new"] and (s / "reports.json").exists()


def test_a_layer_without_a_readable_index_is_left_alone(tmp_path):
    data = tmp_path / "public"
    (data / "weather").mkdir(parents=True)
    (data / "snow" / "runs" / "old").mkdir(parents=True)
    (data / "weather" / "a.bin").write_text("x")
    (data / "weather" / "index.json").write_text("not json")
    (data / "snow" / "manifest.json").write_text(json.dumps({"revision": "missing"}))
    assert publish_site.prune_layers(data) == 0
    assert (data / "weather" / "a.bin").exists() and (data / "snow" / "runs" / "old").is_dir()
