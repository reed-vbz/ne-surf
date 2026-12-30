import { sampler, mix, smooth, ground } from "./geo.mjs";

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
export function falloff(p, x, y) {
  const a = Math.max(Math.abs(p.x - x), Math.abs(p.y - y)) / p.span;
  return 1 - smooth((a - 0.393) / 0.099);
}
// Keep the central trail survey and one adjacent ridge at most. Start each
// sample from the immutable local atlas, even after many focus changes.
export function improveRange(m, region) {
  if (region.span !== m.range.span) throw Error("Regional frame mismatch");
  const hasPatch = !!m.originalHeight;
  m.range = { span: region.span, size: region.size, lo: region.lo, hi: region.hi };
  const height = ground(m, m.localBytes, region.bytes);
  if (hasPatch) m.originalHeight = height;
  else m.height = height;
  for (const peak of m.near) peak.at[2] = m.height(...peak.at);
}

export function addPatch(m, p, core = false) {
  m.originalHeight ??= m.height;
  p.sample = sampler(p, p.bytes);
  if (core) m.core = p;
  else m.patch = p;
  const mixAt = (value, tile, x, y, weight) => {
    if (!tile || !weight) return value;
    const f = falloff(tile, x, y) * weight;
    return f ? mix(value, tile.sample(x - tile.x, y - tile.y), f) : value;
  };
  m.height = (x, y) => {
    const k = smooth((Math.max(Math.abs(x), Math.abs(y)) / m.detail.span - 0.422) / 0.073);
    const regional = mixAt(m.originalHeight(x, y), m.patch, x, y, k);
    return mixAt(regional, m.core, x, y, 1 - k);
  };
  for (const summit of [...m.near, ...m.stations]) summit.at[2] = m.height(...summit.at);
}
