// The live buoy pass (lib/liveBuoys/fetch.ts) when a host stops answering: a dead source costs one timeout, not one per round
// of stations, and the whole pass answers by its deadline with every station accounted for.
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildLiveBuoys } from "./fetch";
import { STATIONS } from "./stations";

/** A request that never answers: it fails only when its signal aborts, as a real stalled connection does. */
const hang = (init?: RequestInit) => new Promise<Response>((_, reject) => {
  const s = init?.signal;
  if (!s) return;
  if (s.aborted) reject(s.reason); else s.addEventListener("abort", () => reject(s.reason), { once: true });
});

afterEach(() => { vi.unstubAllGlobals(); });

describe("buildLiveBuoys", () => {
  it("skips a source after it times out twice, instead of waiting on it for every station", async () => {
    vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
      if (url.includes("cdip")) return hang(init);
      if (url.includes("neracoos")) return Promise.resolve(new Response("Your query produced no matching results.", { status: 404 }));
      return Promise.resolve(new Response("", { status: 404 }));
    }));
    const cdip = STATIONS.filter((s) => s.source === "cdip").length;
    const data = await buildLiveBuoys({ timeoutMs: 80, deadlineMs: 5_000 });
    expect(data.stations).toHaveLength(STATIONS.length);
    // without the trip every CDIP station would ask (and wait); with it, at most the ones already in flight did
    expect(data.sources.cdip.requests).toBeLessThan(cdip);
    expect(data.sources.cdip.failed).toBe(cdip);
    const reasons = data.stations.filter((s) => s.source === "cdip").map((s) => (s.notes ?? []).join(" "));
    expect(reasons.every((r) => /timeout after 0\.08 s|stopped answering/.test(r))).toBe(true);
    expect(reasons.some((r) => /stopped answering/.test(r))).toBe(true);
  });

  it("answers by its deadline when every host hangs, every station offline with the reason", async () => {
    vi.stubGlobal("fetch", vi.fn((_url: string, init?: RequestInit) => hang(init)));
    const t0 = Date.now();
    const data = await buildLiveBuoys({ timeoutMs: 10_000, deadlineMs: 150 });
    expect(Date.now() - t0).toBeLessThan(2_000);
    expect(data.stations).toHaveLength(STATIONS.length);
    expect(data.stations.every((s) => s.status === "offline")).toBe(true);
    expect(data.stations.every((s) => /ran out of time/.test((s.notes ?? []).join(" ")))).toBe(true);
  });
});
