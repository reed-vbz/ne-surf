import { describe, expect, it, vi } from "vitest";
import type { VerifiedSubject } from "./identity";
import { rideService } from "./ride.server";
import { minimumRideMs } from "./rider";
import catalog from "./ride-trails.json";

vi.mock("server-only", () => ({}));

const member = "2e8367f0-00dc-45dd-9116-7e4d8639c612";
const subject = "a".repeat(64) as VerifiedSubject;
const mountain = "cannon-mountain-nh";
const course = "32fpqo"; // Avalanche
const limit = minimumRideMs(catalog[mountain][course]);
const requestFor = (timeMs: number) => ({
  action: "finish",
  mountain,
  result: {
    course,
    sport: "ski",
    mode: "explore",
    timeMs,
    gates: 0,
    hits: 0,
    points: 0,
    medals: 0,
  },
});
const profile = { member, name: "Test skier", revision: 1, outfit: null, trails: 1, bests: [] };

describe("Alpine Ride finish validation", () => {
  it("accepts a fast tuck at the simulation limit and stores only a game result for this member", async () => {
    const request = vi.fn().mockResolvedValue(profile);
    for (const time of [limit, 24000]) {
      const payload = requestFor(time);
      await expect(rideService({ request }, subject, payload, member)).resolves.toEqual(profile);
      expect(request).toHaveBeenLastCalledWith(subject, "ride-finish", {
        mountain,
        expected_actor: member,
        result: payload.result,
      });
    }
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("rejects impossible times, real-world metrics and missing profile bindings before a write", async () => {
    const request = vi.fn();
    const payload = requestFor(limit);
    await expect(rideService({ request }, subject, requestFor(limit - 1), member)).rejects.toMatchObject({
      status: 400,
    });
    await expect(rideService({ request }, subject, payload, null)).rejects.toMatchObject({ status: 412 });
    await expect(
      rideService({ request }, subject, { ...payload, result: { ...payload.result, speed_mps: 29 } }, member),
    ).rejects.toMatchObject({ status: 400 });
    expect(request).not.toHaveBeenCalled();
  });
});
