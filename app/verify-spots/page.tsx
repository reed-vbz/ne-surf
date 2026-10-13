/**
 * /verify-spots — dev-only owner tool: check every forecast spot's pin against satellite imagery, drag it onto the peak and
 * confirm it (POST /api/verify-spots writes data/spots.json). 404 in production; never part of the shipped app.
 * Reads the files on every request (not the build-time `@/lib/spots` import) so a confirm shows up on reload.
 */

import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { readFile } from "node:fs/promises";
import path from "node:path";
import VerifySpots, { type VerifyCam, type VerifySpot } from "@/components/verify/VerifySpots";
import { projectRoot, spotsFile } from "@/app/api/verify-spots/projectRoot";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Verify spots (dev)", robots: { index: false, follow: false } };

async function loadSpots(): Promise<VerifySpot[]> {
  const file = JSON.parse(await readFile(spotsFile(), "utf8")) as { spots: VerifySpot[] };
  return file.spots.map((s) => ({ id: s.id, name: s.name, state: s.state, area: s.area, location: s.location, confidence: s.confidence, verification: s.verification }));
}

interface RawCam { id: string; name: string; town: string; lat: number; lon: number; shore?: [number, number]; lookAt?: { lat: number; lon: number } }

/** public/data/webcams.json is what the app serves (it carries `shore`, the waterline the camera films); data/webcams.json is the
 *  hand census with `lookAt` instead. Either way the marker shows the camera's own position and the shore point when known. */
async function loadCams(): Promise<VerifyCam[]> {
  for (const rel of [["public", "data", "webcams.json"], ["data", "webcams.json"]]) {
    try {
      const file = JSON.parse(await readFile(path.join(projectRoot(), ...rel), "utf8")) as { cams: RawCam[] };
      return file.cams.map((c) => ({
        id: c.id, name: c.name, town: c.town, lat: c.lat, lon: c.lon,
        shore: c.shore ?? (c.lookAt ? [c.lookAt.lon, c.lookAt.lat] : undefined),
      }));
    } catch { /* try the next file */ }
  }
  return [];
}

export default async function VerifySpotsPage() {
  if (process.env.NODE_ENV === "production") notFound();
  const [spots, cams] = await Promise.all([loadSpots(), loadCams()]);
  return <VerifySpots spots={spots} cams={cams} />;
}
