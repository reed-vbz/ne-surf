import { describe, expect, it } from "vitest";
import bathyJson from "@/data/bathymetry.json";
import { acceptEcmwf, atTime, type Calibration, type CalibrationTaper, type EcmwfSpotRecord, type EcmwfSpots, type Ww3SpotRecord } from "../cache";
import { basisServed, blendFactor, calibrationFor, conditionsFor, taperKey, taperWeight, tideAt, trainsFrom, waveAt, windFrom } from "../conditions";
import { correctionBuoys, forecastFor, usesEcmwf, type ForecastData, type ForecastPoint } from "../forecast";
import { scoreSpot } from "../quality/score";
import type { Conditions, Spot } from "../quality/types";
import { SPOTS } from "../spots";

const H = 3_600_000;
const cycle = "2026-09-22T00:00:00Z", at = (h: number) => new Date(Date.parse(cycle) + h * H).toISOString().replace(".000Z", "Z");
const misquamicut = SPOTS.find((s) => s.id === "misquamicut-ri") as Spot;   // buoys 44097 then 44008 (first-listed decides)
const gfs = (h: number, hs = 2): Ww3SpotRecord => ({ hour: h, valid_time: at(h), hs, tp: 9, dp: 150, swell1_hs: 1.5, swell1_tp: 11, swell1_dp: 160, wind_hs: 0.5, wind_tp: 4, wind_dp: 200, wind_speed: 5, wind_dir: 300 });
const ec = (h: number, hs: number | null): EcmwfSpotRecord => ({ hour: h, valid_time: at(h), hs, tp: 10, tm: 7, dp: 140 });
const buoy = (taper?: Partial<CalibrationTaper>, last = new Date().toISOString()): Calibration["buoys"][string] => ({
  n_pairs: 40, independent_days: 10, validated: false, low_confidence: true, ratio_hs: 1.4, obs_hs_mean: 1.4, model_hs_mean: 1, mae_hs: 0.3, period_bias_s: 0, dir_bias_deg: 0, last,
  ...(taper ? { taper: { factor: 1.2, n_train: 30, basis: "blend", enabled: true, full_h: 12, zero_h: 48, holdout: null, ...taper } } : {}) });
const calOf = (buoys: Calibration["buoys"], generated_at = new Date().toISOString(), c = cycle): Calibration => ({ generated_at, cycle: c, buoys });

describe("blendFactor", () => {
  it("is the 50/50 mean as a multiplier on the GFS height", () => {
    expect(blendFactor(2, 1)).toBe(0.75);
    expect(blendFactor(1, 1)).toBe(1);
    expect(blendFactor(1, 2)).toBe(1.5);
    expect(blendFactor(0.8, 0)).toBe(0.5);   // ECMWF flat is a real value
  });
  it("gives no blend (GFS unchanged) for every unusable input", () => {
    for (const [g, e] of [[null, 1], [undefined, 1], [1, null], [1, undefined], [NaN, 1], [1, NaN], [Infinity, 1], [1, Infinity], [0, 1], [-1, 1], [1, -0.1]] as const)
      expect(blendFactor(g, e), `${g},${e}`).toBeNull();
  });
});

