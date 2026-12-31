import { afterEach, describe, expect, it, vi } from "vitest";
import { addPosition, asRecording, clockText, newSession, sessionLimit, summarize, type LocationSample } from "./skiSession";
import { maxSamples } from "./telemetry";
import { watchSkiing } from "../platform/skiDevice";

const noon = Date.parse("2026-12-21T17:00:00Z");
const sample = (i: number, coords: Partial<LocationSample["coords"]> = {}, timestamp = noon + i * 1000): LocationSample => ({
  timestamp,
  coords: { latitude: 44 + 12 * i / 111195, longitude: -71.7, altitude: 1100 - i * 2,
    accuracy: 4, altitudeAccuracy: 6, ...coords },
});
const now = noon + 1800000;

describe("personal ski recorder", () => {
  it("measures two descents without crediting the lift, including an explicit pause shorter than the gap threshold", () => {
    const log = newSession("snowboard");
    for (let i = 0; i < 22; i++) {
      const fix = sample(i, { altitude: 1100 - 2 * (i % 11) });
      expect(addPosition(log, fix, i === 11, fix.timestamp)).toBe("accepted");
    }
    expect(log.elapsedMs).toBe(20000);
    expect(asRecording(log)).toMatchObject({ share: false, sport: "snowboard", humanPowered: false });
    expect(asRecording(log).tracks.map(t => t.length)).toEqual([11, 11]);
    expect(summarize(log, now)).toMatchObject({ runs: 2, descent: 40, uphill: 0 });
    expect(summarize(log, now)?.speed).toBeCloseTo(12, 2);
    expect(clockText(log.elapsedMs)).toBe("00:00:20");
    expect(clockText(43200000)).toBe("12:00:00");
  });
  it("ignores weak, invalid, stale and duplicate samples, clamps clock skew and breaks at a GPS outage", () => {
    const log = newSession("ski");
    for (const accuracy of [31, Infinity, NaN, 0, -1]) expect(addPosition(log, sample(0, { accuracy }), false, noon)).toBe("weak");
    for (const altitude of [null, -1000, 9100, NaN]) expect(addPosition(log, sample(0, { altitude }), false, noon)).toBe("height");
    expect(addPosition(log, sample(0, { altitudeAccuracy: 99 }), false, noon)).toBe("height");
    expect(addPosition(log, sample(0, { longitude: 190 }), false, noon)).toBe("weak");
    for (const i of [-11, 2]) expect(addPosition(log, sample(i), false, noon)).toBe("stale");
    expect(addPosition(log, sample(0, {}, noon + 150), false, noon)).toBe("accepted");
    expect(log.samples[0].fix[0]).toBe(noon);
    expect(addPosition(log, sample(0), false, noon)).toBe("stale");
    expect(addPosition(log, sample(16), false, noon + 16000)).toBe("accepted");
    expect(log.samples).toHaveLength(2);
    expect(log.sections).toBe(2);
    expect(log.elapsedMs).toBe(0);
    expect(summarize(log, now)).toBeNull();
    log.sealed = true;
    expect(addPosition(log, sample(17), false, noon + 17000)).toBe("stale");
  });
  it("can count vert without awarding a speed, and rejects GPS jitter while standing still", () => {
    const ski = newSession("ski"), still = newSession("ski");
    for (let i = 0; i <= 20; i++) {
      addPosition(ski, sample(i, { accuracy: 12 }), false, noon + i * 1000);
      addPosition(still, sample(i, { latitude: 44 + (i % 2) * .00006 }), false, noon + i * 1000);
    }
    expect(summarize(ski, now)).toEqual({ runs: 1, descent: 40, uphill: 0, speed: 0 });
    expect(summarize(still, now)).toBeNull();
  });
  it("only credits a plausible human-powered climb on a touring outing", () => {
    for (const kind of ["touring", "ski"] as const) {
      const log = newSession(kind);
      for (let i = 0; i <= 60; i++) {
        addPosition(log, sample(i, { latitude: 44 + i * .000015, altitude: 1000 + i / 2 }), false, noon + i * 1000);
      }
      if (kind === "touring") {
        expect(asRecording(log).humanPowered).toBe(true);
        expect(summarize(log, now)).toEqual({ runs: 0, uphill: 30, descent: 0, speed: 0 });
      } else expect(summarize(log, now)).toBeNull();
    }
  });
  it("fits a full 12-hour ski day in one upload and separates the descents from the chair rides", () => {
    const log = newSession("ski");
    const start = Date.parse("2026-01-10T12:00:00Z");
    // A 2.4 km descent in 4 min, an 8 min lift ride, repeated at 1 Hz.
    for (let i = 0; i < maxSamples; i++) {
      const t = i % 720, down = t <= 240 ? t : (720 - t) / 2;
      const fix = sample(i, {
        latitude: 44.1568156 + 10 * down / 111195,
        longitude: -71.6973191,
        altitude: 1244.62 - 2 * down,
      }, start + i * 1000);
      if (addPosition(log, fix, false, fix.timestamp) !== "accepted") throw Error("Rejected fix " + i);
    }
    const score = summarize(log, start + 43200000);
    expect(score?.runs).toBe(60);
    expect(score?.descent).toBeCloseTo(60 * 480, 4);
    expect(score?.uphill).toBe(0);
    expect(score?.speed).toBeCloseTo(10, 1);
    expect(JSON.stringify({ action: "import", recording: asRecording(log) }).length).toBeLessThan(3 * 1024 * 1024);
  });
  it("stops before crossing an Eastern day, exceeding upload limits or opening a 251st section", () => {
    const log = newSession("ski");
    addPosition(log, sample(0), false, noon);
    expect(sessionLimit(log, noon + 43200000)).toMatch(/12-hour/);
    const midnight = Date.parse("2026-12-22T05:00:00Z");
    const evening = newSession("ski");
    addPosition(evening, sample(0, {}, midnight - 5000), false, midnight - 5000);
    expect(sessionLimit(evening, midnight - 1)).toBe("");
    expect(sessionLimit(evening, midnight)).toMatch(/Eastern/);
    log.sections = 249;
    expect(addPosition(log, sample(1), true, noon + 1000)).toBe("accepted");
    expect(addPosition(log, sample(2), false, noon + 2000)).toBe("accepted");
    expect(addPosition(log, sample(3), true, noon + 3000)).toBe("limit");
    log.samples.length = maxSamples;
    expect(sessionLimit(log, now)).toMatch(/43,200-point/);
  });
});

