import { clamp } from "./geo.mjs";

// North-up view into the exact same local metre grid as the 3D chart.
// Keep the footprint still while the user aims, even right at an edge.
export function footprint(m, target) {
  const [x, y] = m.center;
  const reach = Math.max(Math.abs(target[0] - x), Math.abs(target[1] - y));
  const span = Math.min(m.range.span * 0.8, Math.max(450, m.extent * 1.52, reach * 2.6));
  return {
    x,
    y,
    span,
    point: (u, v) => [x + (u - 0.5) * span, y + (0.5 - v) * span],
    fraction: (a, b) => [0.5 + (a - x) / span, 0.5 - (b - y) / span],
  };
}

// Only the initial tap snaps. Keep the rest of a drag continuous, even
// across adjacent stations on small hills.
export function stationTarget(point, stations, radius) {
  let closest = point;
  for (const { at } of stations) {
    const distance = Math.hypot(at[0] - point[0], at[1] - point[1]);
    if (distance < radius) {
      radius = distance;
      closest = at;
    }
  }
  return closest;
}

// Keep a single relief image (256 KiB) while the overview is open. Switching
// trails only repaints ink, with no new survey reads or resized canvas.
const n = 256;
export function relief(ctx, m, frame) {
  const stride = n + 2;
  const rgba = ctx.createImageData(n, n),
    data = rgba.data;
  const metres = frame.span / n,
    dem = new Float32Array(stride * stride);
  let lo = Infinity,
    hi = -Infinity;
  for (let j = 0; j < stride; j++) {
    const y = frame.y + ((n + 1) * 0.5 - j) * metres;
    for (let i = 0; i < stride; i++) {
      const z = m.height(frame.x + (i - (n + 1) * 0.5) * metres, y);
      dem[j * stride + i] = z;
      lo = Math.min(lo, z);
      hi = Math.max(hi, z);
    }
  }
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const k = (j + 1) * stride + i + 1;
      const z = dem[k],
        h = (z - lo) / Math.max(1, hi - lo);
      const slope = (dem[k + 1] - dem[k - 1] + dem[k + stride] - dem[k - stride]) / (2 * metres);
      const c = clamp(0.43 * h + slope * 0.47 + 0.13, 0, 1);
      const at = 4 * (j * n + i);
      data[at] = 9 + 86 * c;
      data[at + 1] = 21 + 105 * c;
      data[at + 2] = 32 + 116 * c;
      data[at + 3] = 255;
    }
  return rgba;
}

function draw(tile, m, frame, selected, trails, base) {
  if (tile.width !== n || tile.height !== n) tile.width = tile.height = n;
  const ctx = tile.getContext("2d");
  if (!ctx) return null;
  if (!base || base.span !== frame.span || base.height !== m.height || base.range !== m.range) {
    base = { span: frame.span, height: m.height, range: m.range, image: relief(ctx, m, frame) };
  }
  ctx.putImageData(base.image, 0, 0);
  const metres = frame.span / n;
  function lines(rows, match, stroke, width) {
    ctx.beginPath();
    for (const row of rows) {
      if (match && row[0] !== match) continue;
      const line = row.at(-1);
      for (let i = 0; i < line.length; i += 2) {
        const x = n * 0.5 + (line[i] - frame.x) / metres,
          y = n * 0.5 - (line[i + 1] - frame.y) / metres;
        if (i) ctx.lineTo(x, y);
        else ctx.moveTo(x, y);
      }
    }
    ctx.lineWidth = width;
    ctx.strokeStyle = stroke;
    ctx.stroke();
  }
  ctx.lineCap = ctx.lineJoin = "round";
  if (trails) {
    lines(m.lifts, null, "#07131ec9", 2);
    lines(m.runs, null, "#e1f3ffba", 1.45);
    if (selected) {
      lines(m.runs, selected, "#09131e", 6);
      lines(m.runs, selected, "#ff935c", 3.5);
    }
  }
  for (const station of m.stations) {
    const [x, y] = frame.fraction(...station.at);
    ctx.beginPath();
    ctx.arc(x * n, y * n, 4.8, 0, 2 * Math.PI);
    ctx.fillStyle = "#eaf6ff";
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = "#09131e";
    ctx.stroke();
  }
  return base;
}