describe("ECMWF blend in conditionsFor", () => {
  const gfsRows = [gfs(0), gfs(1), gfs(2), gfs(3), gfs(4)];
  const plain = (iso: string) => conditionsFor(misquamicut, iso, gfsRows, undefined, null);
  it("scales every train by k on total Hs; periods, directions and the split stay GFS", () => {
    const c = conditionsFor(misquamicut, at(1), gfsRows, undefined, null, null, null, { ecmwf: [ec(0, 1), ec(1, 1), ec(2, 1)] });
    expect(c.blend).toEqual({ gfs_hs: 2, ecmwf_hs: 1, factor: 0.75 });
    const base = plain(at(1)).trains;
    expect(c.trains).toEqual(base.map((t) => ({ ...t, hs: t.hs * 0.75 })));
    expect(c.trains.map((t) => [t.tp, t.dp, t.kind])).toEqual(base.map((t) => [t.tp, t.dp, t.kind]));
  });
  it("interpolates ECMWF with waveAt at the same valid time (variance)", () => {
    const iso = new Date(Date.parse(at(0)) + H / 2).toISOString();
    const c = conditionsFor(misquamicut, iso, gfsRows, undefined, null, null, null, { ecmwf: [ec(0, 1), ec(1, 2)] });
    expect(c.blend!.ecmwf_hs).toBeCloseTo(Math.sqrt(2.5), 12);
    expect(c.blend!.factor).toBeCloseTo((0.5 * 2 + 0.5 * Math.sqrt(2.5)) / 2, 12);
  });
  it("scales the combined-only fallback train too", () => {
    const rows = [{ hour: 0, valid_time: at(0), hs: 1.2, tp: 9, dp: 150 }];
    const [t] = conditionsFor(misquamicut, at(0), rows, undefined, null, null, null, { ecmwf: [ec(0, 0.6)] }).trains;
    expect(t.hs).toBeCloseTo(0.9, 12); expect([t.tp, t.dp, t.kind]).toEqual([9, 150, "swell"]);
  });
  it("leaves GFS exactly unchanged on every fallback", () => {
    const cases: Array<[string, EcmwfSpotRecord[], string]> = [
      ["ECMWF gap over 3 h", [ec(0, 1), ec(4, 1)], at(2)],
      ["ECMWF value null", [ec(1, null)], at(1)],
      ["past the ECMWF horizon", [ec(0, 1), ec(1, 1)], at(3)],
      ["before the ECMWF run starts", [ec(2, 1), ec(3, 1)], at(1)],
      ["no ECMWF rows for the spot", [], at(1)],
    ];
    for (const [why, rows, iso] of cases) {
      const c = conditionsFor(misquamicut, iso, gfsRows, undefined, null, null, null, { ecmwf: rows });
      expect(c.blend, why).toBeNull();
      expect(c.trains, why).toStrictEqual(plain(iso).trains);
    }
    const flat = conditionsFor(misquamicut, at(0), [{ hour: 0, valid_time: at(0), hs: 0 }], undefined, null, null, null, { ecmwf: [ec(0, 1)] });
    expect(flat.blend).toBeNull(); expect(flat.wave_status).toBe("available");   // GFS flat stays flat (no divide by zero)
  });
  it("adds no blend field at all without ECMWF data", () => {
    expect("blend" in plain(at(1))).toBe(false);
  });
});

describe("taperWeight", () => {
  it("is full to 12 h, linear to none at 48 h", () => {
    expect([0, 12, 30, 48, 100].map(taperWeight)).toEqual([1, 1, 0.5, 0, 0]);
    expect(taperWeight(42)).toBeCloseTo(1 / 6, 12);
  });
  it("is zero without a usable lead", () => { expect(taperWeight(NaN)).toBe(0); });
});

