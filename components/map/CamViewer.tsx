"use client";
/**
 * Webcam viewer: the cameras at one beach, each played through its owner's own player (YouTube embed, the provider's published
 * embed, or the still the owner publishes, refreshed every minute), the owner credited and linked, and the nearby beaches with cameras.
 * Cameras whose owner does not allow playback elsewhere open on the owner's site instead.
 * On phones it is a bottom sheet: dragging its header down closes it.
 */
import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import { camHow, camPlayerSrc, freshImage, groupPlays, nearbyGroups, viewOf, type CamGroup, type Webcam } from "@/lib/webcams";

/** How far the sheet's header must be dragged down to close it (px). */
const PULL_CLOSE = 60;
/** The camera count on a Nearby chip: a small amber pill, like the camera chip on the map's beach names. */
const countPill: CSSProperties = { minWidth: 14, height: 14, padding: "0 4px", boxSizing: "border-box", borderRadius: 999, background: "#ffc440", color: "#1c1204",
  font: "800 9.5px/14px 'Barlow', system-ui, sans-serif", textAlign: "center" };
/** One line for the owner credit; long owner names end in an ellipsis. */
const oneLine: CSSProperties = { whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" };

export default function CamViewer({ group, cam, groups, onPick, onClose, nearTitle = "Nearby beaches" }: {
  group: CamGroup; cam: Webcam; groups: CamGroup[]; onPick: (g: CamGroup, c: Webcam) => void; onClose: () => void;
  /** the nearby list's title: "Nearby beaches" for the beach cameras, "Nearby mountains" for the mountain ones */
  nearTitle?: string;
}) {
  const dialog = useRef<HTMLElement>(null);
  const [now, setNow] = useState(() => Date.now());
  const [broken, setBroken] = useState(false);
  // focus the dialog itself, not its close button (a focused close button reads as a selected state); the parent keys this by
  // camera, so state resets per camera
  useEffect(() => { dialog.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  useEffect(() => {   // stills: fetch the owner's newest frame once a minute while open
    if (cam.kind !== "image") return;
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, [cam.kind]);
  // phones: pull the sheet down by its header; past PULL_CLOSE it closes, short of it the sheet springs back
  const [pull, setPull] = useState<{ id: number; y0: number; dy: number } | null>(null);
  const pullStart = (e: PointerEvent<HTMLDivElement>) => {
    if (!window.matchMedia("(max-width: 600px)").matches || (e.target as Element).closest("button, a")) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setPull({ id: e.pointerId, y0: e.clientY, dy: 0 });
  };
  const pullMove = (e: PointerEvent<HTMLDivElement>) => { if (pull?.id === e.pointerId) setPull({ ...pull, dy: Math.max(0, e.clientY - pull.y0) }); };
  const pullEnd = (e: PointerEvent<HTMLDivElement>) => {
    if (pull?.id !== e.pointerId) return;
    setPull(null);
    if (e.type === "pointerup" && e.clientY - pull.y0 > PULL_CLOSE) onClose();
  };
  const offline = cam.status === "offline";
  const src = offline ? null : camPlayerSrc(cam);
  const near = nearbyGroups(group, groups);
  return (
    <section ref={dialog} tabIndex={-1} className="nesurf-cam nesurf-glass" role="dialog" aria-label={`Webcams at ${group.title}`}
      style={{ outline: "none", transform: pull?.dy ? `translateY(${pull.dy}px)` : undefined, transition: pull ? "none" : "transform 200ms ease" }}>
      <div className="nesurf-cam-head" style={{ touchAction: "none" }} onPointerDown={pullStart} onPointerMove={pullMove} onPointerUp={pullEnd} onPointerCancel={pullEnd}>
        <div style={{ minWidth: 0 }}>
          <div className="nesurf-cam-name">{group.title}</div>
          <div className="nesurf-cam-sub">{cam.town}, {cam.state} · {offline ? "Offline at the last check" : camHow(cam)}</div>
        </div>
        <button className="nesurf-cam-close" aria-label="Close webcam" onClick={onClose}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"><line x1="6" y1="6" x2="18" y2="18" /><line x1="18" y1="6" x2="6" y2="18" /></svg>
        </button>
      </div>
      {group.cams.length > 1 && <div className="nesurf-cam-tabs" role="tablist" aria-label={`Cameras at ${group.title}`}>
        {group.cams.map((c) => <button key={c.id} role="tab" aria-selected={c.id === cam.id} onClick={() => onPick(group, c)}>
          <i data-kind={c.status === "offline" ? "offline" : c.kind === "link" ? "link" : "live"} />{viewOf(c)}</button>)}
      </div>}
      <div className="nesurf-cam-frame">
        {src && !broken && (cam.kind === "youtube" || cam.kind === "iframe") &&
          <iframe key={cam.id} src={src} title={`${cam.name} live camera from ${cam.provider}`} allow="autoplay; encrypted-media; fullscreen; picture-in-picture" allowFullScreen referrerPolicy="strict-origin-when-cross-origin" />}
        {src && !broken && cam.kind === "image" &&
          // eslint-disable-next-line @next/next/no-img-element -- the owner's live still, not a static asset
          <img key={cam.id} src={cam.bust === false ? src : freshImage(src, now)} alt={`Latest still from the ${cam.name} camera`} onError={() => setBroken(true)} />}
        {(!src || broken) && <div className="nesurf-cam-out">
          <p>{offline ? "This camera was offline at the last check." : broken ? "The owner's image isn't loading right now." : `This camera plays on ${cam.provider}'s own site.`}</p>
          <a href={cam.page} target="_blank" rel="noopener noreferrer">Watch on {cam.provider} ↗</a>
        </div>}
      </div>
      <div className="nesurf-cam-credit" style={oneLine}>
        Camera by <a href={cam.page} target="_blank" rel="noopener noreferrer">{cam.provider} ↗</a>
      </div>
      {near.length > 0 && <>
        <div className="nesurf-cam-near-title">{nearTitle}</div>
        <div className="nesurf-cam-near">
          {near.map(({ group: g, km }) => <button key={g.id} onClick={() => onPick(g, g.cams[0])}
            aria-label={`${g.title}${g.cams.length > 1 ? `, ${g.cams.length} cameras` : ""}, ${km < 1 ? "under 1" : Math.round(km)} km`}>
            <i data-kind={groupPlays(g) ? "live" : "link"} />{g.title}{g.cams.length > 1 && <b style={countPill}>{g.cams.length}</b>}<span>{km < 1 ? "<1" : Math.round(km)} km</span></button>)}
        </div>
      </>}
    </section>
  );
}