describe("foreground location", () => {
  afterEach(() => vi.unstubAllGlobals());
  function setup() {
    const geo = { watchPosition: vi.fn(() => 9) as ReturnType<typeof vi.fn>, clearWatch: vi.fn() };
    const doc = Object.assign(new EventTarget(), { hidden: false });
    const device = Object.assign(new EventTarget(), { isSecureContext: true });
    const sentinel = Object.assign(new EventTarget(), { released: false, release: vi.fn(async () => {}) });
    vi.stubGlobal("document", doc);
    vi.stubGlobal("window", device);
    vi.stubGlobal("navigator", { geolocation: geo, wakeLock: { request: vi.fn(async () => sentinel) } });
    const listener = { sample: vi.fn(), pause: vi.fn(), weak: vi.fn(), screen: vi.fn() };
    return { geo, doc, device, sentinel, listener };
  }
  it("does not start on an insecure or hidden page", () => {
    const { geo, doc, device, listener } = setup();
    device.isSecureContext = false;
    expect(() => watchSkiing(listener)).toThrow(/HTTPS/);
    device.isSecureContext = true;
    doc.hidden = true;
    expect(() => watchSkiing(listener)).toThrow(/Open/);
    expect(geo.watchPosition).not.toHaveBeenCalled();
  });
  it("takes one watch, honors permission denial and page hide, and drops late callbacks after cleanup", async () => {
    const { geo, doc, device, listener, sentinel } = setup();
    const stop = watchSkiing(listener);
    await Promise.resolve();
    const [next, fail, settings] = geo.watchPosition.mock.calls[0];
    expect(settings).toMatchObject({ enableHighAccuracy: true, maximumAge: 0 });
    expect(listener.screen).toHaveBeenCalledWith(true);
    next(sample(1));
    fail({ code: 2 });
    expect(listener.weak).toHaveBeenCalledOnce();
    fail({ code: 1 });
    doc.hidden = true;
    doc.dispatchEvent(new Event("visibilitychange"));
    device.dispatchEvent(new Event("pagehide"));
    expect(listener.pause).toHaveBeenCalledTimes(3);
    stop();
    stop();
    next(sample(2));
    fail({ code: 1 });
    doc.dispatchEvent(new Event("visibilitychange"));
    expect(geo.clearWatch).toHaveBeenCalledWith(9);
    expect(geo.clearWatch).toHaveBeenCalledOnce();
    expect(sentinel.release).toHaveBeenCalledOnce();
    expect(listener.sample).toHaveBeenCalledOnce();
    expect(listener.pause).toHaveBeenCalledTimes(3);
  });
  it("releases a late wake lock even when the user cancels immediately", async () => {
    const { sentinel, listener } = setup();
    watchSkiing(listener)();
    await Promise.resolve();
    expect(sentinel.release).toHaveBeenCalledOnce();
    expect(listener.screen).not.toHaveBeenCalled();
  });
});