export function locator(el, bearing, actions) {
  const tile = el.querySelector("canvas");
  let model,
    frame,
    base,
    selected,
    trails,
    active,
    cam,
    start,
    zoom,
    pointer = null,
    bounds = null,
    position = "";
  const cancel = () => {
    if (pointer !== null && el.hasPointerCapture(pointer)) el.releasePointerCapture(pointer);
    pointer = null;
  };
  function target(e) {
    const u = clamp((e.clientX - bounds.left) / bounds.width, 0, 1);
    const v = clamp((e.clientY - bounds.top) / bounds.height, 0, 1);
    return frame.point(u, v);
  }
  el.onpointerdown = (e) => {
    if (!active || !frame || pointer !== null || e.button !== 0) return;
    e.preventDefault();
    bounds = el.getBoundingClientRect();
    el.setPointerCapture(e.pointerId);
    pointer = e.pointerId;
    start = [e.clientX, e.clientY];
    zoom = cam.distance;
    actions.begin();
    const radius = ((e.pointerType === "touch" ? 10 : 6) * frame.span) / bounds.width;
    actions.jump(stationTarget(target(e), model.stations, radius), false, zoom);
  };
  el.onpointermove = (e) => {
    if (pointer !== e.pointerId) return;
    if (start && Math.hypot(e.clientX - start[0], e.clientY - start[1]) < 3) return;
    start = null;
    actions.jump(target(e), true, zoom);
  };
  el.onlostpointercapture =
    el.onpointercancel =
    el.onpointerup =
      (e) => {
        if (pointer !== e.pointerId) return;
        cancel();
        actions.settle();
      };
  el.onkeydown = (e) => {
    if (!active || !cam || !frame) return;
    const delta = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }[e.key];
    if (!delta) return;
    e.preventDefault();
    const [u, v] = frame.fraction(...cam.target);
    const step = e.shiftKey ? 0.18 : 0.045;
    actions.begin();
    actions.jump(frame.point(clamp(u + delta[0] * step, 0, 1), clamp(v + delta[1] * step, 0, 1)), true);
  };
  el.onclick = (e) => {
    if (e.detail === 0 && frame && active) {
      actions.begin();
      actions.jump(frame.point(0.5, 0.5), false);
    }
  };
  return {
    update(m, open, trail, showTrails) {
      if (!open) {
        if (active) {
          cancel();
          base = frame = null;
        }
        active = false;
        return;
      }
      active = true;
      if (m !== model) base = null;
      if (m !== model || trail !== selected || trails !== showTrails) {
        cancel();
        frame = null;
      }
      model = m;
      selected = trail;
      trails = showTrails;
    },
    render(camera) {
      if (!active) return;
      cam = camera;
      if (!frame) {
        frame = footprint(model, cam.target);
        base = draw(tile, model, frame, selected, trails, base);
      }
      const [x, y] = frame.fraction(...cam.target);
      const left = clamp(x, 0.043, 0.957),
        top = clamp(y, 0.043, 0.957);
      const clipped = x !== left || y !== top;
      const deg = clipped ? (Math.atan2(x - 0.5, 0.5 - y) * 180) / Math.PI : cam.yaw;
      const t = "translate(" + (left * 100).toFixed(2) + "%," + (top * 100).toFixed(2) + "%)";
      const next = t + " " + deg.toFixed(2) + clipped;
      if (next === position) return;
      position = next;
      bearing.style.transform = t;
      bearing.firstElementChild.style.transform = "rotate(" + deg.toFixed(2) + "deg)";
      bearing.toggleAttribute("data-away", clipped);
    },
    held: () => pointer !== null,
    cancel,
    dispose() {
      cancel();
      el.onpointerdown =
        el.onpointermove =
        el.onpointerup =
        el.onlostpointercapture =
        el.onpointercancel =
        el.onkeydown =
        el.onclick =
          null;
      tile.width = tile.height = 1;
      model = base = frame = cam = null;
    },
  };
}
