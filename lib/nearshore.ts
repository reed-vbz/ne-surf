/**
 * Join the worker's ray-traced nearshore coefficients (public/cache/nearshore/spots.json, written by
 * `python -m nesurf.nearshore run`) onto the swell trains the score engine builds from WW3.
 *
 * The worker computes one K² per WW3 partition (swell 1-3 + wind sea) at each step; trains are matched by
 * kind, then by nearest (period, direction), so a missing partition on either side never shifts the others.
 */
import type { NearshoreRecord } from "./cache";
import type { SwellTrain } from "./quality/types";

const angle = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);

export function attachK2(trains: SwellTrain[], rec: NearshoreRecord | null): SwellTrain[] {
  if (!rec || !rec.trains.length) return trains;
  const pool = [...rec.trains];
  return trains.map((t) => {
    let best = -1, bestCost = Infinity;
    pool.forEach((n, i) => {
      if (n.kind !== t.kind) return;
      const cost = Math.abs(n.tp - t.tp) / Math.max(t.tp, 1) + angle(n.dp, t.dp) / 90;
      if (cost < bestCost) { bestCost = cost; best = i; }
    });
    if (best < 0 || bestCost > 0.5) return t;
    const [n] = pool.splice(best, 1);
    return { ...t, k2: n.k2 };
  });
}
