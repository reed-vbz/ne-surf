"use client";

import { useEffect, useMemo, useRef } from "react";
import CameraPlayer from "@/components/feed/CameraPlayer";
import Glyph from "@/components/ui/Glyph";
import { nearbyGroups, viewOf, type CamGroup, type Webcam } from "@/lib/webcams";
import { isMountainGroup } from "@/lib/mountainCams";
import type { Place } from "@/components/feed/model";
import type { Unit } from "@/lib/units";
import { kmBetween } from "@/lib/useLiveBuoys";
import { distance } from "./ExplorerPlaces";

type Props = {
  group: CamGroup; camera: Webcam; groups: CamGroup[]; place?: Place; unit: Unit;
  onPick: (group: CamGroup, camera: Webcam) => void; close: () => void;
};

function label(cam: Webcam) {
  return viewOf(cam).replace(/\s*\((?:ipcamlive|Brownrice|HDRelay|Angelcam|official)\)$/i, "");
}

export default function ExplorerCameras({group, camera, groups, place, unit, onPick, close}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const views = group.cams.filter(c => c.status !== "offline" || c.id === camera.id);
  const index = views.findIndex(c => c.id === camera.id);
  const nearby = useMemo(() => nearbyGroups(group,groups,40,4),[group,groups]);
  const pick = (delta:number) => onPick(group,views[(index+delta+views.length)%views.length]);
  useEffect(() => {
    const d = dialog.current;
    d?.showModal();
    return () => d?.close();
  }, []);
  useEffect(() => {
    strip.current?.querySelector("[aria-pressed=true]")?.scrollIntoView({block:"nearest",inline:"nearest"});
    if (dialog.current) dialog.current.scrollTop = 0;
  },[camera.id]);
  const separation = place ? kmBetween(place,group) : null;
  const other = place && separation != null && separation >= 1 &&
    group.spotId !== place.id && group.id !== "mtn:" + place.id;
  return <dialog className="ex-modal ex-viewer" aria-labelledby="cam-name" ref={dialog}
    onCancel={close} onClick={e => { if (e.target === dialog.current) close(); }}
    onKeyDown={e => {
      if (views.length > 1 && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
        e.preventDefault();
        pick(e.key === "ArrowLeft" ? -1 : 1);
      }
    }}>
    <div>
      <header>
        <div><small>{isMountainGroup(group) ? "Mountain" : "Coast"} · Webcam {index+1} / {views.length}</small>
          <h2 id="cam-name">{group.title}</h2></div>
        <button type="button" aria-label="Close webcams" onClick={close}><Glyph name="close" size={20}/></button>
      </header>
      {other && <p>{distance(separation,unit)} from {place.name}</p>}
      <CameraPlayer cam={camera}/>
      <div className="ex-switch-cam">
        {views.length > 1 && <button aria-label="Previous camera" onClick={() => pick(-1)}><Glyph name="back" size={18}/></button>}
        <strong aria-live="polite">{label(camera)}</strong>
        {views.length > 1 && <button aria-label="Next camera" onClick={() => pick(1)}><Glyph name="chevron" size={18}/></button>}
      </div>
      {views.length > 1 && <div className="ex-cam-strip" ref={strip}>
        {views.map((c,i) => <button key={c.id} aria-pressed={c.id === camera.id} onClick={() => onPick(group,c)}>
          <small>{String(i+1).padStart(2,"0")} · {c.kind === "image" ? "Photo" : c.kind === "link" ? "Source" : "Video"}</small>
          {label(c)}
        </button>)}
      </div>}
      {nearby.length > 0 && <div className="ex-more-cams"><h3>Nearby webcams</h3>
        {nearby.map(({group:g,km}) => <button type="button" className="ex-go" key={g.id} onClick={() => onPick(g,g.cams[0])}>
          <Glyph name="cam" size={16}/><span>{g.title}</span><small>{distance(km,unit)}</small><Glyph name="chevron" size={15}/>
        </button>)}
      </div>}
    </div>
  </dialog>;
}