describe("calibrationFor (fading buoy correction)", () => {
  const now = Date.parse("2026-09-22T06:00:00Z"), iso = (hAgo: number) => new Date(now - hAgo * H).toISOString();
  const cal = (buoys: Calibration["buoys"], age = 1) => calOf(buoys, iso(age));
  it("applies factor ** w(lead) from an enabled, fresh buoy", () => {
    const c = cal({ "44097": buoy({ factor: 1.2 }, iso(1)) });
    expect(calibrationFor(misquamicut, c, 6, now)).toEqual({ buoy: "44097", factor: 1.2, weight: 1, applied: 1.2, lead_h: 6, n_train: 30, basis: "blend" });
    expect(calibrationFor(misquamicut, c, 30, now)!.applied).toBeCloseTo(Math.sqrt(1.2), 12);
    expect(calibrationFor(misquamicut, c, 60, now)).toMatchObject({ weight: 0, applied: 1 });
  });
  it("uses the spot's first-listed buoy in data/spots.json order", () => {
    expect(calibrationFor(misquamicut, cal({ "44097": buoy({ factor: 1.1 }, iso(1)), "44008": buoy({ factor: 0.9 }, iso(1)) }), 6, now)!.buoy).toBe("44097");
  });
  it("never falls through past a first-listed buoy its own held-out test switched off (the spot gets no correction)", () => {
    const next = buoy({ factor: 0.9 }, iso(1));
    expect(calibrationFor(misquamicut, cal({ "44097": buoy({ enabled: false }, iso(1)), "44008": next }), 6, now)).toBeNull();
    // still reporting inside the day, just gated off: the same
    expect(calibrationFor(misquamicut, cal({ "44097": buoy({ enabled: false }, iso(23.9)), "44008": next }), 6, now)).toBeNull();
    // an enabled taper with an unusable factor is still that buoy's verdict, not a reason to borrow the next one
    expect(calibrationFor(misquamicut, cal({ "44097": buoy({ factor: Number.NaN }, iso(1)), "44008": next }), 6, now)).toBeNull();
    // the review's case: Hampton lists 44098 (gated off) before 44013 (on at 1.096), so Hampton gets nothing
    const hampton = SPOTS.find((s) => s.id === "hampton-beach-nh") as Spot;
    expect(hampton.buoys.slice(0, 2)).toEqual(["44098", "44013"]);
    expect(calibrationFor(hampton, cal({ "44098": buoy({ factor: 0.987, enabled: false }, iso(1)), "44013": buoy({ factor: 1.096 }, iso(1)) }), 6, now)).toBeNull();
  });
  it("falls through to the next listed buoy only when the first has no taper at all or has stopped reporting", () => {
    const next = buoy({ factor: 0.9 }, iso(1));
    // stopped reporting: last pair over 24 h old, or none on file (calibrate writes a taper for every buoy, with no `last` when it has no pairs)
    expect(calibrationFor(misquamicut, cal({ "44097": buoy({}, iso(30)), "44008": next }), 6, now)!.buoy).toBe("44008");
    expect(calibrationFor(misquamicut, cal({ "44097": buoy({ enabled: false }, iso(30)), "44008": next }), 6, now)!.buoy).toBe("44008");
    expect(calibrationFor(misquamicut, cal({ "44097": { ...buoy({}), last: undefined }, "44008": next }), 6, now)!.buoy).toBe("44008");
    // no taper at all (entry without one, or no entry)
    expect(calibrationFor(misquamicut, cal({ "44097": buoy(undefined, iso(1)), "44008": next }), 6, now)!.buoy).toBe("44008");
    expect(calibrationFor(misquamicut, cal({ "44008": next }), 6, now)!.buoy).toBe("44008");
    // a later buoy is never consulted when the first decides, even if that later one is also on
    expect(calibrationFor(misquamicut, cal({ "44097": buoy({ factor: 1.3 }, iso(1)), "44008": next }), 6, now)!.factor).toBe(1.3);
  });
  it("is off when disabled, stale, or without a lead", () => {
    expect(calibrationFor(misquamicut, cal({ "44097": buoy({ enabled: false }, iso(1)), "44008": buoy({ enabled: false }, iso(1)) }), 6, now)).toBeNull();
    expect(calibrationFor(misquamicut, cal({ "44097": buoy({}, iso(1)) }, 13), 6, now)).toBeNull();   // file older than 12 h
    expect(calibrationFor(misquamicut, cal({ "44097": buoy({}, iso(1)) }), NaN, now)).toBeNull();
    expect(calibrationFor(misquamicut, cal({ "44097": buoy({}, iso(1)) }))).toBeNull();                // old two-argument call: no lead
    expect(calibrationFor(misquamicut, null, 6, now)).toBeNull();
  });
  it("never applies the retired flat validated ratio", () => {
    const legacy = cal({ "44097": { ...buoy(undefined, iso(1)), validated: true, low_confidence: false, independent_days: 30, ratio_hs: 1.4 } });
    expect(calibrationFor(misquamicut, legacy, 6, now)).toBeNull();
    expect(taperKey(legacy, now)).toBe(`${cycle}|`);
  });
  it("keeps a runaway factor inside 0.6..1.6", () => {
    expect(calibrationFor(misquamicut, cal({ "44097": buoy({ factor: 2 }, iso(1)) }), 0, now)!.applied).toBe(1.6);
    expect(calibrationFor(misquamicut, cal({ "44097": buoy({ factor: 0.1 }, iso(1)) }), 0, now)!.applied).toBe(0.6);
  });
  it("keys every reporting buoy's gate, factor and basis; quiet buoys and stale files drop out", () => {
    const k = taperKey(cal({ "44097": buoy({}, iso(1)), "44008": buoy({ enabled: false }, iso(1)), "44013": buoy({}, iso(30)), "44098": buoy({ basis: "gfs" }, iso(2)), "44090": buoy(undefined, iso(1)) }), now);
    expect(k).toBe(`${cycle}|44008:off,44097:1.2:30:blend,44098:1.2:30:gfs`);
    expect(taperKey(cal({ "44097": buoy({}, iso(1)) }, 13), now)).toBe("");   // file older than 12 h: no correction at all
    expect(taperKey(null, now)).toBe("");
  });
  it("keys a rewritten file with the same factors equal, and a changed one not (object identity in useForecastData)", () => {
    const a = cal({ "44097": buoy({ factor: 1.2 }, iso(1)), "44008": buoy({ enabled: false }, iso(1)) }, 1);
    const b = cal({ "44097": buoy({ factor: 1.2 }, iso(0.2)), "44008": buoy({ enabled: false }, iso(0.2)) }, 0.1);
    expect(taperKey(a, now)).toBe(taperKey(b, now));
    expect(taperKey(a, now)).not.toBe(taperKey(cal({ "44097": buoy({ factor: 1.25 }, iso(1)) }), now));
    expect(taperKey(a, now)).not.toBe(taperKey(cal({ "44097": buoy({ factor: 1.2 }, iso(30)) }), now));   // buoy went quiet
    expect(taperKey(a, now)).not.toBe(taperKey({ ...a, cycle: at(6) }, now));
    expect(taperKey(a, now)).not.toBe(taperKey(cal({ "44097": buoy({ factor: 1.2, basis: "gfs" }, iso(1)), "44008": buoy({ enabled: false }, iso(1)) }), now));
  });
  it("changes the key when a kept file's buoy goes quiet between polls (the page's forecasts memo depends on it)", () => {
    // the review's probe: last pair 23.9 h old at t0, the rewritten file keeps the same `last`; at t0 + 0.2 h it is over 24 h
    const t0 = now, t1 = now + 0.2 * H;
    const kept = cal({ "44097": buoy({ factor: 1.2 }, iso(23.9)) });
    expect(taperKey(kept, t0)).not.toBe(taperKey(kept, t1));
    expect(calibrationFor(misquamicut, kept, 6, t0)!.applied).toBe(1.2);
    expect(calibrationFor(misquamicut, kept, 6, t1)).toBeNull();
    // a first-listed buoy that was gated off going quiet hands the spot to its next buoy: that changes the heights, so the key too
    const handover = cal({ "44097": buoy({ enabled: false }, iso(23.9)), "44008": buoy({ factor: 0.9 }, iso(1)) });
    expect(calibrationFor(misquamicut, handover, 6, t0)).toBeNull();
    expect(calibrationFor(misquamicut, handover, 6, t1)!.buoy).toBe("44008");
    expect(taperKey(handover, t0)).not.toBe(taperKey(handover, t1));
  });
  it("multiplies after the blend: GFS × k × factor ** w (a 'blend' correction at a blended hour)", () => {
    const c = conditionsFor(misquamicut, at(30), [gfs(30)], undefined, null, calOf({ "44097": buoy({ factor: 1.21 }) }), null, { ecmwf: [ec(30, 1)], leadH: 30 });
    expect(c.trains[0].hs).toBeCloseTo(1.5 * 0.75 * 1.1, 12);
    expect(c.calibration).toMatchObject({ buoy: "44097", weight: 0.5 });
  });
});

