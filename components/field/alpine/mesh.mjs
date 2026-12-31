// One immutable lattice in survey metres. The camera selects visible patches,
// never the direction of their rows. A turn, a change of light, or releasing
// a pointer must not rebuild mountains on a different set of screen rays.
import { clamp } from "./geo.mjs";
import { elevationLimits } from "./envelope.mjs";

export const side = 16;
export const joinStart = 1.55;
const capacity = 4096;

// Each row is an independent strip. Fixed-index primitive restart is always
// enabled in WebGL 2. The diagonal goes from (x,y) to (x+1,y+1).
export function strips() {
  const data = new Uint16Array(side * (2 * (side + 1) + 1) - 1);
  let i = 0;
  for (let y = 0; y < side; y++) {
    if (y) data[i++] = 65535;
    for (let x = 0; x <= side; x++) {
      data[i++] = (y + 1) * (side + 1) + x;
      data[i++] = y * (side + 1) + x;
    }
  }
  return data;
}

// The same focal length is used for moving and stationary views. Keep a
// minimum band wide enough that the corners of a splitting tile all fit
// inside the next, uncollapsed level (see joinStart in the vertex shader).
export function reach(view, compact) {
  const pitch = Math.abs(view.up[2]) / Math.hypot(view.up[2], view.forward[2]);
  const detail = clamp(0.108 * view.f + 24, 78, compact ? 92 : 138);
  return Math.max(52, detail * (0.67 + 0.33 * pitch));
}

// Reject whole tiles outside the perspective frustum. Bound the *volume*
// including the tallest possible summit and the drop of the outer ring.
// Never cull by a tile's center, which can hide a visible crest at a corner.
function clip(planes, i, view, axis, scale, factor, minZ, maxZ) {
  const { forward, eye } = view;
  const x = forward[0] * factor + axis[0] * scale;
  const y = forward[1] * factor + axis[1] * scale;
  const z = forward[2] * factor + axis[2] * scale;
  planes[i] = x;
  planes[i + 1] = y;
  planes[i + 2] = (z < 0 ? minZ - eye[2] : maxZ - eye[2]) * z;
  planes[i + 3] = Math.abs(x) + Math.abs(y);
  planes[i + 4] = z;
}

