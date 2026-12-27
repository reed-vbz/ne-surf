"use client";
import { useEffect, useRef, useState, type RefObject } from "react";
import { LngLat, type Map as MapLibre } from "maplibre-gl";
import type { Face } from "@/lib/faces";
import type { Place } from "@/components/feed/model";
import { frameFor } from "@/components/terrain/mesh";
import { BOUNDS, constrainRegion, regionalPadding } from "./regionalCamera";
import type { Bounds, RunPath } from "./sections";


function duration(ms: number) {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : ms;
}

export function frameRegion(m: MapLibre, animate = true) {
  const region = m.cameraForBounds(BOUNDS, { padding:regionalPadding(m.getCanvas().clientHeight), bearing:0 });
  if (region) m.easeTo({ center:region.center, zoom:region.zoom, pitch:0, bearing:0, duration:duration(animate ? 360 : 0) });
}

// Fit the terrain footprint into the open panel. Do not reserve space for
// a forecast sheet: the map canvas already ends where the details start.
export function framePlace(m: MapLibre, face: Face, place: Place, tilted: boolean, animate = true) {
  const {clientWidth: w, clientHeight: h} = m.getContainer();
  const pitch = tilted ? (face === "snow" ? 52 : 44) : 0;
  const mt = face === "snow" && place.mountain;
  const beach = face === "surf" && place.spot;
  const metres = 40075016.686 * Math.cos(place.lat * Math.PI / 180);
  const diameter = Math.max(135, Math.min(w - 74, h - 82));
  const distance = mt ? Math.max(1800, frameFor(mt).span * (tilted ? .61 : .66)) : face === "weather" ? 270000 : 7700;
  const zoom = Math.min(14,Math.max(3, Math.log2(diameter * metres / (512 * distance))));
  const center: [number,number] = mt ?
    [mt.summit[0] * .55 + mt.base[0] * .45, mt.summit[1] * .55 + mt.base[1] * .45] : [place.lon,place.lat];
  const bearing = mt && tilted ? Math.atan2((mt.summit[0]-mt.base[0]) * Math.cos(mt.lat * Math.PI / 180),
    mt.summit[1]-mt.base[1]) * 180 / Math.PI : beach && tilted ? beach.facing_deg - 90 : 0;
  m.easeTo({ center, zoom, pitch, bearing, offset:[mt && tilted ? -8 : beach && tilted ? -Math.min(82,w*.16) : -12,0],
    padding: { top:0, right:0, bottom:0, left:0 }, duration: duration(animate ? 380 : 0) });
}

type Camera = { box: Bounds; zoom: number; bearing: number; pitch: number };
export function useExplorerCamera(map: RefObject<MapLibre | null>, enabled: boolean, face: Face,
  place: Place | undefined, tilted: boolean, overview: boolean, selection?: number) {
  const [camera, set] = useState<Camera | null>(null);
  const last = useRef<{ key: string; tilt: boolean; overview: boolean } | null>(null);
  useEffect(() => {
    const m = map.current;
    if (!enabled || !m) return;
    let rid = 0;
    const stage = m.getContainer().parentElement;
    const compass = () => stage?.style.setProperty("--north", -m.getBearing()+"deg");
    compass();
    m.on("rotate", compass);
    const read = () => {
      cancelAnimationFrame(rid);
      rid = requestAnimationFrame(() => {
        const b = m.getBounds();
        set({ box: [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()], zoom:m.getZoom(), bearing:m.getBearing(), pitch:m.getPitch() });
      });
    };
    read();
    m.on("moveend", read);
    m.on("resize", read);
    return () => {
      cancelAnimationFrame(rid);
      m.off("moveend", read);
      m.off("rotate", compass);
      m.off("resize", read);
    };
  }, [enabled,map]);

  useEffect(() => {
    const m = map.current;
    if (!enabled || !m) return;
    return constrainRegion(m, face, tilted);
  }, [map, enabled, face, tilted]);

  useEffect(() => {
    const m = map.current;
    if (!enabled || !m) return;
    if (tilted) {
      m.dragRotate.enable();
      m.touchZoomRotate.enableRotation();
      m.touchPitch.enable();
    } else {
      m.dragRotate.disable();
      m.touchZoomRotate.disableRotation();
      m.touchPitch.disable();
    }
    const key = face + "/" + (place?.id ?? "") + "/" + (selection ?? 0);
    const old = last.current;
    if (old?.key === key && old.tilt === tilted && old.overview === overview) return;
    if (overview) {
      frameRegion(m);
    } else if (place && (old?.key !== key || old?.overview)) {
      framePlace(m, face, place, tilted, !!old);
    } else if (old?.tilt !== tilted) {
      const center = m.getCenter();
      const close = place && face !== "weather" &&
        (m.isMoving() || (m.getZoom() >= 9 && center.distanceTo(new LngLat(place.lon,place.lat)) < 6500));
      if (close && place) framePlace(m,face,place,tilted);
      else m.easeTo({ pitch: tilted ? 44 : 0, bearing: tilted ? m.getBearing() : 0, duration: duration(320) });
    }
    if (place || old || overview) last.current = { key, tilt: tilted, overview };
  }, [map, enabled, face, place, tilted, overview, selection]);

  function reset() {
    if (place && map.current) framePlace(map.current, face, place, tilted);
  }
  function rotate(delta: number) {
    const m = map.current;
    if (!m) return;
    m.easeTo({ bearing: delta === 0 ? 0 : m.getBearing()+delta, duration:duration(delta ? 250 : 340) });
  }
  function frameTrail(run:RunPath) {
    const m = map.current;
    if (!m || !run.path.length) return;
    const [x,y] = run.path[0];
    let w=x,e=x,n=y,s=y;
    for (const [lon,lat] of run.path) {
      w=Math.min(w,lon); e=Math.max(e,lon);
      s=Math.min(s,lat); n=Math.max(n,lat);
    }
    const lat = (s+n)/2;
    const cos = Math.cos(lat*Math.PI/180);
    const span = Math.max(500,111320*Math.hypot(n-s,(e-w)*cos));
    const canvas = m.getCanvas();
    const size = Math.max(108,Math.min(canvas.clientWidth-130,canvas.clientHeight-130));
    const zoom = Math.min(14.4,Math.log2(40075016.686*cos*size/(512*span)));
    m.easeTo({center:[(w+e)/2,lat],zoom,offset:[-14,0],duration:duration(350)});
  }
  return { camera, reset, rotate, frameTrail };
}
