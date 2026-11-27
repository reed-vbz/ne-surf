import type { ScoreBreakdown } from "./quality/types";
import type { BreakerType } from "./quality/breaking";

export type WindLabel = "offshore" | "glassy" | "cross" | "cross-off" | "cross-on" | "onshore" | "unknown";
export interface WaveProfileInput {
  faceFt: number;
  tpS: number | null;
  wind: WindLabel;
  windKts: number | null;
  nearshore: ScoreBreakdown["nearshore"] | null;
}

export const HUMAN_M = 1.75;
export const PROFILE = { width: 360, height: 180, troughY: 136, maxHeight: 88, crestX: 148, gaugeX: 258, humanX: 319 };
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** An illustrative profile driven by the existing forecast, not a resolved wave.
 * Both heights share one vertical scale. The horizontal section is compressed.
 * Wind controls texture only: it cannot turn a spilling beach into a barrel.
 */
export function waveProfile(input: WaveProfileInput) {
  const available = Number.isFinite(input.faceFt) && input.faceFt >= 0;
  const faceM = available ? input.faceFt * .3048 : 0;
  const scale = PROFILE.maxHeight / Math.max(2.2, faceM);
  const waveHeight = faceM * scale, humanHeight = HUMAN_M * scale;
  const flat = available && input.faceFt < .5;
  const n = input.nearshore;
  const breaker: BreakerType = available && !flat && n && n.xi !== null && Number.isFinite(n.xi) && n.xi >= 0
    ? n.breaker : "unknown";
  const label = !available ? "Wave unavailable" : flat ? "Flat" : {
    spilling: "Spilling", plunging: "Plunging", surging: "Surging", unknown: "Shape uncertain",
  }[breaker];
  const windKnown = input.wind !== "unknown" && input.windKts !== null && Number.isFinite(input.windKts) && input.windKts >= 0;
  // Visual texture strength, not a prediction of individual ripple amplitudes.
  const exposure = { offshore: .25, glassy: 0, "cross-off": .4, cross: .65, "cross-on": .85, onshore: 1, unknown: 0 }[input.wind];
  const roughness = windKnown ? clamp((input.windKts! - 3) / 22, 0, 1) * exposure : 0;
  const surface = !windKnown ? "Wind unavailable" : roughness > .45 ? "Choppy" : roughness > .15 ? "Textured" : "Light texture";
  const period = input.tpS !== null && Number.isFinite(input.tpS) && input.tpS > 0 ? input.tpS : null;
  const duration = period === null ? null : clamp(period / 2, 2, 7);
  const y = (z: number) => +(PROFILE.troughY - z * waveHeight).toFixed(3);
  const p = (x: number, z: number) => `${x},${y(z)}`;
  const crestY = y(1);
  const back = `M ${p(14,0)} C ${p(63,0)} ${p(86,.16)} ${p(108,.52)} C ${p(124,.83)} ${p(134,1)} ${p(148,1)}`;
  let front: string, foamPath = "";
  if (breaker === "plunging") {
    front = `C ${p(168,1)} ${p(187,.94)} ${p(191,.78)} C ${p(195,.64)} ${p(189,.55)} ${p(183,.49)} C ${p(177,.67)} ${p(167,.74)} ${p(158,.64)} C ${p(146,.46)} ${p(172,.07)} ${p(228,0)}`;
    foamPath = `M ${p(143,.99)} C ${p(165,1)} ${p(188,.94)} ${p(191,.78)} C ${p(195,.64)} ${p(189,.55)} ${p(183,.49)}`;
  } else if (breaker === "spilling") {
    front = `C ${p(161,1)} ${p(168,.80)} ${p(175,.54)} C ${p(184,.21)} ${p(199,.035)} ${p(232,0)}`;
    foamPath = `M ${p(146,.97)} C ${p(163,.94)} ${p(165,.73)} ${p(176,.48)} C ${p(186,.20)} ${p(202,.045)} ${p(230,.01)}`;
  } else if (breaker === "surging") {
    front = `C ${p(171,1)} ${p(184,.89)} ${p(193,.53)} C ${p(203,.19)} ${p(220,.025)} ${p(241,0)}`;
  } else {
    front = `C ${p(164,1)} ${p(174,.79)} ${p(185,.35)} C ${p(196,.06)} ${p(214,0)} ${p(237,0)}`;
  }
  const surfacePath = `${back} ${front}`;
  return { available, flat, faceM, scale, waveHeight, humanHeight, crestY, breaker, label, roughness, surface, windKnown, period, duration,
    surfacePath, foamPath,
    waterPath: `${surfacePath} L 360,136 L 360,153 L 0,153 L 0,136 Z`,
  };
}
