"use client";
import { useEffect, useState } from "react";
import { camPlayerSrc, freshImage, type Webcam } from "@/lib/webcams";
import "./camera-player.css";

// Mount only for the current visible selection. The key drops the previous
// embedded player and its timers even if two adjacent cameras use the same URL.
export default function CameraPlayer({cam}: {cam: Webcam}) {
  const [attempt,retry] = useState(0);
  return <Media key={cam.id + "/" + attempt} cam={cam} retry={() => retry(n => n+1)}/>;
}

function Media({cam,retry}: {cam: Webcam; retry: ()=>void}) {
  const source = cam.status === "offline" ? null : camPlayerSrc(cam);
  const still = cam.kind === "image";
  const [state,setState] = useState<"loading"|"ready"|"slow"|"failed">("loading");
  const [now,setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!source || state !== "loading") return;
    const timeout = window.setTimeout(() => setState("slow"), 12000);
    return () => window.clearTimeout(timeout);
  }, [source,state]);
  useEffect(() => {
    if (!source || !still || cam.bust === false || state === "failed") return;
    const refresh = () => { if (!document.hidden) setNow(Date.now()); };
    const id = window.setInterval(refresh, 60000);
    document.addEventListener("visibilitychange",refresh);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange",refresh);
    };
  },[source,still,cam.bust,state]);
  const ready = () => setState("ready");
  const failed = () => setState("failed");
  const error = !source || state === "failed";
  const open = <a href={cam.page} target="_blank" rel="noopener noreferrer" title={cam.provider}
    aria-label={`Open ${cam.provider} in a new tab`}>{error ? cam.provider : "Source"} ↗</a>;
  const note = state === "slow" ? "Still loading" : cam.status === "unknown" ? "Playback unconfirmed" :
    still ? cam.bust === false ? "Still image" : "Refreshes every minute" : "Video player";
  return <div className="ne-camera">
    <div className="ne-camera-screen" aria-busy={!error && state === "loading"}>
      {error ? <div role="status">
        <span>{cam.status === "offline" ? "Camera offline" : !source ? "Watch on the provider’s site" : "Camera unavailable"}</span>
        {open}
      </div> : still ?
        // eslint-disable-next-line @next/next/no-img-element
        <img alt={cam.name} decoding="async" src={cam.bust === false ? source : freshImage(source,now)}
          onLoad={ready} onError={failed}/> :
        <iframe title={cam.name} src={source} allow="autoplay; encrypted-media; fullscreen; picture-in-picture"
          referrerPolicy="strict-origin-when-cross-origin" onLoad={ready} onError={failed}/>}
      {!error && state === "loading" && <span className="ne-camera-loading" role="status">Opening camera…</span>}
    </div>
    {source && <div className="ne-camera-meta">
      {!error && <span>{note}</span>}
      <button type="button" onClick={retry}>{error ? "Retry" : "Reload"}</button>
      {!error && open}
    </div>}
  </div>;
}
