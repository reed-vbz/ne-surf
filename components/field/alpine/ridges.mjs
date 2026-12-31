import { sampler, ground, visible } from "./geo.mjs";

// At an overlook the aim can be inside the resort even though most of
// the image is the next mountain. Use the existing single neighboring
// survey slot for a prominent, visible summit. Never chase the bearing
// by switching surveys from frame to frame. An explicit visit still
// gets priority over this optional refinement.
export function overlook(m, view) {
  if (m.patch || !view) return;
  for (const p of m.near) {
    if (!p.detailed || Math.max(Math.abs(p.x), Math.abs(p.y)) < 0.428 * m.detail.span) continue;
    const [x, y, z] = view.project(p.at);
    if (z < 480 || z > 14000 || x < 0 || x > view.w || y < 0 || y > view.h) continue;
    // Use the size of the actual mountain in this frame. A tiny ski
    // hill several valleys away isn't worth downloading a full survey.
    if (p.relief * view.f < 0.045 * view.h * z) continue;
    if (visible(view, p.at, m)) return p.id;
  }
}

// Catalogues share a global Mercator frame. Convert each tile back into
// the current resort's local east/north metres before sampling or drawing.
export function placePatch(meta, m) {
  const [u, v, side] = m.frame;
  const unit = m.detail.span / side;
  return {
    ...meta,
    x: (meta.frame[0] - u) * unit,
    y: (v - meta.frame[1]) * unit,
    span: meta.frame[2] * unit,
  };
}
// Keep the central trail survey and one adjacent ridge at most. Start each
// sample from the immutable local atlas, even after many focus changes.
export function improveRange(m, region) {
  if (region.span !== m.range.span) throw Error("Regional frame mismatch");
  const hasPatch = !!m.originalHeight;
  m.range = { span: region.span, size: region.size, lo: region.lo, hi: region.hi, bounds: region.bounds };
  const height = ground(m, m.localBytes, region.bytes);
  if (hasPatch) m.originalHeight = height;
  else m.height = height;
  for (const peak of [...m.near, ...m.stations]) peak.at[2] = m.height(...peak.at);
}

export function addPatch(m, p, core = false) {
  m.originalHeight ??= m.height;
  p.sample = sampler(p, p.bytes);
  if (core) m.core = p;
  else m.patch = p;
  m.height = (x, y) => m.originalHeight(x, y, m);
  for (const summit of [...m.near, ...m.stations]) summit.at[2] = m.height(...summit.at);
}
