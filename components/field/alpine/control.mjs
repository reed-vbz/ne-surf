import { clamp, rad, hit, camera, keepClear } from "./geo.mjs";

export { keepClear };

// Begin with the conservative drag resolution, raise it on sustained fast
// frames, and back off promptly when cadence drops. Never sample the gap
// between gestures. A cooldown prevents allocations bouncing between tiers.
export function motionBudget() {
  const levels = [0.35, 0.52, 0.72, 1, 1.45, 2.05];
  let index = 3,
    late = 0,
    smooth = 0,
    cooldown = 0;
  return (dt) => {
    if (!(dt > 0)) {
      late = smooth = 0;
    } else if (dt > (index > 3 ? 25 : 34)) {
      smooth = 0;
      if (++late >= 3) {
        index = Math.max(0, index - 1);
        late = 0;
        cooldown = 2600;
      }
    } else {
      late = Math.max(0, late - 1);
      cooldown = Math.max(0, cooldown - dt);
      smooth = dt < 20 && !cooldown ? smooth + dt : 0;
      if (smooth >= 620) {
        index = Math.min(levels.length - 1, index + 1);
        smooth = 0;
      }
    }
    return levels[index];
  };
}

// Optical distance is in real metres. A coarse regional grid never zooms
// to trail scale unless a finer survey is present under the target.
export function limits(cam, m) {
  const [x, y] = cam.target;
  const patch = m.patch;
  const high = m.core;
  const inside = high && Math.max(Math.abs(x - high.x), Math.abs(y - high.y)) < 0.4 * high.span;
  const fine = inside
    ? high
    : Math.max(Math.abs(x), Math.abs(y)) < 0.47 * m.detail.span
      ? m.detail
      : patch && Math.max(Math.abs(x - patch.x), Math.abs(y - patch.y)) < 0.44 * patch.span
        ? patch
        : null;
  return [
    fine
      ? clamp(((inside ? 8 : 9) * fine.span) / fine.size, inside ? 24 : 36, 165)
      : Math.min(720, m.range.span * 0.016),
    m.range.span * 0.387,
  ];
}
export function gestures(canvas, state, actions) {
  const { region, update, settle, select, interrupt, reset } = actions;
  const points = new Map();
  const listeners = [];
  const on = (type, fn, opts) => {
    const target = type === "keydown" ? canvas : canvas.parentElement;
    target.addEventListener(type, fn, opts);
    listeners.push(() => target.removeEventListener(type, fn, opts));
  };
  // Keep the terrain continuous beneath floating labels. A short tap still
  // activates the actual button. Once dragged, the map captures the contact.
  const label = (e) => e.target.closest(".a-pin");
  let down = null,
    start = null,
    prevTap = null,
    origin = null,
    wheelLock = 0;
  function centroid() {
    const [p, s] = [...points.values()];
    return !s
      ? p
      : { x: (p.x + s.x) * 0.5, y: (p.y + s.y) * 0.5, dist: Math.max(1, Math.hypot(s.x - p.x, s.y - p.y)) };
  }
  function scene() {
    const m = region();
    return camera(keepClear(state.cam, m), canvas.clientWidth, canvas.clientHeight);
  }
  function focus(b) {
    const m = region(),
      v = scene(),
      p = hit(v, b.x, b.y, m);
    if (!p) return;
    select(p);
  }
  function zoom(scale, at) {
    const m = region(),
      cam = state.cam;
    const next = clamp(cam.distance * scale, ...limits(cam, m));
    if (next === cam.distance) return;
    if (at && scale < 1) {
      const v = scene(),
        p = hit(v, at.x, at.y, m);
      // Nudge towards the user's fingers. Never jump to a far skyline on zoom.
      if (p && Math.hypot(p[0] - cam.target[0], p[1] - cam.target[1]) < cam.distance * 0.94)
        moveTo(
          cam,
          cam.target[0] + (1 - next / cam.distance) * (p[0] - cam.target[0]),
          cam.target[1] + (1 - next / cam.distance) * (p[1] - cam.target[1]),
        );
    }
    cam.distance = next;
    // Follow the ground as the field of view narrows, even after a wide
    // overview or a trail fly-in whose target was above the hillside.
    if (scale < 1) {
      const [x, y, z] = cam.target,
        h = m.height(x, y);
      const gap = clamp(z - h, 0, next * 0.12);
      cam.target[2] = h + gap;
      origin = gap;
    }
  }
  function moveTo(cam, x, y) {
    const m = region(),
      l = m.range.span * 0.353;
    x = clamp(x, -l, l);
    y = clamp(y, -l, l);
    cam.target = [x, y, m.height(x, y) + origin];
  }
  function translate(cam, dx, dy) {
    const a = cam.yaw * rad,
      c = Math.cos(a),
      s = Math.sin(a);
    const f = cam.distance / Math.min(canvas.clientWidth * 1.34, canvas.clientHeight * 1.32);
    const side = -dx * f,
      advance = (dy * f) / Math.max(0.51, Math.sin(cam.tilt * rad));
    moveTo(cam, cam.target[0] + c * side + s * advance, cam.target[1] - s * side + c * advance);
  }
  function setOrigin() {
    const p = state.cam.target;
    origin = clamp(p[2] - region().height(p[0], p[1]), 0, state.cam.distance * 0.14);
  }
  const local = (e) => {
    const b = canvas.getBoundingClientRect();
    return { x: e.clientX - b.left, y: e.clientY - b.top };
  };
  on("pointerdown", (e) => {
    const pin = label(e);
    if (
      (e.target !== canvas && !pin) ||
      !region() ||
      (!e.isPrimary && e.pointerType === "mouse") ||
      points.size >= 2 ||
      e.button > 1
    )
      return;
    interrupt();
    setOrigin();
    if (!pin || points.size) canvas.setPointerCapture(e.pointerId);
    else pin.setPointerCapture(e.pointerId);
    if (points.size && start?.pin) canvas.setPointerCapture(points.keys().next().value);
    const current = local(e);
    points.set(e.pointerId, current);
    down = centroid();
    start =
      points.size === 1
        ? { ...current, pin, time: performance.now(), pan: state.pan || e.shiftKey || e.button === 1 }
        : null;
  });
  on("pointermove", (e) => {
    if (!points.has(e.pointerId) || !region()) return;
    points.set(e.pointerId, local(e));
    const now = centroid(),
      cam = state.cam;
    if (start && !start.changed && Math.hypot(now.x - start.x, now.y - start.y) < 3) return;
    if (start?.pin && !start.changed) canvas.setPointerCapture(e.pointerId);
    const dx = now.x - down.x,
      dy = now.y - down.y;
    if (now.dist || state.pan || start?.pan || e.shiftKey) {
      translate(cam, dx, dy);
      if (now.dist && down.dist) zoom(down.dist / now.dist, now);
    } else {
      cam.yaw -= dx * (canvas.clientWidth < 660 ? 0.3 : 0.21);
      if (!state.locked) cam.tilt = clamp(cam.tilt + dy * 0.185, 6, 85);
    }
    if (start) start.changed = true;
    down = now;
    update();
  });
  function up(e) {
    if (e.type === "lostpointercapture" && e.target !== canvas) return;
    if (!points.delete(e.pointerId)) return;
    if (points.size) {
      down = centroid();
      start = null;
      return;
    }
    const now = performance.now();
    if (e.type === "pointerup" && start && !start.pin && !start.changed && now - start.time < 325) {
      if (prevTap && now - prevTap.time < 350 && Math.hypot(start.x - prevTap.x, start.y - prevTap.y) < 26) {
        focus(start);
        prevTap = null;
      } else prevTap = start;
    }
    down = null;
    start = null;
    settle();
  }
  for (const evt of ["pointerup", "pointercancel", "lostpointercapture"]) on(evt, up);
  on(
    "wheel",
    (e) => {
      if (!region() || (e.target !== canvas && !label(e))) return;
      e.preventDefault();
      interrupt();
      const now = performance.now();
      if (now - wheelLock > 170) setOrigin();
      wheelLock = now;
      const k = (e.deltaMode === 1 ? 15 : e.deltaMode === 2 ? 180 : 1) * (e.ctrlKey ? 0.009 : 0.00116);
      zoom(Math.exp(clamp(e.deltaY * k, -0.32, 0.32)), local(e));
      update();
    },
    { passive: false },
  );
  on("keydown", (e) => {
    if (!region() || e.ctrlKey || e.metaKey || e.altKey) return;
    const cam = state.cam;
    const delta = { ArrowLeft: [1, 0], ArrowRight: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key];
    if (e.key === "Home") {
      e.preventDefault();
      reset();
      return;
    }
    if (!delta && !["+", "=", "-", "_"].includes(e.key)) return;
    interrupt();
    setOrigin();
    e.preventDefault();
    if (!delta) zoom(["+", "="].includes(e.key) ? 0.8 : 1.25);
    else if (state.pan || e.shiftKey) translate(cam, delta[0] * 42, delta[1] * 42);
    else if (delta[0]) cam.yaw -= delta[0] * 7;
    else if (!state.locked) cam.tilt = clamp(cam.tilt + delta[1] * 4, 6, 85);
    else zoom(delta[1] > 0 ? 0.88 : 1.14);
    update();
  });
  return {
    adjust(scale) {
      if (!region()) return;
      interrupt();
      setOrigin();
      zoom(scale);
      update();
      settle();
    },
    cancel() {
      down = start = prevTap = null;
      points.clear();
    },
    dispose() {
      for (const remove of listeners) remove();
      points.clear();
    },
  };
}
