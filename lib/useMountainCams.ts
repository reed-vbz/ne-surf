"use client";
/** The mountain webcam list (public/data/mountain-cams.json), fetched once per page load; empty until it arrives or if it is missing. */
import { useEffect, useState } from "react";
import { cameraLocation } from "./cameraSites";
import { MOUNTAIN_CAMS_URL, type MountainCam, type MountainCamIndex } from "./mountainCams";

export function useMountainCams(): MountainCam[] {
  const [cams, setCams] = useState<MountainCam[]>([]);
  useEffect(() => {
    let live = true;
    fetch(MOUNTAIN_CAMS_URL)
      .then((r) => (r.ok ? (r.json() as Promise<MountainCamIndex>) : null))
      .then((j) => { if (live && j && Array.isArray(j.cams)) setCams(j.cams.map(cameraLocation)); })
      .catch(() => {});
    return () => { live = false; };
  }, []);
  return cams;
}
