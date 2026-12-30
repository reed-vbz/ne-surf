"""Encode a winter-view atlas. Height rows are predicted from north and west.
Store WebP independently of the quantized height data so colours cannot change geometry.
"""

from sentinel import *
from io import BytesIO
import struct
from survey import read_raster, trail_box
from focus import focus


def pack(path, label, dem, picture, scale, quality, **meta):
    n = len(dem)
    assert dem.shape == (n, n) and 64 <= n <= 2048
    low, high = float(dem.min()), float(dem.max())
    assert np.all(np.isfinite(dem)) and -101 <= low <= high <= 2499, (label, low, high)
    v = np.rint((dem + 128) / scale).astype("<i2")
    v[:, 1:] = v[:, 1:] - v[:, :-1]
    v[1:] = v[1:] - v[:-1]
    coded = gzip.compress(
        v.astype("u1").tobytes() + (v >> 8).astype("u1").tobytes(), compresslevel=5, mtime=0
    )
    stream = BytesIO()
    if picture is not None:
        picture.save(stream, "WEBP", quality=quality, method=4)
    header = json.dumps(
        dict(
            version=1,
            key=label,
            size=n,
            lo=round(low, 2),
            hi=round(high, 2),
            step=scale,
            length=len(coded),
            pixels=picture.width if picture is not None else 0,
            **meta,
        ),
        separators=(",", ":"),
    ).encode()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(struct.pack("<I", len(header)) + header + coded + stream.getvalue())
    print(
        label,
        n,
        picture.width if picture is not None else 0,
        len(coded),
        len(stream.getvalue()),
        path.stat().st_size,
        flush=True,
    )


def grid(z, x, y):
    a = np.array(Image.open(dem_path(z, x, y)).convert("RGB"), dtype=np.float32)
    assert a.shape == (256, 256, 3)
    return a[:, :, 0] * 256 + a[:, :, 1] + a[:, :, 2] / 256 - 32768


def repair(a, z):
    # Some public tiles resampled the ±32768 m void markers into spires
    # and pits. Detect them before clipping oceans and discard their fringe.
    from rasterio.fill import fillnodata

    bad = (a > 2100) | (a < -7000) | ~np.isfinite(a)
    limit = 300 if z == 10 else 100 if z == 12 else 70
    for axis in (0, 1):
        pair = np.abs(np.diff(np.maximum(0, a), axis=axis)) > limit
        for edge in (0, 1):
            pad = [(0, 0), (0, 0)]
            pad[axis] = (edge, 1 - edge)
            bad |= np.pad(pair, pad)
    if bad.any():
        for _ in range(3):
            pad = np.pad(bad, 1)
            bad = np.logical_or.reduce(
                [pad[i : i + len(a), j : j + a.shape[1]] for i in range(3) for j in range(3)]
            )
        assert not bad.all()
        a = fillnodata(a, mask=(~bad).astype("u1"), max_search_distance=max(a.shape), smoothing_iterations=2)
    return np.maximum(a, 0)


def outer(t):
    _, x, y = t
    code = f"{x}-{y}"
    tile = np.block([[grid(10, 2 * x + i, 2 * y + j) for i in range(2)] for j in range(2)])
    pack(OUT / "range" / (code + ".bin"), code, repair(tile, 10), image(extent(t), 512, heights=tile), 1, 51)


def local_grid(k):
    b = area(k, False)
    z = 13 if places[k]["page"] else 12
    x, y, e, s = (val * 2**z for val in b)
    x0 = math.floor(x)
    y0 = math.floor(y)
    joined = np.block([[grid(z, i, j) for i in range(x0, math.ceil(e))] for j in range(y0, math.ceil(s))])
    size = min(1280, max(128, round((e - x) * 256)))
    box = ((x - x0) * 256, (y - y0) * 256, (e - x0) * 256, (s - y0) * 256)
    return np.array(Image.fromarray(repair(joined, z)).resize((size, size), Image.Resampling.BILINEAR, box))


