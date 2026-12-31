import { afterEach, describe, expect, it, vi } from "vitest";
import { platform } from "../platform";
import { forecastDestination } from "../forecastLink";
import { appWindow, currentWay, firstVisitWay } from "@/components/app/installState";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function storage() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
  };
}

describe("platform storage", () => {
  it("does not access browser state during server rendering", () => {
    expect(platform.preferences.get("ne-surf-stars")).toBeUndefined();
    expect(platform.session.set("ne-surf-reload", "build")).toBe(false);
  });
  it("keeps existing preferences separate from per-tab reload guards", () => {
    const localStorage = storage(), sessionStorage = storage();
    localStorage.setItem("ne-surf-units", "m");
    vi.stubGlobal("window", { localStorage, sessionStorage });
    expect(platform.preferences.get("ne-surf-units")).toBe("m");
    expect(platform.preferences.get("ne-surf-palette")).toBeNull();
    expect(platform.preferences.set("ne-surf-stars", '["rye-rocks-nh"]')).toBe(true);
    expect(localStorage.getItem("ne-surf-stars")).toBe('["rye-rocks-nh"]');
    expect(platform.session.set("ne-surf-reload", "build")).toBe(true);
    expect(localStorage.getItem("ne-surf-reload")).toBeNull();
    expect(platform.session.get("ne-surf-reload")).toBe("build");
    expect(platform.session.remove("ne-surf-reload")).toBe(true);
    expect(platform.session.get("ne-surf-reload")).toBeNull();
  });
  it("handles blocked storage and a full quota without claiming a successful write", () => {
    vi.stubGlobal("window", {
      get localStorage() { throw new Error("blocked"); },
      sessionStorage: { setItem() { throw new Error("full"); } },
    });
    expect(platform.preferences.get("ne-surf-onboarded")).toBeUndefined();
    expect(platform.preferences.set("ne-surf-stars", "[]")).toBe(false);
    expect(platform.preferences.remove("noreaster-pending-forecast")).toBe(false);
    expect(platform.session.set("ne-surf-reload", "build")).toBe(false);
  });
  it("filters unrelated cross-tab changes and cleans up subscriptions", () => {
    const win = new EventTarget();
    vi.stubGlobal("window", win);
    const notify = vi.fn();
    const stop = platform.preferences.onExternalChange("ne-account-change", notify);
    const change = (key: string | null) => win.dispatchEvent(Object.assign(new Event("storage"), { key }));
    change("ne-surf-theme");
    expect(notify).not.toHaveBeenCalled();
    change("ne-account-change");
    change(null);
    stop();
    change("ne-account-change");
    expect(notify).toHaveBeenCalledTimes(2);
  });
});

