import { type XYZ } from "./course";
import { color, cross, sub, unit, add } from "./gl";

// Local bind pose. Each ring is [height, radius x, radius y, x, y].
// Articulation is a small matrix palette, no per-frame mesh rebuild.
type Ring = [number, number, number, number?, number?];
type Dye = number | string;
const ink = "#162231",
  carbon = "#26394a",
  steel = "#8398a7",
  sole = "#101925",
  light = "#d9e4ec";
export const B = { torso: 0, head: 1, hip: 2, base: 3, left: 4, right: 11 };
export function sew(board: boolean) {
  const verts: number[] = [];
  let bone = 0;
  const vertex = (p: XYZ, n: XYZ, c: XYZ, s: number) => {
    verts.push(...p, ...n, ...c, s, bone);
  };
  function loft(rings: Ring[], dyes: Dye[], s = 0, segments = 16, along = false, arc = Math.PI) {
    const xyz = (r: Ring, i: number): XYZ => {
      const a = arc * ((i * 2) / segments - 1);
      const x = r[1] * Math.sin(a) + (r[3] || 0),
        v = r[2] * Math.cos(a) + (r[4] || 0);
      return along ? [x, r[0], v] : [x, v, r[0]];
    };
    const layer = rings.map((r) => Array.from({ length: segments + 1 }, (_, i) => xyz(r, i)));
    const normals = layer.map((row, j) => {
      const before = layer[Math.max(0, j - 1)],
        after = layer[Math.min(rings.length - 1, j + 1)];
      return row.map((p, i) => {
        const tangent = sub(xyz(rings[j], i + 1), xyz(rings[j], i - 1));
        const normal = cross(sub(after[i], before[i]), tangent);
        return unit(along ? [-normal[0], -normal[1], -normal[2]] : normal);
      });
    });
    for (let j = 1; j < layer.length; j++) {
      const dye = dyes[Math.min(j - 1, dyes.length - 1)];
      const c: XYZ = typeof dye === "number" ? [-dye - 1, 0, 0] : color(dye);
      for (let i = 0; i < segments; i++) {
        const a = layer[j - 1],
          b = layer[j],
          an = normals[j - 1],
          bn = normals[j];
        vertex(a[i], an[i], c, s);
        vertex(b[i], bn[i], c, s);
        vertex(b[i + 1], bn[i + 1], c, s);
        vertex(a[i], an[i], c, s);
        vertex(b[i + 1], bn[i + 1], c, s);
        vertex(a[i + 1], an[i + 1], c, s);
      }
    }
  }
  function band(z: number, u: number, v: number, h: number, d: Dye, x = 0, y = 0, s = 0, seg = 12) {
    loft(
      [
        [z, 0.001, 0.001, x, y],
        [z, u * 0.94, v * 0.94, x, y],
        [z + h * 0.15, u, v, x, y],
        [z + h * 0.9, u, v, x, y],
        [z + h, u * 0.92, v * 0.92, x, y],
        [z + h, 0.001, 0.001, x, y],
      ],
      [d],
      s,
      seg,
    );
  }
  function stick(a: XYZ, b: XYZ, w: number, dye: Dye, s = 0.2) {
    const dir = unit(sub(b, a)),
      e = unit(cross(dir, Math.abs(dir[2]) < 0.8 ? [0, 0, 1] : [0, 1, 0])),
      f = cross(dir, e);
    const c: XYZ = typeof dye === "number" ? [-dye - 1, 0, 0] : color(dye);
    const offset = (t: number): XYZ =>
      add([0, 0, 0], add([e[0] * Math.cos(t), e[1] * Math.cos(t), e[2] * Math.cos(t)], f, Math.sin(t)));
    for (let i = 0; i < 6; i++) {
      const na = offset((i * Math.PI) / 3),
        nb = offset(((i + 1) * Math.PI) / 3);
      const v = (p: XYZ, n: XYZ) => vertex(add(p, n, w), n, c, s);
      v(a, na);
      v(a, nb);
      v(b, nb);
      v(a, na);
      v(b, nb);
      v(b, na);
    }
  }
  bone = B.torso;
  // Storm shell, slightly gathered at the waist. Color blocking reads
  // clearly from behind at chase-camera distance.
  loft(
    [
      [-0.073, 0.02, 0.01],
      [-0.072, 0.218, 0.17],
      [-0.051, 0.22, 0.169],
      [0.002, 0.205, 0.156],
      [0.027, 0.204, 0.159],
      [0.153, 0.17, 0.151],
      [0.267, 0.197, 0.145],
      [0.333, 0.212, 0.152],
      [0.36, 0.217, 0.15],
      [0.414, 0.218, 0.141],
      [0.462, 0.205, 0.122],
      [0.494, 0.146, 0.108],
      [0.497, 0.003, 0.003],
    ],
    [ink, 4, 4, 0, 0, 0, 0, 5, 4, 4, 4, ink],
    0,
    24,
  );
  // Hood and collar
  loft(
    [
      [0.292, 0.059, 0.044, 0, -0.136],
      [0.36, 0.154, 0.08, 0, -0.141],
      [0.46, 0.196, 0.11, 0, -0.08],
      [0.526, 0.161, 0.147, 0, -0.007],
      [0.541, 0.147, 0.138],
      [0.545, 0.118, 0.114],
    ],
    [4, 4, 0, 0, 5],
    0,
    20,
  );
  band(0.45, 0.111, 0.107, 0.134, ink);
  stick([0, 0.155, -0.051], [0, 0.151, 0.38], 0.005, ink);
  stick([0, 0.151, 0.38], [0, 0.133, 0.52], 0.006, ink);
  // Water-resistant breast pocket, contrasting pulls, woven summit patch.
  stick([0.107, 0.126, 0.345], [0.106, 0.123, 0.226], 0.007, ink);
  stick([0.106, 0.129, 0.34], [0.11, 0.134, 0.302], 0.005, light, 0.52);
  stick([0.003, 0.151, 0.475], [0.011, 0.159, 0.431], 0.007, steel, 0.6);
  stick([-0.138, 0.115, 0.355], [-0.105, 0.133, 0.397], 0.006, 6);
  stick([-0.105, 0.133, 0.397], [-0.072, 0.144, 0.355], 0.006, 6);
  stick([-0.129, 0.124, 0.355], [-0.092, 0.139, 0.367], 0.004, 6);
  for (const q of [-1, 1]) {
    stick([q * 0.125, 0.115, 0.048], [q * 0.102, 0.136, 0.19], 0.005, ink);
    stick([q * 0.102, 0.138, 0.19], [q * 0.11, 0.137, 0.166], 0.004, light);
    stick([q * 0.051, 0.142, 0.466], [q * 0.046, 0.148, 0.399], 0.003, ink);
    stick([q * 0.046, 0.148, 0.399], [q * 0.043, 0.152, 0.383], 0.004, steel);
    stick([q * 0.042, -0.149, -0.025], [q * 0.035, -0.152, 0.281], 0.003, 4);
  }
  // Reflective yoke, curved waist seams and contrasting taped zipper.
  // Attached to the shell joint, with no extra draw call during a turn.
  for (const q of [-1, 1]) {
    stick([q * 0.029, -0.152, 0.305], [q * 0.125, -0.12, 0.312], 0.006, 5, 0.33);
    stick([q * 0.125, -0.12, 0.312], [q * 0.187, -0.07, 0.347], 0.006, 5, 0.33);
    stick([q * 0.133, -0.105, 0.28], [q * 0.1, -0.124, 0.148], 0.004, 4);
    stick([q * 0.1, -0.125, 0.148], [q * 0.151, -0.112, -0.003], 0.004, 4);
    stick([q * 0.138, -0.105, -0.026], [q * 0.008, -0.173, -0.033], 0.004, 7, 0.25);
  }
  stick([-0.078, -0.15, 0.061], [0.083, -0.15, 0.061], 0.005, ink);
  stick([0.069, -0.149, 0.061], [0.071, -0.152, 0.039], 0.006, 6);
  // Small geometric summit patch on the back.
  stick([-0.062, -0.145, 0.192], [0, -0.154, 0.271], 0.009, 6);
  stick([0, -0.154, 0.271], [0.055, -0.145, 0.192], 0.009, 6);
  stick([-0.041, -0.153, 0.197], [0.018, -0.153, 0.211], 0.008, 6);
  bone = B.hip;
  loft(
    [
      [-0.14, 0.077, 0.069],
      [-0.112, 0.163, 0.112],
      [-0.04, 0.194, 0.144],
      [0.061, 0.175, 0.122],
      [0.081, 0.057, 0.067],
    ],
    [1],
    0,
    18,
  );
  bone = B.head;
  // Neck gaiter, hard shell with rolled lip, inset mirrored visor and strap.
  loft(
    [
      [-0.122, 0.077, 0.086],
      [-0.094, 0.09, 0.125, 0, 0.014],
      [0.003, 0.118, 0.127],
      [0.11, 0.101, 0.112],
      [0.12, 0.003, 0.003],
    ],
    [sole, carbon, ink],
    0.1,
  );
  loft(
    [
      [-0.041, 0.114, 0.125, 0, -0.006],
      [-0.019, 0.132, 0.154],
      [0.059, 0.136, 0.159],
      [0.102, 0.125, 0.15],
      [0.143, 0.103, 0.13],
      [0.17, 0.072, 0.091],
      [0.183, 0.03, 0.046],
      [0.186, 0.001, 0.001],
    ],
    [ink, 2, 2, 2, 2, 2, 2],
    0.35,
    26,
  );
  loft(
    [
      [-0.002, 0.136, 0.157],
      [0.039, 0.14, 0.162],
    ],
    [7],
    0,
    24,
  );
  loft(
    [
      [-0.034, 0.129, 0.169],
      [0.012, 0.146, 0.176],
      [0.071, 0.139, 0.171],
    ],
    [ink],
    0.3,
    20,
    false,
    1.31,
  );
  loft(
    [
      [-0.027, 0.128, 0.174],
      [0.012, 0.148, 0.181],
      [0.06, 0.142, 0.176],
    ],
    [3],
    1,
    32,
    false,
    1.22,
  );
  loft(
    [
      [0.059, 0.105, 0.158],
      [0.069, 0.137, 0.191],
      [0.077, 0.13, 0.159],
    ],
    [2],
    0.4,
    16,
    false,
    1.22,
  );
  for (const q of [-1, 1]) {
    band(-0.074, 0.021, 0.045, 0.107, ink, q * 0.113, -0.008, 0.2, 10);
    stick([q * 0.045, -0.114, 0.149], [q * 0.044, -0.07, 0.171], 0.006, 7);
    stick([q * 0.077, 0.049, 0.164], [q * 0.072, 0.091, 0.151], 0.006, 7);
    // Twin helmet vents and the buckle of the goggle strap.
    stick([q * 0.047, 0.051, 0.176], [q * 0.042, 0.091, 0.16], 0.005, 7);
    band(0.002, 0.009, 0.032, 0.035, steel, q * 0.139, -0.024, 0.3, 8);
    band(0.009, 0.01, 0.024, 0.021, ink, q * 0.14, -0.024, 0.22, 8);
  }
  stick([-0.034, -0.158, 0.057], [0, -0.153, 0.098], 0.006, 7);
  stick([0, -0.153, 0.098], [0.034, -0.158, 0.057], 0.006, 7);
  function plank(half: number, length: number) {
    // Sidecut, upturned shovel, camber, binding pads, inlaid tips.
    const rings: Ring[] = [
      [-1, 0.035, 0.004],
      [-0.993, 0.57, 0.011],
      [-0.967, 0.87, 0.016],
      [-0.917, 1, 0.018],
      [-0.83, 0.99, 0.018],
      [-0.725, 0.97, 0.018],
      [-0.698, 0.959, 0.018],
      [-0.54, 0.936, 0.018],
      [-0.49, 0.916, 0.018],
      [0, 0.854, 0.019],
      [0.39, 0.91, 0.019],
      [0.43, 0.92, 0.018],
      [0.68, 0.99, 0.018],
      [0.72, 1, 0.018],
      [0.855, 1.04, 0.018],
      [0.94, 0.964, 0.016],
      [0.98, 0.66, 0.012],
      [1, 0.03, 0.006],
    ];
    loft(
      rings.map(([y, w, h]): Ring => [
        y * length,
        w * half,
        h,
        0,
        0.02 + Math.pow(Math.max(0, Math.abs(y) - 0.796) / 0.204, 2) * (y < 0 && !board ? 0.037 : 0.096),
      ]),
      [sole, 0, 0, ink, ink, 6, ink, 0, 4, ink, 6, 2, 0, ink, 0, 0, ink],
      0.38,
      12,
      true,
    );
  }
  if (board) {
    bone = B.base;
    plank(0.147, 0.802);
  }
  for (const side of [B.left, B.right]) {
    bone = side;
    if (!board) plank(0.061, 0.914);
    band(0.039, 0.063, 0.175, 0.049, sole);
    if (board) {
      // Ankle support, heel cup and ratchet straps.
      loft(
        [
          [0.051, 0.073, 0.07, 0, -0.072],
          [0.094, 0.083, 0.073, 0, -0.076],
          [0.188, 0.067, 0.047, 0, -0.099],
          [0.254, 0.063, 0.034, 0, -0.109],
          [0.27, 0.032, 0.016, 0, -0.113],
        ],
        [4, ink, carbon, 0],
        0.24,
        12,
      );
      band(0.132, 0.078, 0.113, 0.04, carbon, 0, 0.035, 0.28, 10);
      band(0.145, 0.078, 0.112, 0.009, 5, 0, 0.035, 0.3, 10);
    } else {
      // Bindings sit over the heel and toe rather than a floating boot.
      band(0.043, 0.053, 0.056, 0.042, carbon, 0, 0.195, 0.34);
      band(0.081, 0.047, 0.036, 0.039, steel, 0, 0.188, 0.37, 10);
      band(0.054, 0.055, 0.049, 0.103, carbon, 0, -0.132, 0.28, 10);
      band(0.152, 0.042, 0.053, 0.015, 4, 0, -0.125, 0.39, 10);
    }
    loft(
      [
        [0.064, 0.057, 0.143, 0, 0.018],
        [0.097, 0.063, 0.163, 0, 0.031],
        [0.141, 0.064, 0.136, 0, 0.017],
        [0.196, 0.06, 0.079, 0, -0.025],
        [0.28, 0.065, 0.069, 0, -0.027],
        [0.296, 0.057, 0.065, 0, -0.027],
      ],
      [ink, carbon, ink, ink, carbon],
      0.22,
      12,
    );
    band(0.115, 0.064, 0.115, 0.018, light, 0, 0.053, 0.33, 10);
    band(0.16, 0.068, 0.093, 0.031, 4, 0, -0.002, 0.35, 10);
    for (const z of [0.185, 0.213]) {
      band(z, 0.068, 0.085, 0.012, steel, 0, -0.019, 0.52, 10);
      band(z - 0.004, 0.027, 0.013, 0.019, ink, 0, 0.064, 0.34, 8);
    }
    bone = side + 1;
    loft(
      [
        [-0.019, 0.066, 0.082],
        [0.026, 0.074, 0.087],
        [0.117, 0.099, 0.101],
        [0.146, 0.084, 0.091],
        [0.178, 0.093, 0.098],
        [0.265, 0.079, 0.086],
        [0.374, 0.082, 0.092],
        [0.406, 0.034, 0.039],
      ],
      [carbon, 1, 1, 1, 1, 1, 1],
      0,
      14,
    );
    band(0.123, 0.098, 0.1, 0.024, carbon, 0, 0, 0.15, 14);
    band(0.125, 0.099, 0.101, 0.007, 5, 0, 0, 0.2, 14);
    bone = side + 2;
    loft(
      [
        [-0.067, 0.024, 0.032],
        [-0.046, 0.074, 0.078, 0, 0.013],
        [0.048, 0.092, 0.095],
        [0.151, 0.102, 0.108],
        [0.329, 0.098, 0.105],
        [0.389, 0.078, 0.082],
        [0.431, 0.031, 0.041],
      ],
      [1, 1, 1, 1, 1, 1],
      0,
      14,
    );
    // Bonded thigh pocket and low-profile pull.
    const outer = side === B.left ? -1 : 1;
    stick([outer * 0.088, -0.062, 0.13], [outer * 0.093, -0.05, 0.271], 0.007, carbon);
    stick([outer * 0.093, -0.05, 0.271], [outer * 0.09, -0.057, 0.239], 0.005, steel, 0.48);
    bone = side + 3;
    loft(
      [
        [-0.083, 0.017, 0.015],
        [-0.057, 0.072, 0.078],
        [0.008, 0.096, 0.115],
        [0.084, 0.094, 0.112],
        [0.112, 0.09, 0.103],
        [0.133, 0.088, 0.102],
        [0.184, 0.085, 0.096],
        [0.26, 0.073, 0.091],
        [0.315, 0.062, 0.067],
        [0.338, 0.039, 0.037],
      ],
      [4, 4, 4, 4, 5, 0, 0, 4, 4],
      0,
      14,
    );
    bone = side + 4;
    loft(
      [
        [-0.044, 0.056, 0.049],
        [0.009, 0.081, 0.083],
        [0.114, 0.075, 0.076],
        [0.203, 0.065, 0.068],
        [0.232, 0.061, 0.061],
        [0.258, 0.053, 0.046],
      ],
      [4, 0, 0, 4, ink],
      0,
      14,
    );
    band(0.194, 0.071, 0.072, 0.032, ink, 0, 0, 0.18, 10);
    bone = side + 5;
    band(-0.057, 0.057, 0.058, 0.076, sole);
    loft(
      [
        [-0.021, 0.045, 0.043],
        [0.066, 0.059, 0.065],
        [0.127, 0.052, 0.054],
        [0.156, 0.018, 0.022],
      ],
      [ink, carbon, ink],
      0.15,
      12,
    );
    const q = side === B.left ? -1 : 1;
    // Side gusset and thumb with a curved grip.
    loft(
      [
        [0.006, 0.009, 0.014, 0.034 * q, 0],
        [0.045, 0.026, 0.031, 0.054 * q, 0.012],
        [0.082, 0.022, 0.026, 0.058 * q, 0.028],
        [0.097, 0.008, 0.013, 0.046 * q, 0.036],
      ],
      [ink, carbon, ink],
      0.07,
      10,
    );
    band(0.027, 0.06, 0.063, 0.012, 4, 0, 0, 0.13, 12);
    if (!board) {
      bone = side + 6;
      band(-0.065, 0.018, 0.018, 0.18, ink);
      band(0.08, 0.009, 0.009, 0.9, carbon, 0, 0, 0.5, 6);
      band(0.73, 0.01, 0.01, 0.21, 0, 0, 0, 0.54, 6);
      band(0.94, 0.041, 0.041, 0.016, ink, 0, 0, 0.1, 9);
      band(0.96, 0.006, 0.006, 0.065, steel, 0, 0, 0.63, 6);
    }
  }
  return new Float32Array(verts);
}