export function planSurface() {
  const blocks = new Float32Array(capacity * 3);
  const planes = new Float64Array(20);
  const limits = new Float64Array(2);
  const plan = { blocks, count: 0, reach: 0, floor: 0, stableFloor: 0, lastStep: 0 };
  let ex, ey, ez, radius, distanceSq, stableSq, ratioSq, cursor, terrain;

  function visit(x, y, half) {
    if (Math.max(Math.abs(x), Math.abs(y)) >= radius + half) return;
    const dx = x - ex,
      dy = y - ey;
    for (let i = 0; i < 20; i += 5) {
      if (dx * planes[i] + dy * planes[i + 1] + planes[i + 2] + half * planes[i + 3] < 0) return;
    }
    // Cull ground under the viewer and behind the lens before sending
    // it to the GPU. Only small patches need the tighter survey bounds.
    if (terrain && half <= 128 && elevationLimits(limits, terrain, x, y, half)) {
      for (let i = 0; i < 20; i += 5) {
        const z = planes[i + 4];
        const relief = (limits[z < 0 ? 0 : 1] - ez) * z;
        if (dx * planes[i] + dy * planes[i + 1] + relief + half * planes[i + 3] < 0) return;
      }
    }
    const ax = Math.max(0, Math.abs(dx) - half);
    const ay = Math.max(0, Math.abs(dy) - half);
    // Hold the far slopes on a second, resort-centred set of distances.
    // As the eye orbits the summit, detail can increase in the foreground
    // without dragging the resolution boundaries across the next valley.
    const sx = Math.max(0, Math.abs(x) - half);
    const sy = Math.max(0, Math.abs(y) - half);
    const nearest = Math.min(ax * ax + ay * ay + distanceSq, sx * sx + sy * sy + stableSq);
    // Subdivide by distance to the nearest point. A shared edge with a
    // coarser tile is therefore entirely beyond the child's join distance.
    if (half > side * 0.5 && (half > side * 0.5 * plan.lastStep || nearest < half * half * ratioSq)) {
      const r = half * 0.5;
      const u = dx < 0 ? r : -r,
        v = dy < 0 ? r : -r;
      visit(x + u, y + v, r);
      visit(x + u, y - v, r);
      visit(x - u, y + v, r);
      visit(x - u, y - v, r);
      return;
    }
    if (cursor >= blocks.length) return;
    blocks[cursor++] = x - half;
    blocks[cursor++] = y - half;
    blocks[cursor++] = (2 * half) / side;
  }

  /**
   * @typedef {{size:number,span:number,x?:number,y?:number,bounds?:Int16Array}} Survey
   * @param {{detail: Survey,range: Survey,core?: Survey,patch?: Survey}} [scene]
   */
  return function select(view, distance, range, outer, compact, scene) {
    const { eye, f, w, h, off, right, up, forward } = view;
    ex = eye[0];
    ey = eye[1];
    ez = eye[2];
    terrain =
      scene?.detail.bounds &&
      scene.range.bounds &&
      (!scene.core || scene.core.bounds) &&
      (!scene.patch || scene.patch.bounds)
        ? scene
        : null;
    radius = (outer || range) / 2;
    const pitch = Math.abs(forward[2]) / Math.hypot(forward[2], up[2]);
    plan.floor = Math.max(1, distance * (0.105 + pitch * 0.68));
    plan.stableFloor = Math.max(compact ? 6100 : 4900, distance * 0.94);
    stableSq = plan.stableFloor ** 2;
    distanceSq = plan.floor * plan.floor;
    const minZ = outer ? -4096 : -128;
    const maxZ = 2510;
    clip(planes, 0, view, right, (2 * f) / w, 1, minZ, maxZ);
    clip(planes, 5, view, right, (-2 * f) / w, 1, minZ, maxZ);
    clip(planes, 10, view, up, f / h, 1 - off / h, minZ, maxZ);
    clip(planes, 15, view, up, -f / h, off / h, minZ, maxZ);
    // The skyline has a finite measured spacing. Preserve an anchored
    // outer lattice even at grazing angles, without tessellating the
    // whole foreground at this resolution.
    plan.lastStep = 256;
    let ratio = reach(view, compact);
    // An extreme window aspect can expose more patches than the normal
    // view. Coarsen a complete cover rather than truncating any edge.
    for (;;) {
      ratioSq = ((2 * ratio) / side) ** 2;
      cursor = 0;
      visit(0, 0, 131072);
      if (cursor < blocks.length) break;
      if (plan.lastStep < 1024) plan.lastStep *= 2;
      else ratio *= 0.86;
    }
    plan.count = cursor / 3;
    plan.reach = ratio;
    return plan;
  };
}

export function terrainMesh(gl) {
  const vao = gl.createVertexArray();
  const strip = gl.createBuffer();
  const tiles = gl.createBuffer();
  const indices = strips();
  const select = planSurface();
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, strip);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
  gl.bindBuffer(gl.ARRAY_BUFFER, tiles);
  gl.bufferData(gl.ARRAY_BUFFER, capacity * 3 * Float32Array.BYTES_PER_ELEMENT, gl.DYNAMIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 12, 0);
  gl.vertexAttribDivisor(0, 1);
  gl.bindVertexArray(null);
  gl.bindBuffer(gl.ARRAY_BUFFER, null);

  return {
    render(view, params, paint, compact, scene) {
      const { blocks, count, reach, floor, stableFloor, lastStep } = select(
        view,
        params.terrainDistance,
        params.spans[1],
        params.outerSpan,
        compact,
        scene,
      );
      if (!count) return;
      params.meshReach = reach;
      params.meshFloor = floor;
      params.stableFloor = stableFloor;
      params.meshLast = lastStep;
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, tiles);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, blocks, 0, count * 3);
      gl.bindBuffer(gl.ARRAY_BUFFER, null);
      paint(params);
      gl.drawElementsInstanced(gl.TRIANGLE_STRIP, indices.length, gl.UNSIGNED_SHORT, 0, count);
      gl.bindVertexArray(null);
    },
    dispose() {
      gl.deleteVertexArray(vao);
      gl.deleteBuffer(strip);
      gl.deleteBuffer(tiles);
    },
  };
}
