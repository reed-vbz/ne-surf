// The motion-matched loop's pure parts (lib/radarMotion.ts): the fade keeps coverage constant, and a bounds shift moves the
// frame by whole image pixels, exactly, in the Mercator rows it was sampled in.
import { describe, expect, it } from "vitest";
import { fadeOpacities, shiftBounds } from "../radarMotion";

describe("fadeOpacities", () => {
  it("keeps the combined coverage at the layer opacity through the fade", () => {
    const o = 0.86;
    for (const f of [0, 0.25, 0.5, 0.75, 1]) {
      const [a, b] = fadeOpacities(f, o);
      expect(1 - (1 - a) * (1 - b)).toBeCloseTo(o, 6);
    }
    expect(fadeOpacities(0, o)).toEqual([o, 0]);
    expect(fadeOpacities(1, o)[1]).toBeCloseTo(o, 6);
  });
});

describe("shiftBounds", () => {
  const b: [number, number, number, number] = [-81, 36, -60, 49.5];
  const w = 2100, h = 1845;
  it("moves east by whole pixels in longitude and leaves the latitudes alone", () => {
    const s = shiftBounds(b, w, h, 10, 0);
    expect(s[0]).toBeCloseTo(-81 + (10 * 21) / 2100, 9);
    expect(s[2]).toBeCloseTo(-60 + (10 * 21) / 2100, 9);
    expect(s[1]).toBe(36); expect(s[3]).toBe(49.5);
  });
  it("moving down by the image height puts the top edge where the bottom edge was (an exact Mercator row shift)", () => {
    const s = shiftBounds(b, w, h, 0, h);
    expect(s[3]).toBeCloseTo(36, 6);
    expect(s[1]).toBeLessThan(36);
    const back = shiftBounds(s, w, h, 0, -h);
    expect(back[1]).toBeCloseTo(36, 6); expect(back[3]).toBeCloseTo(49.5, 6);
  });
  it("is the same object for a zero shift", () => {
    expect(shiftBounds(b, w, h, 0, 0)).toBe(b);
  });
});
