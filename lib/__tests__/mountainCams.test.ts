import { describe, expect, it } from "vitest";
import { groupMountainCams, isMountainGroup, mountainIdOf, type MountainCam } from "@/lib/mountainCams";

const cam = (o: Partial<MountainCam> & { id: string }): MountainCam => ({
  name: `${o.id} — Cam`, town: "", state: "NH", lat: 44.27, lon: -71.3, provider: "Owner", page: "https://example.test/", kind: "youtube", embed: "x", free: true, views: "", surf: false,
  mountainId: null, ...o,
});
const mountains = [{ id: "mount-washington-nh", name: "Mount Washington", lat: 44.2705, lon: -71.3033 }, { id: "wildcat-mountain-nh", name: "Wildcat Mountain", lat: 44.26, lon: -71.2 }];

describe("mountain cameras", () => {
  it("gathers a mountain's cameras under its name, playable and summit first", () => {
    const g = groupMountainCams([
      cam({ id: "a", name: "Mount Washington — Base", mountainId: "mount-washington-nh", where: "base" }),
      cam({ id: "b", name: "Mount Washington — Summit", mountainId: "mount-washington-nh", where: "summit", lat: 44.2705, lon: -71.3033 }),
      cam({ id: "c", name: "Mount Washington — Auto Road", mountainId: "mount-washington-nh", kind: "link", embed: null, where: "summit" }),
    ], mountains);
    expect(g).toHaveLength(1);
    expect(g[0].id).toBe("mtn:mount-washington-nh"); expect(g[0].title).toBe("Mount Washington"); expect(g[0].spotId).toBeNull();
    expect(g[0].cams.map((c) => c.id)).toEqual(["b", "a", "c"]);   // summit before base, the link last
    expect(isMountainGroup(g[0])).toBe(true); expect(mountainIdOf(g[0])).toBe("mount-washington-nh");
  });
  it("keeps the mountain's group id and takes the title from the camera until the catalogue is in", () => {
    const cams = [cam({ id: "a", name: "Mount Washington — Base", mountainId: "mount-washington-nh" })];
    const without = groupMountainCams(cams, []), withCat = groupMountainCams(cams, mountains);
    expect(without[0].id).toBe("mtn:mount-washington-nh"); expect(without[0].title).toBe("Mount Washington");
    expect(withCat[0].id).toBe(without[0].id);
  });
  it("clusters cameras without a catalogue mountain by distance, named by the first part of their name", () => {
    const g = groupMountainCams([
      cam({ id: "p", name: "Pinkham Notch — NHDOT", lat: 44.257, lon: -71.253 }),
      cam({ id: "q", name: "Pinkham Notch — AMC", lat: 44.258, lon: -71.254 }),
      cam({ id: "r", name: "Crawford Notch — NHDOT", lat: 44.19, lon: -71.4 }),
    ], mountains);
    expect(g.map((x) => [x.id, x.title, x.cams.length])).toEqual([["mtn:p", "Pinkham Notch", 2], ["mtn:r", "Crawford Notch", 1]]);
    expect(mountainIdOf(g[0])).toBeNull();
  });
  it("averages the view bearing of the cameras that have one", () => {
    const g = groupMountainCams([cam({ id: "a", mountainId: "wildcat-mountain-nh", faces: 350 }), cam({ id: "b", mountainId: "wildcat-mountain-nh", faces: 10 }), cam({ id: "c", mountainId: "wildcat-mountain-nh" })], mountains);
    expect(g[0].faces).toBeCloseTo(0, 6); expect(g[0].cams).toHaveLength(3);
  });
});

import {cameraSites} from "@/lib/cameraSites";
import type {Mountain} from "@/lib/mountains";
it("splits the Observatory, Waumbek, Marshfield and a remote view without moving the summit",()=>{
 const mt={id:"mount-washington-nh",summit:[-71.3033,44.27049,1917],summit_m:1917} as Mountain;
 const site=(id:string,where:MountainCam["where"])=>cam({id,mountainId:mt.id,lon:mt.summit[0],lat:mt.summit[1],where});
 const groups=groupMountainCams([site("deck","summit"),site("tower","summit"),site("nh-mount-washington-cog-marshfield","base"),site("nh-mount-washington-cog-waumbek-track","view"),site("nh-mount-washington-cog-waumbek-valley","view"),site("unresolved","mid"),cam({id:"conway",lat:43.98,lon:-71.12,mountainId:mt.id,where:"view"})],mountains);
 expect(groups[0].cams).toHaveLength(7);
 const pins=cameraSites(groups,[mt]);
 expect(pins).toHaveLength(4);
 expect(pins[0]).toMatchObject({lon:-71.3033,lat:44.27049,elevation:1917});
 expect(pins[0].cams.map(c=>c.id)).toEqual(["deck","tower"]);
 expect(pins.find(p=>p.lat===44.27377)?.cams).toHaveLength(2);
 expect(pins.find(p=>p.lat===44.27047)?.lon).toBe(-71.35067);
 expect(pins.find(p=>p.lat===43.98)?.cams[0].id).toBe("conway");
});

it("uses a published instrument elevation and keeps unavailable and unlocated views off the map", () => {
  const mt = { id: "test", summit: [-71.2, 44.26, 1340], summit_m: 1340 } as Mountain;
  const group = groupMountainCams([
    cam({ id: "offline", mountainId: mt.id, status: "offline" }),
    cam({ id: "unplaced", mountainId: mt.id, lat: 44.26, lon: -71.2, where: "base" }),
    cam({ id: "station", mountainId: mt.id, lat: 44.24908, lon: -71.2246, where: "view", siteElevation: 1216, kind: "link", embed: null }),
  ], mountains);
  expect(group[0].cams).toHaveLength(3);
  const pins = cameraSites(group, [mt]);
  expect(pins).toHaveLength(1);
  expect(pins[0]).toMatchObject({lat: 44.24908, lon: -71.2246, elevation: 1216});
  expect(pins[0].cams.map(c => c.id)).toEqual(["station"]);
});

it("prefers confirmed streams over unconfirmed and offline views", () => {
  const group = groupMountainCams([
    cam({id: "offline", mountainId: "same", status: "offline", where: "summit"}),
    cam({id: "waiting", mountainId: "same", status: "unknown", where: "summit"}),
    cam({id: "verified", mountainId: "same", status: "live", where: "base"}),
  ], mountains);
  expect(group[0].cams.map(c => c.id)).toEqual(["verified", "waiting", "offline"]);
});
