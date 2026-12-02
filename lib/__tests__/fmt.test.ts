import { describe, expect, it } from "vitest";
import { compass, hourNumberWord, M_TO_FT } from "../fmt";
import { freshImage } from "../webcams";
import { timeoutSignal } from "../abort";

describe("fmt helpers", () => {
  it("wraps negative and >= 360 bearings in compass()", () => {
    expect(compass(0)).toBe("N");
    expect(compass(360)).toBe("N");
    expect(compass(-10)).toBe("N");
    expect(compass(-45)).toBe("NW");
    expect(compass(-90)).toBe("W");
    expect(compass(450)).toBe("E");
  });

  it("formats hour numbers including midnight, noon, and wrapped values", () => {
    expect(hourNumberWord(0)).toBe("midnight");
    expect(hourNumberWord(12)).toBe("noon");
    expect(hourNumberWord(5)).toBe("5 AM");
    expect(hourNumberWord(17)).toBe("5 PM");
    expect(hourNumberWord(24)).toBe("midnight");
  });

  it("exports canonical M_TO_FT", () => {
    expect(M_TO_FT).toBeCloseTo(3.28084, 5);
  });
});

describe("freshImage & timeoutSignal guards", () => {
  it("appends cache-busting query param to valid URLs and returns malformed URLs unchanged", () => {
    expect(freshImage("https://example.com/cam.jpg", 120_000, 60)).toBe("https://example.com/cam.jpg?nesurf=2");
    expect(freshImage("not a valid url", 120_000, 60)).toBe("not a valid url");
  });

  it("aborts immediately when parent signal is already aborted or aborts later", () => {
    const parent = new AbortController();
    const sig = timeoutSignal(60_000, parent.signal);
    expect(sig.aborted).toBe(false);
    parent.abort("cancelled");
    expect(sig.aborted).toBe(true);
    expect(sig.reason).toBe("cancelled");
  });
});
