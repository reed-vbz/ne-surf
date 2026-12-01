import { describe, expect, it } from "vitest";
import spotsJson from "@/data/spots.json";
import { SpotsFileSchema } from "../spotSchema";
import { SPOTS } from "../spots";

describe("data/spots.json", () => {
  it("matches the spot schema (the browser trusts it without checking)", () => {
    const parsed = SpotsFileSchema.safeParse(spotsJson);
    expect(parsed.success, parsed.success ? "" : JSON.stringify(parsed.error.issues.slice(0, 3))).toBe(true);
  });
  it("SPOTS is the file's spot list", () => {
    expect(SPOTS.length).toBe((spotsJson as { spots: unknown[] }).spots.length);
    expect(new Set(SPOTS.map((s) => s.id)).size).toBe(SPOTS.length);
  });
});