describe("basis match: a correction multiplies only the kind of heights it was trained and gated on", () => {
  it("basisServed: 'blend' needs the blend this hour, 'gfs' needs GFS-Wave alone, anything else never", () => {
    expect([basisServed("blend", true), basisServed("blend", false), basisServed("gfs", false), basisServed("gfs", true)]).toEqual([true, false, true, false]);
    for (const b of ["mixed", undefined] as const) expect([basisServed(b, true), basisServed(b, false)]).toEqual([false, false]);
  });
  const calB = (basis?: CalibrationTaper["basis"]) => calOf({ "44097": buoy({ factor: 1.2, basis }) });
  const at6 = (basis: CalibrationTaper["basis"] | undefined, ecmwf?: EcmwfSpotRecord[]) =>
    conditionsFor(misquamicut, at(6), [gfs(6)], undefined, null, calB(basis), null, { ecmwf, leadH: 6 });
  const bare = (ecmwf?: EcmwfSpotRecord[]) => conditionsFor(misquamicut, at(6), [gfs(6)], undefined, null, null, null, { ecmwf, leadH: 6 });
  it("applies a 'blend' correction at a blended hour only", () => {
    const on = at6("blend", [ec(6, 1)]);
    expect(on.calibration).toMatchObject({ buoy: "44097", applied: 1.2, basis: "blend" });
    expect(on.trains.map((t) => t.hs)).toEqual(bare([ec(6, 1)]).trains.map((t) => t.hs * 1.2));
    // ECMWF rejected / absent, or no ECMWF value this hour: the heights are GFS-Wave alone, so the blend-trained factor stays off
    for (const [why, rows] of [["no ECMWF", undefined], ["ECMWF null this hour", [ec(6, null)]], ["ECMWF gap", [ec(0, 1), ec(12, 1)]]] as const) {
      const c = at6("blend", rows as EcmwfSpotRecord[] | undefined);
      expect(c.calibration, why).toBeNull();
      expect(c.trains, why).toStrictEqual(bare(rows as EcmwfSpotRecord[] | undefined).trains);
    }
  });
  it("applies a 'gfs' correction at a GFS-Wave-only hour only", () => {
    expect(at6("gfs").calibration).toMatchObject({ buoy: "44097", applied: 1.2, basis: "gfs" });
    expect(at6("gfs").trains.map((t) => t.hs)).toEqual(bare().trains.map((t) => t.hs * 1.2));
    expect(at6("gfs", [ec(6, null)]).calibration).toMatchObject({ applied: 1.2 });   // ECMWF has no value: GFS alone this hour
    const blended = at6("gfs", [ec(6, 1)]);
    expect(blended.calibration).toBeNull();
    expect(blended.trains).toStrictEqual(bare([ec(6, 1)]).trains);   // blended, never multiplied by the GFS-trained factor
  });
  it("never applies a 'mixed' or unlabelled correction", () => {
    for (const b of ["mixed", undefined] as const) for (const rows of [undefined, [ec(6, 1)]]) {
      const c = at6(b, rows);
      expect(c.calibration, `${b}`).toBeNull();
      expect(c.trains).toStrictEqual(bare(rows).trains);
    }
  });
});

