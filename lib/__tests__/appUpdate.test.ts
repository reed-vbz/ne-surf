// Auto-update (lib/appUpdate.ts): when an open copy of the app moves itself onto a new deploy, and when it must not.
import { describe, expect, it } from "vitest";
import { GUARD_MS, IDLE_MS, isChunkError, parseVersion, updateAction, type UpdateMoment } from "../appUpdate";

const NOW = Date.parse("2026-10-16T20:00:00Z");
const act = (served: string | null, moment: UpdateMoment, idleMs = 0, guard: { to: string; at: number } | null = null) =>
  updateAction({ running: "a1b2c3d-old", served, moment, idleMs, guard, now: NOW });

describe("updateAction", () => {
  it("does nothing while the server runs this build, or can't say", () => {
    for (const m of ["wake", "hidden", "chunk", "poll"] as const) {
      expect(act("a1b2c3d-old", m)).toBe("none");
      expect(act(null, m)).toBe("none");
    }
  });
  it("reloads onto a new build when nobody is mid-use: just woken, just hidden, or a part of the page failed to load", () => {
    expect(act("e4f5a6b-new", "wake")).toBe("reload");
    expect(act("e4f5a6b-new", "hidden")).toBe("reload");
    expect(act("e4f5a6b-new", "chunk")).toBe("reload");
  });
  it("never reloads under a viewer who is using the page; a screen left alone for ten minutes updates", () => {
    expect(act("e4f5a6b-new", "poll", 30_000)).toBe("wait");
    expect(act("e4f5a6b-new", "poll", IDLE_MS - 1)).toBe("wait");
    expect(act("e4f5a6b-new", "poll", IDLE_MS)).toBe("reload");
  });
  it("reloads once per new build: a reload that still brings the old page doesn't loop", () => {
    expect(act("e4f5a6b-new", "wake", 0, { to: "e4f5a6b-new", at: NOW - 60_000 })).toBe("none");
    expect(act("e4f5a6b-new", "wake", 0, { to: "e4f5a6b-new", at: NOW - GUARD_MS })).toBe("reload");   // tries again later
    expect(act("f7a8b9c-newer", "wake", 0, { to: "e4f5a6b-new", at: NOW - 60_000 })).toBe("reload");   // another deploy since
  });
});

describe("parseVersion", () => {
  it("reads the build, and nothing from an error page or a captive portal", () => {
    expect(parseVersion({ build: "e4f5a6b-mgt1x2" })).toBe("e4f5a6b-mgt1x2");
    expect(parseVersion({ build: "" })).toBeNull();
    expect(parseVersion({ build: 5 })).toBeNull();
    expect(parseVersion({})).toBeNull();
    expect(parseVersion("<html>Sign in to the Wi-Fi</html>")).toBeNull();
    expect(parseVersion(null)).toBeNull();
  });
});

describe("isChunkError", () => {
  it("knows a missing piece of the old build in every browser's words", () => {
    const named = new Error("Loading chunk 123 failed."); named.name = "ChunkLoadError";
    expect(isChunkError(named)).toBe(true);
    expect(isChunkError(new Error("Failed to load chunk /_next/static/chunks/0f3a.js from module 4471"))).toBe(true);
    expect(isChunkError(new TypeError("Failed to fetch dynamically imported module: https://x.test/_next/static/chunks/a.js"))).toBe(true);
    expect(isChunkError(new TypeError("Importing a module script failed."))).toBe(true);
    expect(isChunkError(new TypeError("Cannot read properties of undefined (reading 'x')"))).toBe(false);
    expect(isChunkError(undefined)).toBe(false);
  });
});
