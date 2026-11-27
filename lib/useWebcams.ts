"use client";
/** The webcam list (public/data/webcams.json), fetched once per page load. Empty until it arrives or if it is missing. */
import { useEffect, useState } from "react";
import type { Webcam, WebcamIndex } from "./webcams";

export function useWebcams(): Webcam[] {
  const [cams, setCams] = useState<Webcam[]>([]);
  useEffect(() => {
    let live = true;
    fetch("/data/webcams.json")
      .then((r) => (r.ok ? (r.json() as Promise<WebcamIndex>) : null))
      .then((j) => { if (live && j && Array.isArray(j.cams)) setCams(j.cams); })
      .catch(() => {});
    return () => { live = false; };
  }, []);
  return cams;
}