describe("acceptEcmwf", () => {
  const es = (c: string, spots: unknown = []) => ({ model: "ECMWF WAM 9 km", cycle: c, generated_at: c, spots }) as EcmwfSpots;
  it("accepts a run within 12 h of the GFS cycle", () => {
    expect(acceptEcmwf(es(cycle), cycle)).not.toBeNull();
    expect(acceptEcmwf(es(at(-12)), cycle)).not.toBeNull();
    expect(acceptEcmwf(es(at(12)), cycle)).not.toBeNull();
  });
  it("rejects a run that is too old, unparseable or malformed", () => {
    expect(acceptEcmwf(es(at(-18)), cycle)).toBeNull();
    expect(acceptEcmwf(es(at(-13)), cycle)).toBeNull();
    expect(acceptEcmwf(es("not a date"), cycle)).toBeNull();
    expect(acceptEcmwf(es(cycle, { id: "x" }), cycle)).toBeNull();
    expect(acceptEcmwf(null, cycle)).toBeNull();
  });
});

describe("forecastFor with the blend and the fading correction", () => {
  // hourly to 12 h, 3-hourly to 24 h, then isolated steps past a gap (as a partly published run)
  const hours = [...Array.from({ length: 13 }, (_, i) => i), 15, 18, 21, 24, 30, 36, 48, 60];
  const spots = SPOTS.filter((s) => ["misquamicut-ri", "nauset-beach-ma", "hampton-beach-nh", "higgins-me"].includes(s.id));
  const rec = (h: number, k: number): Ww3SpotRecord => ({ hour: h, valid_time: at(h), hs: 1.2 + 0.1 * Math.sin(h / 7 + k), tp: 9 + (h % 5), dp: 120 + (3 * h) % 90,
    swell1_hs: 0.9 + 0.05 * Math.cos(h / 5 + k), swell1_tp: 11 + (h % 3), swell1_dp: 100 + (2 * h) % 60, swell2_hs: 0.4, swell2_tp: 7, swell2_dp: 160,
    wind_hs: 0.3 + 0.01 * h, wind_tp: 4, wind_dp: 40 + h, wind_speed: 5 + (h % 4), wind_dir: (200 + 11 * h) % 360 });
  const tide = { id: "t", kind: "R", latest_obs: null, series: [], hilo: Array.from({ length: 12 }, (_, i) => ({ t: at(-6 + i * 6.2), v: i % 2 ? 1.1 : 0.1, type: (i % 2 ? "H" : "L") as "H" | "L" })) };
  const data = (extra: Partial<ForecastData> = {}): ForecastData => ({
    ww3: { index: { cycle, steps: hours.map((h) => ({ hour: h, valid_time: at(h), file: "" })) }, spots: { cycle, spots: spots.map((s, k) => ({ id: s.id, name: s.name, series: hours.map((h) => rec(h, k)) })) } },
    hrrr: { index: { cycle, steps: [] }, spots: { cycle, spots: spots.map((s) => ({ id: s.id, series: Array.from({ length: 18 }, (_, h) => ({ hour: h, valid_time: at(h), speed_ms: 3 + (h % 6), dir_from_deg: (270 + 17 * h) % 360, gust_ms: 8 })) })) } },
    tides: Object.fromEntries(spots.map((s) => [s.tide.station_id, tide])),
    // what calibrate.py writes when no held-out test passed: diagnostics only, every taper switched off
    cal: calOf({ "44097": buoy({ enabled: false }), "44008": buoy({ enabled: false }), "44013": buoy({ enabled: false }), "44098": buoy({ enabled: false }) }),
    bathy: bathyJson, ...extra,
  }) as unknown as ForecastData;
  const ecmwf = (): EcmwfSpots => ({ model: "ECMWF WAM 9 km", cycle, generated_at: cycle,
    spots: spots.map((s, k) => ({ id: s.id, series: Array.from({ length: 41 }, (_, h) => ec(h, 1 + 0.2 * Math.cos(h / 9 + k))).reverse() })) });
  // today's forecastFor, written out from the unchanged primitives: no blend, and no correction ever applied
  const today = (spot: Spot, d: ForecastData): ForecastPoint[] => {
    const w = d.ww3!.spots.spots.find((s) => s.id === spot.id)?.series, hr = d.hrrr?.spots.spots.find((s) => s.id === spot.id)?.series;
    const td = d.tides[spot.tide.station_id] ?? null, bathy = d.bathy.spots[spot.id] ?? null, steps = d.ww3!.index.steps, out: ForecastPoint[] = [];
    for (let t = Date.parse(steps[0].valid_time); t <= Date.parse(steps.at(-1)!.valid_time); t += H) {
      const iso = new Date(t).toISOString(), r = waveAt(w, iso), trains = trainsFrom(r);
      const cond: Conditions = { wave_status: r && (r.hs === 0 || trains.length > 0) ? "available" : "missing", trains, wind: windFrom(atTime(hr, iso, 45), r), tide: tideAt(td, iso), calibration: null,
        bathy: bathy ? { slope_tan: bathy.slope_tan, quality: bathy.quality, has_bar: bathy.has_bar } : null };
      if (cond.wave_status === "missing") continue;
      out.push({ hour: (t - Date.parse(d.ww3!.index.cycle)) / H, valid_time: iso, cond, result: scoreSpot(spot, cond) });
    }
    return out;
  };

  it("is IDENTICAL to today when ECMWF is absent and no correction is enabled", () => {
    // last case: an enabled correction computed for another GFS cycle must not apply either
    const otherCycle = calOf({ "44097": buoy(), "44008": buoy(), "44013": buoy(), "44098": buoy(), "44007": buoy() }, undefined, at(-6));
    for (const spot of spots) for (const d of [data(), data({ ecmwf: null }), data({ ecmwf: undefined }), data({ cal: null }), data({ cal: otherCycle })]) {
      const got = forecastFor(spot, d), want = today(spot, d);
      expect(got.length).toBeGreaterThan(20);
      expect(got).toStrictEqual(want);
      expect(JSON.stringify(got)).toBe(JSON.stringify(want));
    }
  });
  it("blends every hour ECMWF covers, exactly as waveAt over the whole series would", () => {
    const d = data({ ecmwf: ecmwf() });
    for (const spot of spots) {
      const series = d.ecmwf!.spots.find((s) => s.id === spot.id)!.series, w = d.ww3!.spots.spots.find((s) => s.id === spot.id)!.series;
      for (const p of forecastFor(spot, d)) {
        const k = blendFactor(waveAt(w, p.valid_time)?.hs, waveAt(series, p.valid_time)?.hs);
        expect(p.cond.blend, p.valid_time).toEqual(k === null ? null : { gfs_hs: waveAt(w, p.valid_time)!.hs, ecmwf_hs: waveAt(series, p.valid_time)!.hs, factor: k });
        expect(p.cond.blend === null, p.valid_time).toBe(p.hour > 40);   // ECMWF here ends at 40 h
      }
    }
  });
  it("fades an enabled correction with lead from the GFS cycle, only for the served cycle", () => {
    const cal = calOf({ "44097": buoy({ factor: 1.2, basis: "gfs" }) });   // GFS-Wave alone here, so a GFS-trained correction
    const pts = forecastFor(misquamicut, data({ cal }));
    const w = (h: number) => pts.find((p) => p.hour === h)!.cond.calibration!;
    expect([w(6).weight, w(24).weight, w(30).weight, w(48).weight, w(60).weight]).toEqual([1, 2 / 3, 0.5, 0, 0]);
    expect(w(6).applied).toBe(1.2); expect(w(48).applied).toBe(1);
    expect(forecastFor(misquamicut, data({ cal: { ...cal, cycle: at(-6) } })).every((p) => p.cond.calibration === null)).toBe(true);
  });
  // ECMWF only to 12 h, so hours 13..36 are GFS-Wave alone with the correction still fading in
  const ecmwfTo = (last: number, c = cycle): EcmwfSpots => { const e = ecmwf(); return { ...e, cycle: c, spots: e.spots.map((s) => ({ ...s, series: s.series.filter((r) => r.hour <= last) })) }; };
  const withBasis = (basis: CalibrationTaper["basis"] | undefined, extra: Partial<ForecastData> = {}) =>
    forecastFor(misquamicut, data({ cal: calOf({ "44097": buoy({ factor: 1.2, basis }) }), ...extra }));
  it("serves ECMWF only within 12 h of the GFS cycle (the shared rule), itself as well as in useForecastData", () => {
    expect(forecastFor(misquamicut, data({ ecmwf: ecmwfTo(40, at(-18)) }))).toStrictEqual(today(misquamicut, data()));
    expect(forecastFor(misquamicut, data({ ecmwf: ecmwfTo(40, at(13)) }))).toStrictEqual(today(misquamicut, data()));
    expect(usesEcmwf(forecastFor(misquamicut, data({ ecmwf: ecmwfTo(40, at(-18)) })))).toBe(false);
    expect(usesEcmwf(forecastFor(misquamicut, data({ ecmwf: ecmwfTo(40, at(-12)) })))).toBe(true);   // the 12 h edge is served
    expect(usesEcmwf(forecastFor(misquamicut, data()))).toBe(false);
  });
  it("applies a 'blend' correction exactly at the blended hours and a 'gfs' one exactly at the GFS-only hours", () => {
    const blend = withBasis("blend", { ecmwf: ecmwfTo(12) }), gfsB = withBasis("gfs", { ecmwf: ecmwfTo(12) }), none = forecastFor(misquamicut, data({ ecmwf: ecmwfTo(12) }));
    expect(blend.some((p) => p.cond.blend) && blend.some((p) => p.cond.blend === null && p.hour < 48)).toBe(true);
    blend.forEach((p, i) => {
      expect(p.cond.calibration !== null, `blend ${p.hour}`).toBe(p.cond.blend != null);
      expect(gfsB[i].cond.calibration !== null, `gfs ${p.hour}`).toBe(p.cond.blend == null);
      const a = p.cond.calibration?.applied ?? 1, b = gfsB[i].cond.calibration?.applied ?? 1;
      p.cond.trains.forEach((t, j) => { expect(t.hs).toBeCloseTo(none[i].cond.trains[j].hs * a, 12); expect(gfsB[i].cond.trains[j].hs).toBeCloseTo(none[i].cond.trains[j].hs * b, 12); });
    });
    expect(correctionBuoys(blend)).toEqual(["44097"]); expect(correctionBuoys(gfsB)).toEqual(["44097"]);
  });
  it("keeps a blend-trained correction off GFS-only heights when the ECMWF run is rejected (the review's case)", () => {
    for (const ecmwf of [ecmwfTo(40, at(-18)), null]) {
      const pts = withBasis("blend", { ecmwf });
      expect(pts.every((p) => p.cond.calibration === null && !("blend" in p.cond))).toBe(true);
      expect(pts).toStrictEqual(today(misquamicut, data()));
      expect(correctionBuoys(pts)).toEqual([]);   // so the disclosure reads Off
    }
    // the same run trained on GFS alone does apply to it
    expect(correctionBuoys(withBasis("gfs", { ecmwf: ecmwfTo(40, at(-18)) }))).toEqual(["44097"]);
    // 'mixed' never
    expect(correctionBuoys(withBasis("mixed"))).toEqual([]); expect(correctionBuoys(withBasis("mixed", { ecmwf: ecmwfTo(40) }))).toEqual([]);
  });
  it("judges buoy liveness at the poll clock (checkedAt): heights and the disclosure drop a buoy that went quiet together", () => {
    const t0 = Date.now(), t1 = t0 + 0.2 * H;
    const cal = calOf({ "44097": buoy({ factor: 1.2, basis: "gfs" }, new Date(t0 - 23.9 * H).toISOString()) }, new Date(t0 - H).toISOString());
    const p0 = forecastFor(misquamicut, data({ cal, checkedAt: t0 })), p1 = forecastFor(misquamicut, data({ cal, checkedAt: t1 }));
    expect(correctionBuoys(p0)).toEqual(["44097"]); expect(p0.find((p) => p.hour === 6)!.cond.calibration!.applied).toBe(1.2);
    expect(correctionBuoys(p1)).toEqual([]); expect(p1).toStrictEqual(today(misquamicut, data()));
    // and the memo key the page lists in its deps changes between those two polls, though the calibration object is the same
    expect(taperKey(cal, t0)).not.toBe(taperKey(cal, t1));
  });
  it("counts only buoys whose correction the heights carry (weight > 0)", () => {
    const pts = withBasis("gfs");
    expect(correctionBuoys(pts)).toEqual(["44097"]);
    expect(correctionBuoys(pts.filter((p) => p.hour >= 48))).toEqual([]);   // faded out: present in cond, but carried nowhere
    expect(correctionBuoys([])).toEqual([]);
  });
});
