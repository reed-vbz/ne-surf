// Cosmetic choices only. Game results do not describe real activities.
// The same SI ceiling governs movement and the shortest plausible finish.
export const RIDE_MAX_MPS = 65 * 0.44704;
export const minimumRideMs = (metres: number) => Math.floor((1000 * metres) / RIDE_MAX_MPS);

export type Outfit = {
  sport: "ski" | "board";
  shell: number;
  pants: number;
  helmet: number;
  lens: number;
  stance: "regular" | "goofy";
};
export const defaultKit: Outfit = { sport: "ski", shell: 0, pants: 0, helmet: 0, lens: 0, stance: "regular" };
export type PersonalBest = {
  course: string;
  sport: Outfit["sport"];
  mode: "explore" | "gates";
  points: number;
  timeMs: number;
  medals: number;
  hits: number;
  gates: number;
};
export type RiderProfile = {
  member: string;
  name: string;
  revision: number;
  outfit: Outfit | null;
  bests: PersonalBest[];
  trails: number;
};
export type RideRequest = { mountain: string } & (
  | { action: "load" }
  | { action: "equip"; revision: number; outfit: Outfit }
  | { action: "finish"; result: PersonalBest }
);
export function improves(result: PersonalBest, previous?: PersonalBest) {
  return (
    !previous ||
    result.points > previous.points ||
    (result.points === previous.points && result.timeMs < previous.timeMs)
  );
}

export function gateCount(length: number) {
  return length < 14 ? 0 : Math.max(1, Math.min(90, Math.floor((length - 14) / 48)));
}
export function medalCount(hits: number, gates: number) {
  return gates === 0 ? 0 : hits === gates ? 3 : hits >= gates * 0.75 ? 2 : hits >= gates * 0.4 ? 1 : 0;
}
export type RideOperation = `ride-${RideRequest["action"]}` | "ride-export";