describe("public forecast links and phone actions", () => {
  it("keeps Storm Mode, the place and the selected hour without forwarding private fields", () => {
    const url = new URL("https://example.org/?storm=1&place=cannon-mountain-nh&at=1700000000000&token=private#join=private");
    expect(forecastDestination(url)).toBe("/?place=cannon-mountain-nh&at=1700000000000&storm=1");
  });
  it("shares only public map state", async () => {
    const share = vi.fn();
    vi.stubGlobal("window", { location: { href: "https://example.org/?map=1&face=snow&m=cannon-mountain-nh&account=1#join=private" } });
    vi.stubGlobal("navigator", { share });
    expect(await platform.shareForecast("New snow")).toBe("shared");
    expect(share).toHaveBeenCalledWith({ title: "New snow", url: "https://example.org/?map=1&face=snow&m=cannon-mountain-nh" });
  });
  it("shares a clean personal signup link without granting access to the sender’s Crew or profile", async () => {
    const share = vi.fn();
    vi.stubGlobal("window", { location: new URL("https://example.org/crew/log?member=42&invite=private#join=private") });
    vi.stubGlobal("navigator", { share });
    expect(await platform.shareSignup()).toBe("shared");
    expect(share).toHaveBeenCalledWith({ title: "Join Nor’easter", url: "https://example.org/crew/profile" });
  });
  it("never copies after the share sheet was dismissed", async () => {
    const writeText = vi.fn();
    vi.stubGlobal("window", { location: { href: "https://example.org/spots/rye-rocks-nh" } });
    vi.stubGlobal("navigator", {
      share: vi.fn().mockRejectedValue(new DOMException("cancelled", "AbortError")), clipboard: { writeText },
    });
    expect(await platform.shareForecast("Rye Rocks")).toBe("cancelled");
    expect(writeText).not.toHaveBeenCalled();
  });
  it("falls back to the clipboard when sharing is unavailable", async () => {
    const writeText = vi.fn();
    vi.stubGlobal("document", { body: {} });
    vi.stubGlobal("window", { location: { href: "https://example.org/spots/rye-rocks-nh?at=42&invite=private" } });
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    expect(await platform.shareForecast("Rye Rocks")).toBe("copied");
    expect(writeText).toHaveBeenCalledWith("https://example.org/spots/rye-rocks-nh?at=42");
  });
  it("returns only the requested coordinates without retaining them", async () => {
    const locate = vi.fn(ok => ok({ coords: { latitude: 43, longitude: -71, altitude: 27 } }));
    vi.stubGlobal("navigator", { geolocation: { getCurrentPosition: locate } });
    expect(await platform.locate()).toEqual({ lat: 43, lon: -71 });
    expect(locate).toHaveBeenCalledWith(expect.any(Function), expect.any(Function),
      { enableHighAccuracy: false, timeout: 8000, maximumAge: 300000 });
  });
  it("returns explicit states for unsupported and denied location requests", async () => {
    vi.stubGlobal("navigator", {});
    expect(await platform.locate()).toBe("unsupported");
    vi.stubGlobal("navigator", { geolocation: { getCurrentPosition: (_ok: unknown, fail: () => void) => fail() } });
    expect(await platform.locate()).toBe("unavailable");
  });
  it("a packaged host skips the web installation gate even on a first launch", () => {
    vi.stubGlobal("location", new URL("https://example.org/"));
    const host = platform.host;
    expect(host).toBe("web");
    try {
      Object.assign(platform, { host: "native" });
      expect(appWindow()).toBe(true);
      expect(currentWay()).toBeNull();
      expect(firstVisitWay()).toBeNull();
    } finally {
      Object.assign(platform, { host });
    }
  });
});

describe("account and buoy transport", () => {
  it("keeps credentials same-origin, uncached and out of URLs", async () => {
    vi.useFakeTimers();
    const account = { name: "test", stars: ["rye-rocks-nh"], revision: 3, personal: true, binding: "x".repeat(43) };
    const request = vi.fn().mockResolvedValueOnce(Response.json({ name: null }))
      .mockResolvedValueOnce(Response.json(account));
    vi.stubGlobal("fetch", request);
    expect(await platform.account()).toEqual({ name: null });
    expect(request.mock.calls[0]).toEqual(["/api/account", expect.objectContaining({
      method: "GET", credentials: "same-origin", cache: "no-store",
    })]);
    const login = { action: "login" as const, name: "test", password: "fixture" };
    expect(await platform.account(login)).toEqual(account);
    expect(request.mock.calls[1]).toEqual(["/api/account", expect.objectContaining({
      method: "POST", credentials: "same-origin", cache: "no-store", body: JSON.stringify(login),
      headers: { "Content-Type": "application/json" },
    })]);
  });
  it("keeps invite checks, member data and failed saves distinct", async () => {
    vi.useFakeTimers();
    const request = vi.fn().mockResolvedValueOnce(Response.json({ available: true }))
      .mockResolvedValueOnce(Response.json({ name: "test", stars: "wrong", revision: 2 }))
      .mockResolvedValueOnce(Response.json({ error: "Feed changed" }, { status: 409 }));
    vi.stubGlobal("fetch", request);
    await platform.checkInvite("fixture");
    expect(JSON.parse(request.mock.calls[0][1].body)).toEqual({ action: "check", invite: "fixture" });
    await expect(platform.account()).rejects.toThrow("load your feed");
    await expect(platform.account({ action: "save", user: "test", stars: [], revision: 1 })).rejects.toThrow("Feed changed");
  });
  it("rejects a guest response to a member save instead of dropping edits", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ name: null })));
    await expect(platform.account({ action: "save", user: "test", stars: [], revision: 4 })).rejects.toThrow("load your feed");
  });
  it("revalidates the public buoy feed without account data", async () => {
    const request = vi.fn().mockResolvedValue(Response.json({ stations: [] }));
    vi.stubGlobal("fetch", request);
    expect(await platform.buoys()).toEqual({ stations: [] });
    expect(request).toHaveBeenCalledWith("/api/buoys", { cache: "no-cache" });
  });
});