def legacy(k, n):
    with gzip.open(PUB / "atlas/field" / f"{k}.bin") as f:
        h = json.loads(f.read(int.from_bytes(f.read(4), "little")))
        a = np.frombuffer(f.read(), dtype="u1").astype("i2")
    d = h["w"]
    v = np.cumsum((a[: d * d] + (a[d * d :] << 8)).reshape(d, d), axis=1) * 0.5
    return np.array(Image.fromarray(v.astype("f")).resize((n, n), Image.Resampling.BILINEAR))


def local_heights(k, priority):
    tif = CACHE / (k + "-detail.tif")
    ca = CACHE / (k + "-hrdem.tif")
    path = ca if ca.exists() else tif
    if not path.exists():
        return local_grid(k), "Mapzen"
    a, valid = read_raster(path, bounds(k))
    src = "NRCan" if path == ca else "3DEP"
    if not valid.all():
        if not valid.any():
            return local_grid(k), "Mapzen"
        from PIL import ImageFilter

        # At lidar edges blend to the underlying atlas instead of interpolating
        # across a no-data sentinel. Coordinates and units stay unchanged.
        if places[k]["shifted"]:
            backup = np.array(
                Image.fromarray(local_grid(k)).resize((len(a), len(a)), Image.Resampling.BILINEAR)
            )
        else:
            backup = legacy(k, len(a))
        a[~valid] = backup[~valid]
        w = (
            Image.fromarray(valid.astype("u1") * 255)
            .filter(ImageFilter.MinFilter(11))
            .filter(ImageFilter.GaussianBlur(4))
        )
        a = backup + (a - backup) * (np.asarray(w, dtype=np.float32) / 255)
        src += " + atlas"
    n = min(len(a), 1408 if priority else 992)
    return np.array(Image.fromarray(a).resize((n, n), Image.Resampling.BILINEAR)), src


def local_photo(k, n):
    satellite = CACHE / (k + "-s2.png")
    qc = CACHE / (k + "-qc.png")
    usda = CACHE / (k + "-forest.jpg")
    other = Image.open(satellite).convert("RGB") if satellite.exists() else None
    if not usda.exists() and not qc.exists():
        if other is None:
            raise FileNotFoundError(k + " missing imagery")
        return other, "Sentinel"
    source = "NAIP" if usda.exists() else "MRNF"
    pic = Image.open(usda if usda.exists() else qc).convert("RGBA")
    if other is not None:
        rgb = np.array(pic)
        if usda.exists():
            holes = (np.min(rgb[:, :, :3], axis=2) > 247) | (np.max(rgb[:, :, :3], axis=2) < 6)
            rgb[:, :, 3] = np.where(holes, 0, 255)
            pic = Image.fromarray(rgb)
        coverage = np.mean(rgb[:, :, 3] > 245)
        if coverage < 0.002:
            return other, "Sentinel"
        if coverage < 0.99999:
            pic = Image.alpha_composite(other.resize(pic.size).convert("RGBA"), pic)
            source += " + Sentinel"
    if pic.getchannel("A").getextrema()[0] < 240 and np.mean(np.asarray(pic)[:, :, 3] < 245) > 0.001:
        raise ValueError(k + " incomplete image")
    if pic.width > n:
        pic = pic.resize((n, n), Image.Resampling.LANCZOS)
    return pic.convert("RGB"), source


def covered_square(a, valid, box):
    # At the edge of a survey, retain the largest completely covered square.
    # Do not invent measurements, including at the zoomed-in patch boundary.
    if valid.all():
        return a, box
    n = len(a)
    prefix = np.pad((~valid).astype("i4"), ((1, 0), (1, 0))).cumsum(axis=0).cumsum(axis=1)

    def positions(side):
        holes = prefix[side:, side:] - prefix[:-side, side:] - prefix[side:, :-side] + prefix[:-side, :-side]
        return np.nonzero(holes == 0)

    low, high = 0, n
    while high - low > 1:
        mid = (high + low) // 2
        if len(positions(mid)[0]):
            low = mid
        else:
            high = mid
    if low < 64:
        raise ValueError("No usable close survey")
    rows, cols = positions(low)
    offset = (n - low) / 2
    i = np.argmin((rows - offset) ** 2 + (cols - offset) ** 2)
    row, col = int(rows[i]), int(cols[i])
    x, y, span = box
    unit = span / n
    cropped = a[row : row + low, col : col + low]
    assert valid[row : row + low, col : col + low].all()
    return cropped, [round(v, 3) for v in (x + (col - offset) * unit, y - (row - offset) * unit, low * unit)]


