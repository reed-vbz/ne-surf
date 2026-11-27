// lib/cache.ts loadJson: the minute poll re-reads every file; an unchanged file (same ETag) must come back as the object parsed
// last time, without parsing its body again, and a changed one must be parsed.
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.resetModules(); });

function server(tags: string[]) {
  let n = 0;
  const json = vi.fn(async () => ({ read: n }));
  const cancel = vi.fn(async () => {});
  const fetcher = vi.fn(async () => { const tag = tags[Math.min(n, tags.length - 1)]; n++; return { ok: true, headers: new Headers({ etag: tag }), json, body: { cancel } }; });
  vi.stubGlobal("fetch", fetcher);
  return { json, cancel, fetcher };
}

describe("loadJson", () => {
  it("returns the last parsed object for an unchanged file, without parsing it again", async () => {
    const { json, cancel, fetcher } = server(['"v1"', '"v1"']);
    const { loadJson } = await import("../cache");
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-10-15T12:00:00Z"));
    const a = await loadJson("/cache/probe.json");
    vi.setSystemTime(new Date("2026-10-15T12:01:01Z"));   // past the 60 s memo: a real second request
    const b = await loadJson("/cache/probe.json");
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(b).toBe(a);
    expect(json).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("parses a file again when its ETag changes", async () => {
    const { json } = server(['"v1"', '"v2"']);
    const { loadJson } = await import("../cache");
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-10-15T12:00:00Z"));
    const a = await loadJson("/cache/probe.json");
    vi.setSystemTime(new Date("2026-10-15T12:01:01Z"));
    const b = await loadJson("/cache/probe.json");
    expect(json).toHaveBeenCalledTimes(2);
    expect(b).not.toBe(a);
  });

  it("never keeps a step file parsed (remember = false)", async () => {
    const { json } = server(['"v1"', '"v1"']);
    const { loadWw3Step } = await import("../cache");
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-10-15T12:00:00Z"));
    await loadWw3Step("steps/f003.json", "/cache");
    vi.setSystemTime(new Date("2026-10-15T12:01:01Z"));
    await loadWw3Step("steps/f003.json", "/cache");
    expect(json).toHaveBeenCalledTimes(2);
  });
});
