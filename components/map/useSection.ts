"use client";
import { useEffect, useMemo, useState } from "react";
import type { Face } from "@/lib/faces";
import type { Place } from "@/components/feed/model";
import { BATHY } from "@/lib/useForecastData";
import { frameFor, type Mesh } from "@/components/terrain/mesh";
import { loadTrails } from "@/components/terrain/trails";
import { SEAFLOOR_TILES } from "./SeafloorLayer";
import { TERRAIN_TILES } from "./StylizedTerrainLayer";
import type { Radar3dData } from "./radar3d";
import { echoSection, mountainSection, seafloor, trailPaths, type Pixels, type Position, type RunPath, type Section } from "./sections";

import type { Patch, TerrainRay } from "./elevatedView";
import { sampleTerrain, type TerrainSample } from "./terrainSample";

type Terrain = { id: string; section: Section | null; paths: RunPath[]; grid: Patch | null };
type RadarSection = { time: number; lat: number; lon: number; section: Section | null };

async function pixels(url: string, signal: AbortSignal): Promise<Pixels> {
  const r = await fetch(url, { signal });
  if (!r.ok) throw new Error("Map sample unavailable");
  const bitmap = await createImageBitmap(await r.blob(), { colorSpaceConversion: "none", premultiplyAlpha: "none" });
  try {
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Cannot decode map sample");
    ctx.drawImage(bitmap, 0, 0);
    return ctx.getImageData(0, 0, canvas.width, canvas.height);
  } finally { bitmap.close(); }
}

export function useSection(face: Face, place: Place | undefined, profile: boolean, trails: boolean,
  radar: Radar3dData | null, centre: Position | null, local3d = false) {
  const mt = face === "snow" && (trails || profile || local3d) ? place?.mountain : null;
  const [terrain, setTerrain] = useState<Terrain | null>(null);
  useEffect(() => {
    if (!mt) return;
    const controller = new AbortController();
    const frame = frameFor(mt);
    const worker = new Worker(new URL("../terrain/terrain.worker.ts", import.meta.url), { type: "module" });
    const runs = loadTrails(mt, controller.signal).catch(() => null);
    const fail = () => {
      if (!controller.signal.aborted) setTerrain({ id: mt.id, section: null, paths: [], grid: null });
    };
    worker.onerror = () => { worker.terminate(); fail(); };
    worker.onmessage = async ({ data }: MessageEvent<Mesh | null>) => {
      worker.terminate();
      if (!data) return fail();
      const lines = await runs;
      if (controller.signal.aborted) return;
      setTerrain({ id: mt.id, grid: { frame, mesh: data }, section: mountainSection(mt, frame, data), paths: lines ? trailPaths(frame, data, lines) : [] });
    };
    worker.postMessage(frame);
    return () => { controller.abort(); worker.terminate(); };
  }, [mt]);

  const surf = useMemo(() => profile && face === "surf" && place ? seafloor(place, BATHY.spots[place.id]) : null, [profile, face, place]);
  const [storm, setStorm] = useState<RadarSection | null>(null);
  const vol = profile && face === "weather" ? radar : null;
  const lon = centre?.[0] ?? place?.lon, lat = centre?.[1] ?? place?.lat;
  useEffect(() => {
    if (!vol || lon === undefined || lat === undefined) return;
    const controller = new AbortController();
    const { signal } = controller;
    const finish = (section: Section | null) => {
      if (!signal.aborted) setStorm({ time: vol.validTime, lat, lon, section });
    };
    Promise.all([pixels(vol.tops.height, signal), pixels(vol.tops.color, signal)])
      .then(([h, c]) => finish(echoSection([lon, lat], vol.bounds, h, c)))
      .catch(() => finish(null));
    return () => controller.abort();
  }, [vol, lat, lon]);
  const local = terrain && mt?.id === terrain.id ? terrain : null;
  const scan = storm && vol?.validTime === storm.time && storm.lon === lon && storm.lat === lat ? storm : null;
  return {
    section: !profile ? null : face === "surf" ? surf : face === "snow" ? local?.section ?? null : scan?.section ?? null,
    grid: local?.grid ?? null,
    paths: trails ? local?.paths ?? null : null,
    pending: !!(profile && (mt && !local || vol && !scan && lat != null)),
  };
}

export type Tap = { point: Position; ray: TerrainRay | null };

export function useTerrainProbe(tap: Tap | null, seabed=false) {
  const [read, setRead] = useState<{ tap: Tap; sample: TerrainSample | null } | null>(null);
  useEffect(() => {
    if (!tap) return;
    const ctl = new AbortController();
    const finish = (sample:TerrainSample|null) => { if (!ctl.signal.aborted) setRead({tap,sample}); };
    sampleTerrain(tap.point,tap.ray,(z,x,y) => {
      const url = (seabed ? SEAFLOOR_TILES : TERRAIN_TILES[(x+y)%2]).replace("{z}", String(z)).replace("{x}", String(x)).replace("{y}", String(y));
      return pixels(url, ctl.signal);
    },seabed).then(finish).catch(()=>finish(null));
    return () => ctl.abort();
  }, [tap,seabed]);
  return read && read.tap === tap ? read.sample : undefined;
}