def core(k):
    # This is fetched separately and only when a skier moves in close.
    path = CACHE / (k + "-core.tif")
    if not path.exists():
        return None
    a, valid = read_raster(path, trail_box(k))
    a, box = covered_square(a, valid, focus(k))
    size = min(len(a), 880)
    data = np.array(Image.fromarray(a).resize((size, size), Image.Resampling.BILINEAR))
    pack(
        OUT / "close" / (k + ".bin"),
        k,
        data,
        None,
        0.125,
        0,
        source="NRCan" if places[k]["ca"] else "3DEP",
        frame=places[k]["header"]["frame"],
        core=box + [size],
    )
    return box + [size]


def supplementary(k, dem, src):
    # Preserve the field loader's 0.5 m fallback format. Coordinates in this
    # optional file have already been registered to the new field. A separate
    # file keeps /atlas/field and all existing station locations untouched.
    h = dict(registrations[k])
    size = h["w"]
    assert h["h"] == size and h["id"] == k and not h["trails"]
    h["source"] = src
    a = np.array(Image.fromarray(dem).resize((size, size), Image.Resampling.BILINEAR))
    v = np.rint(a * 2).astype("<i2")
    v[:, 1:] -= v[:, :-1].copy()
    raw = json.dumps(h, separators=(",", ":")).encode()
    f = OUT / "pistes" / (k + ".bin")
    f.parent.mkdir(parents=True, exist_ok=True)
    f.write_bytes(
        gzip.compress(
            struct.pack("<I", len(raw)) + raw + v.astype("u1").tobytes() + (v >> 8).astype("u1").tobytes(),
            mtime=0,
        )
    )


def index():
    items = sorted(path.stem for path in (OUT / "pistes").glob("*.bin"))
    if not items:
        raise ValueError("Build alpine ski fields first")
    (ROOT / "components/field/alpine/pistes.json").write_text(json.dumps(items, indent=2) + "\n")


def local(k):
    p = places[k]
    priority = p["page"] and (p["curated"] or p["summit_m"] - p["base_m"] > 460)
    n = 1900 if priority else 1440 if p["page"] else 548
    dem, src = local_heights(k, priority)
    if k in registrations:
        supplementary(k, dem, src)
    picture, photo = local_photo(k, n)
    optical = OUT / "optical" / (k + ".webp")
    patch = None
    if optical.exists():
        patch = focus(k) + [Image.open(optical).width]
    pack(
        OUT / "local" / (k + ".bin"),
        k,
        dem,
        picture,
        0.25 if priority else 0.5 if p["page"] else 1,
        65 if priority else 54 if p["page"] else 43,
        photo=photo,
        source=src,
        frame=p["header"]["frame"],
        optical=patch,
        core=core(k),
    )


def encode(entries, fn):
    errors = []
    for entry in entries:
        try:
            fn(entry)
        except Exception as exc:
            errors.append((entry, repr(exc)))
            print("FAILED", entry, repr(exc), file=sys.stderr, flush=True)
    if errors:
        raise RuntimeError(f"{len(errors)} tiles could not be encoded")


if __name__ == "__main__":
    options = sys.argv[1:]
    if "range" in options:
        encode(horizon(), outer)
    if "local" in options:
        encode(places, local)
    if "supplements" in options:
        assert registrations
        encode(registrations, local)
    encode([k for k in options if k in places], local)
    if "local" in options or "supplements" in options:
        index()
