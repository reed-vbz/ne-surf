// A deliberate pull and a short flick should both work. Distance is signed
// toward the available stop, so moving past the opposite edge can't toggle it.
export const snapDistance = 42;
export function settleSheet(distance: number, elapsedMs: number) {
  return distance >= snapDistance || (distance >= 24 && distance / Math.max(1, elapsedMs) >= 0.55);
}

export function followSheet(distance: number, travel: number) {
  const limit = Math.max(0, travel);
  return Math.max(0, Math.min(distance, limit));
}
