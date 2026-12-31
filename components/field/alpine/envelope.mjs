// A tiny elevation envelope per 16 x 16 block of survey samples. Evaluate
// once during decode, never read back a texture or sample the CPU DEM on
// each pointer move. The array is 1/128 the size of the full height map.
const samples = 16;

export function envelope(bytes, size) {
  const stride = Math.ceil(size / samples);
  const bounds = new Int16Array(stride * stride * 2);
  let offset = 0;
  for (let y = 0; y < size; y += samples) {
    for (let x = 0; x < size; x += samples) {
      let low = 65535,
        high = 0;
      const right = Math.min(size, x + samples);
      const top = Math.min(size, y + samples);
      for (let row = y; row < top; ++row) {
        const end = 2 * (row * size + right);
        for (let i = 2 * (row * size + x); i < end; i += 2) {
          const n = (bytes[i] << 8) | bytes[i + 1];
          low = Math.min(low, n);
          high = Math.max(high, n);
        }
      }
      bounds[offset++] = Math.floor(low * 0.125 - 128) - 1;
      bounds[offset++] = Math.ceil(high * 0.125 - 128) + 1;
    }
  }
  return bounds;
}

// Conservatively include both sides of the bilinear sampling footprint,
// even at a survey edge. A patch crossing a blend boundary must include
// the bounds of both sources of its elevation.
function include(out, tile, x, y, half) {
  const { size, span, bounds } = tile;
  const stride = Math.ceil(size / samples);
  const scale = size / span;
  const u = ((x - (tile.x || 0)) * scale + 0.5 * size) / samples;
  const v = (((tile.y || 0) - y) * scale + 0.5 * size) / samples;
  const r = (half * scale + 1) / samples;
  const left = Math.max(0, Math.floor(u - r));
  const top = Math.max(0, Math.floor(v - r));
  const right = Math.min(stride - 1, Math.floor(u + r));
  const bottom = Math.min(stride - 1, Math.floor(v + r));
  let low = out[0],
    high = out[1];
  for (let row = top; row <= bottom; ++row) {
    const end = 2 * (row * stride + right);
    for (let i = 2 * (row * stride + left); i <= end; i += 2) {
      low = Math.min(low, bounds[i]);
      high = Math.max(high, bounds[i + 1]);
    }
  }
  out[0] = low;
  out[1] = high;
}

function layer(out, base, patch, x, y, half) {
  if (patch) {
    const edge = Math.max(Math.abs(x - patch.x), Math.abs(y - patch.y));
    if (edge - half <= 0.493 * patch.span) include(out, patch, x, y, half);
    if (edge + half < 0.392 * patch.span) return;
  }
  include(out, base, x, y, half);
}

export function elevationLimits(out, surveys, x, y, half) {
  const edge = Math.max(Math.abs(x), Math.abs(y));
  const { detail: local, range, core, patch: ridge } = surveys;
  if (edge + half >= 0.396 * range.span) return false;
  out[0] = Infinity;
  out[1] = -Infinity;
  if (edge - half <= 0.496 * local.span) layer(out, local, core, x, y, half);
  if (edge + half >= 0.421 * local.span) layer(out, range, ridge, x, y, half);
  return out[0] <= out[1];
}
