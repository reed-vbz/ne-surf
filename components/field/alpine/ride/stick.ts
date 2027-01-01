import { clamp } from "./course";

export type Finger = { action: string; x: number; y: number; from: number; turn: number; throttle: number };

// Passive centre for a resting thumb. Slow swipes get precision near centre,
// but a swipe beyond full lock moves the anchor so reversal is immediate.
export function analog(p: Finger, x: number, y: number, w: number, h: number) {
  const span = clamp(w * 0.165, 50, 92);
  const vertical = clamp(h * 0.115, 55, 90);
  p.x = clamp(p.x, x - span, x + span);
  p.y = clamp(p.y, y - vertical, y + vertical);
  const delta = (x - p.x) / span;
  const amount = clamp((Math.abs(delta) - 0.058) / 0.942, 0, 1);
  p.turn = Math.sign(delta) * amount * (0.62 + 0.38 * amount);
  const dy = (p.y - y) / vertical;
  p.throttle = Math.abs(dy) > (p.throttle ? 0.42 : 0.65) ? Math.sign(dy) : 0;
}
