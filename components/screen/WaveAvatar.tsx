"use client";
/** Forecast-linked, indicative breaking profile. Only vertical distances are to scale. */
import { useId } from "react";
import { faceLabel } from "@/lib/display";
import { PROFILE, waveProfile, type WaveProfileInput } from "@/lib/waveProfile";
export type { WindLabel } from "@/lib/waveProfile";

export default function WaveAvatar(props: WaveProfileInput) {
  const id = useId();
  const v = waveProfile(props), { width, height, troughY, gaugeX, humanX } = PROFILE;
  const estimate = faceLabel(v.available ? props.faceFt : null);
  // Without a beach slope the shape is the model's generic profile; say so plainly rather than as an error.
  const heading = v.available && !v.flat && v.breaker === "unknown" ? "Model shape" : v.label;
  const foamWidth = Math.min(v.waveHeight * .16, 4 + v.roughness * 4);
  return (
    <svg viewBox={`0 0 ${width} ${height}`} width="100%" style={{ display: "block" }} role="img"
      aria-labelledby={`${id}-title ${id}-description`}>
      <title id={`${id}-title`}>{`${estimate} estimated face height · ${heading.toLowerCase()} · ${v.surface.toLowerCase()}`}</title>
      <desc id={`${id}-description`}>Wave height and the 1.75 meter person share a vertical scale. The horizontal distance is compressed. Shape is an illustrative model estimate, not an observation or a simulation of an individual wave.</desc>
      <defs>
        <linearGradient id={`${id}-water`} gradientUnits="userSpaceOnUse" x1="0" y1={v.crestY} x2="0" y2="153">
          <stop offset="0" stopColor="#a8e8e4" /><stop offset=".18" stopColor="#459fae" />
          <stop offset=".5" stopColor="#196377" /><stop offset="1" stopColor="#0b2e46" />
        </linearGradient>
        <linearGradient id={`${id}-foam`} x1="0" y1="0" x2="1" y2="1">
          <stop stopColor="#eefbf9" /><stop offset="1" stopColor="#c3e0df" stopOpacity=".12" />
        </linearGradient>
        <clipPath id={`${id}-clip`}><path d={v.waterPath} /></clipPath>
      </defs>
      <style>{`.nesurf-wave-foam{animation:nesurf-foam-flow linear infinite}@keyframes nesurf-foam-flow{to{stroke-dashoffset:-32}}@media(prefers-reduced-motion:reduce){.nesurf-wave-foam{animation:none}}`}</style>
      <text x="14" y="19" fill="#deeff0" fontSize="11" fontWeight="700" letterSpacing=".06em">{heading.toUpperCase()}</text>
      <text x="346" y="19" textAnchor="end" fill="#96b6c2" fontSize="9">{v.windKnown ? `${props.wind.replaceAll("-", " ")} · ${Math.round(props.windKts!)} kt` : "Wind unavailable"}</text>
      <text x="14" y="32" fill="#8faebb" fontSize="9">{v.period !== null ? `${Math.round(v.period)} s · ` : ""}Model estimate</text>
      {/* Quiet scale guides stay fixed; the forecast height never pulses with animation. */}
      <line x1="14" x2="344" y1={troughY} y2={troughY} stroke="#7594a1" strokeOpacity=".32" />
      {v.available && <>
        <path d={v.waterPath} fill={`url(#${id}-water)`} />
        <g clipPath={`url(#${id}-clip)`} fill="none">
          {[.24,.49,.72].map((f) => <path key={f} d={`M 25,${troughY+2} C 94,${troughY+2} 127,${troughY-v.waveHeight*f} 151,${troughY-v.waveHeight*f} S 185,${troughY+6} 247,${troughY+6}`} stroke="#a6d9dd" strokeWidth=".6" opacity=".13" />)}
          {v.roughness > 0 && <path d={v.surfacePath} stroke="#e4f2ed" strokeWidth={1+v.roughness*3} strokeDasharray="1 4 3 6 2 5" opacity={v.roughness * .65} />}
          {v.foamPath && <>
            <path d={v.foamPath} stroke={`url(#${id}-foam)`} strokeWidth={foamWidth * 2.2} opacity=".55" strokeLinecap="round" />
            <path d={v.foamPath} stroke="#e8f5f0" strokeWidth={foamWidth} opacity=".85" strokeLinecap="round" />
            <path d={v.foamPath} className={v.duration ? "nesurf-wave-foam" : undefined} style={{ animationDuration: `${v.duration ?? 4}s` }} stroke="#fff" strokeWidth={foamWidth * .7} strokeDasharray="2 3 5 4 1 5 3 9" strokeLinecap="round" opacity=".8" />
          </>}
        </g>
        <path d={v.surfacePath} fill="none" stroke="#b3dddf" strokeWidth="1.1" strokeOpacity=".85" strokeLinejoin="round" />
        {/* The gauge spans the actual drawn crest and trough, not mean sea level. */}
        <path d={`M ${gaugeX-4},${v.crestY} h 8 M ${gaugeX},${v.crestY} V ${troughY} M ${gaugeX-4},${troughY} h 8`} fill="none" stroke="#a8c2cb" strokeWidth=".8" />
        <text x={gaugeX+7} y={v.crestY-6} fontSize="11" fontWeight="700" fill="#eaf4f5">{estimate}</text>
      </>}
      {!v.available && <text x="100" y="95" fontSize="12" fill="#94adb8">Wave data unavailable</text>}
      {/* Crown at -100 and feet at 0 make the full silhouette exactly HUMAN_M tall. */}
      <g transform={`translate(${humanX},${troughY}) scale(${v.humanHeight/100})`} fill="#d4e1e5">
        <circle cx="0" cy="-91" r="9" />
        <path d="M -6,-79 Q 0,-82 6,-79 L 11,-75 16,-47 Q 17,-42 13,-42 L 7,-63 7,-42 6,0 1,0 0,-37 -1,0 -6,0 -7,-42 -7,-63 -13,-42 Q -17,-42 -16,-47 L -11,-75 Z" />
      </g>
      <text x={humanX} y="151" fontSize="8" fill="#aac0c8" textAnchor="middle">1.75 m / 5′9″</text>
      <text x="14" y="169" fill="#94adb8" fontSize="9">Height to scale · shape indicative</text>
    </svg>
  );
}
