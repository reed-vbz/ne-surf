import { describe, expect, it } from "vitest";
import { camHow, camPlayerSrc, freshImage, groupCams, nearbyGroups, viewOf, type Webcam } from "../webcams";

const cam = (id: string, lat: number, lon: number, over: Partial<Webcam> = {}): Webcam => ({
  id, name: id, town: "T", state: "NH", lat, lon, provider: "P", page: "https://example.org/cam", kind: "link", embed: null, free: true, views: "", surf: true, ...over,
});

describe("webcams", () => {
  it("plays YouTube through the no-cookie embed, muted so autoplay is allowed", () => {
    expect(camPlayerSrc(cam("a", 43, -70.7, { kind: "youtube", embed: "abcDEF12345" }))).toBe("https://www.youtube-nocookie.com/embed/abcDEF12345?autoplay=1&mute=1&playsinline=1&rel=0");
  });
  it("starts ipcamlive players without a tap, and leaves other players as published", () => {
    expect(camPlayerSrc(cam("a", 43, -70.7, { kind: "iframe", embed: "https://g1.ipcamlive.com/player/player.php?alias=tidesmaine" }))).toBe("https://g1.ipcamlive.com/player/player.php?alias=tidesmaine&autoplay=1");
    expect(camPlayerSrc(cam("a", 43, -70.7, { kind: "iframe", embed: "https://v.angelcam.com/iframe?v=91yxbzmvro" }))).toBe("https://v.angelcam.com/iframe?v=91yxbzmvro");
  });
  it("never plays a link-only camera in the app", () => {
    expect(camPlayerSrc(cam("a", 43, -70.7, { kind: "link", embed: "https://surfline.example/stream.m3u8" }))).toBeNull();
    expect(camHow(cam("a", 43, -70.7, { provider: "Surfline", free: false }))).toBe("Watch on Surfline (account needed)");
  });
  it("names a tab by its viewpoint, without the owner's '(official)' tag", () => {
    expect(viewOf(cam("a", 43, -70.7, { name: "Hampton Beach — Seashell (official)" }))).toBe("Seashell");
    expect(viewOf(cam("a", 43, -70.7, { name: "Hampton Beach — Ashworth by the Sea" }))).toBe("Ashworth by the Sea");
    expect(viewOf(cam("a", 43, -70.7, { name: "Nantasket Beach (Northeast Surfing)", provider: "Northeast Surfing" }))).toBe("Northeast Surfing");
  });
  it("changes a still's URL once a minute and keeps the owner's own parameters", () => {
    const u = "https://cams.example.org/beach.jpg?cam=3";
    expect(freshImage(u, 120_000)).toBe("https://cams.example.org/beach.jpg?cam=3&nesurf=2");
    expect(freshImage(u, 150_000)).toBe(freshImage(u, 120_000));
    expect(freshImage(u, 180_000)).not.toBe(freshImage(u, 120_000));
  });
  it("hands cameras near a forecast spot to that spot and clusters the rest by beach", () => {
    const spots = [{ id: "hampton", name: "Hampton Beach (NH)", lat: 42.911, lon: -70.808 }];
    const a = cam("a", 42.9116, -70.8083, { kind: "youtube", embed: "x", status: "live" }), b = cam("b", 42.9133, -70.8097, { kind: "link" });
    const c = cam("c", 43.0, -70.7, { shore: [-70.70, 43.0], faces: 80 }), d = cam("d", 43.001, -70.7, { shore: [-70.7005, 43.0015], faces: 100 });
    const far = cam("far", 44, -70.7);
    const g = groupCams([b, a, c, d, far], spots);
    const spot = g.find((x) => x.spotId === "hampton")!;
    expect(spot.cams.map((x) => x.id)).toEqual(["a", "b"]);   // playable first
    expect(spot.title).toBe("Hampton Beach");
    const cd = g.find((x) => x.cams.some((y) => y.id === "c"))!;
    expect(cd.cams.map((x) => x.id)).toEqual(["c", "d"]);
    expect(cd.faces).toBeCloseTo(90, 5);                       // circular mean of 80 and 100
    expect(g).toHaveLength(3);
    expect(nearbyGroups(cd, g, 40).map((n) => n.group.spotId ?? n.group.cams[0].id)).toEqual(["hampton"]);
  });
});
