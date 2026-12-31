// A tileable brush for the winter illustration only. RGB encodes a continuous
// value and its two slopes. It never enters the terrain, imagery or snow grids.
// Generate once per JS realm and let the GPU filter the grain at grazing angles.
let pixels;
export function winterBrush() {
  if (pixels) return pixels;
  let seed = 791237;
  const random = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) / 4294967296 - 0.5;
  };
  const side = 256;
  const field = new Float32Array(side * side);
  // Wrapped noise at four spatial frequencies. A different sampling angle
  // and repeat interval in the fragment shader break up the square pattern.
  for (const [width, weight] of [
    [16, 0.56],
    [32, 0.4],
    [64, 0.31],
    [128, 0.28],
  ]) {
    const a = Float32Array.from({ length: width * width }, random);
    const rate = width / side;
    for (let y = 0; y < side; ++y) {
      const fy = y * rate,
        v = Math.floor(fy),
        v1 = (v + 1) % width;
      const t = fy - v,
        b = t * t * (3 - 2 * t);
      for (let x = 0; x < side; ++x) {
        const fx = x * rate,
          u = Math.floor(fx),
          u1 = (u + 1) % width;
        const s = fx - u,
          r = s * s * (3 - 2 * s);
        const top = a[v * width + u] * (1 - r) + a[v * width + u1] * r;
        const bottom = a[v1 * width + u] * (1 - r) + a[v1 * width + u1] * r;
        field[y * side + x] += (top * (1 - b) + bottom * b) * weight;
      }
    }
  }
  const result = new Uint8ClampedArray(side * side * 4);
  for (let i = 0; i < field.length; ++i) {
    const x = i % side,
      row = i - x;
    const dx = field[row + ((x + 1) % side)] - field[row + ((x + side - 1) % side)];
    const dy = field[(i + side) % field.length] - field[(i + field.length - side) % field.length];
    result[i * 4] = 127.5 + field[i] * 244;
    result[i * 4 + 1] = 127.5 + dx * 372;
    result[i * 4 + 2] = 127.5 + dy * 372;
    result[i * 4 + 3] = 127.5 + random() * 255;
  }
  // Store a seamless height brush for the distant treetops in alpha.
  // Each crown has a rounded shoulder and an irregular boundary. These
  // are material details only, sampled inside the measured forest mask.
  const crowns = new Uint8Array(field.length);
  for (let i = 0; i < 1536; i++) {
    const x = (random() + 0.5) * side,
      y = (random() + 0.5) * side;
    const w = 3.72 + random() * 3.9,
      h = w * (1 + random() * 0.51);
    const peak = 180 + random() * 134;
    const edge = Math.ceil(Math.max(w, h));
    for (let a = -edge; a <= edge; a++)
      for (let b = -edge; b <= edge; b++) {
        const u = Math.floor(x) + a,
          v = Math.floor(y) + b;
        const d = ((u - x) / w) ** 2 + ((v - y) / h) ** 2;
        if (d >= 1) continue;
        const idx = (v & 255) * side + (u & 255);
        const tone = (1 - d) * peak + random() * 35;
        if (tone > crowns[idx]) crowns[idx] = Math.min(255, tone);
      }
  }
  for (let i = 0; i < crowns.length; i++)
    result[i * 4 + 3] = Math.round(0.88 * crowns[i] + 0.12 * result[i * 4 + 3]);
  pixels = new Uint8Array(result.buffer);
  return pixels;
}
