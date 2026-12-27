"use client";
import { useMemo, useState } from "react";
import CameraPlayer from "./CameraPlayer";
import { camPlayerSrc, playOrder, type Webcam as Camera } from "@/lib/webcams";
import { kmBetween } from "@/lib/useLiveBuoys";
import { useWebcams } from "@/lib/useWebcams";
import { useMountainCams } from "@/lib/useMountainCams";
import type { Place } from "./model";
import Icon from "./Icon";

function Cameras({ cams, place }: { cams: Camera[]; place: Place }) {
  const choices = useMemo(
    () =>
      cams
        .filter((c) => c.status !== "offline" && !!camPlayerSrc(c))
        .map((cam) => ({
          cam,
          summit: "where" in cam && cam.where === "summit",
          miles: kmBetween(place, cam) * 0.621371,
          exact: !!place.mountain && "mountainId" in cam && cam.mountainId === place.id,
        }))
        .filter((c) => c.exact || c.miles <= 25)
        .sort(
          (a, b) =>
            Number(b.exact) - Number(a.exact) ||
            playOrder(a.cam) - playOrder(b.cam) ||
            Number(b.summit) - Number(a.summit) ||
            a.miles - b.miles,
        ),
    [cams, place],
  );
  const [index, pick] = useState(0);
  const [open, toggle] = useState(false);
  const choice = choices[index] ?? choices[0];
  if (!choice) return null;
  const { cam, miles, exact } = choice;
  return (
    <section className="paper feed-cam" aria-label="Local webcams">
      <button className="cam-toggle" aria-expanded={open} onClick={() => toggle(!open)}>
        <Icon name="cam" />
        <span>
          <small>
            Webcam
            {exact
              ? choice.summit
                ? " · Summit"
                : " · Area view"
              : miles > 0.05
                ? " · ~" + miles.toFixed(1) + " mi away"
                : ""}
          </small>
          <strong>{exact ? cam.name.split(" — ").at(-1)?.replace(/\s*\((?:ipcamlive|Brownrice|HDRelay|Angelcam|official)\)$/i, "") : cam.name.split(" — ")[0]}</strong>
        </span>
        <b>{open ? "Close" : "Watch"}</b>
        <Icon name={open ? "close" : "next"} />
      </button>
      {open && (
        <>
          {choices.length > 1 && (
            <select aria-label="Camera view" value={index} onChange={(e) => pick(Number(e.target.value))}>
              {choices.map(({ cam }, i) => (
                <option key={cam.id} value={i}>
                  {cam.name}
                </option>
              ))}
            </select>
          )}
          <CameraPlayer cam={cam} />
        </>
      )}
    </section>
  );
}
function Beach({ place }: { place: Place }) {
  return <Cameras key={place.id} place={place} cams={useWebcams()} />;
}
function Mountain({ place }: { place: Place }) {
  return <Cameras key={place.id} place={place} cams={useMountainCams()} />;
}
export default function Webcam({ place }: { place: Place }) {
  return place.mountain ? <Mountain place={place} /> : <Beach place={place} />;
}
