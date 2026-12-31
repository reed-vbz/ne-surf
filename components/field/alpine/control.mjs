import { clamp, rad, hit, camera, keepClear } from "./geo.mjs";

import { copyCamera, gestureCamera, tangent, twist } from "./navigate.mjs";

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
// Don't jump out when leaving the high-resolution survey at very close
// range. A zoom-out from there should still travel in small steps.
export function zoomDistance(cam, m, scale) {
  const [min, max] = limits(cam, m);
  return clamp(cam.distance * scale, Math.min(cam.distance, min), max);
}

export function gestures(canvas, state, actions) {
  const { region, update, settle, select, interrupt, reset, save, glide, aim, back, adjust } = actions;
  const points = new Map(),
    listeners = [];
  const host = canvas.parentElement;
  const on = (type, fn, opts) => {
    const target = type === "keydown" ? canvas : host;
    target.addEventListener(type, fn, opts);
    listeners.push(() => target.removeEventListener(type, fn, opts));
  };
  const label = (e) => e.target.closest(".a-pin");
  const onTerrain = (e) => e.target === canvas || label(e);
  let drag = null,
    prevTap = null,
    wheelLock = -Infinity,
    bounds = null;
  const local = (e) => ({ x: e.clientX - bounds.left, y: e.clientY - bounds.top });
  const lift = (cam) =>
    clamp(cam.target[2] - region().height(cam.target[0], cam.target[1]), 0, cam.distance * 0.14);
  function centre() {
    const [p, s] = points.values();
    if (!s) return p;
    const x = s.x - p.x,
      y = s.y - p.y;
    return {
      x: (s.x + p.x) * 0.5,
      y: (s.y + p.y) * 0.5,
      dist: Math.max(12, Math.hypot(x, y)),
      angle: Math.atan2(y, x) / rad,
    };
  }
  function begin(mode, pin, tap, paused, threshold) {
    const first = centre(),
      time = performance.now();
    const cam = copyCamera(state.cam);
    drag = {
      mode,
      pin,
      tap,
      paused,
      threshold,
      first,
      cam,
      lift: lift(cam),
      slope: tangent(cam, region()),
      start: time,
      angle: 0,
      time,
      last: first,
      vx: 0,
      vy: 0,
      changed: false,
    };
  }
  on("contextmenu", (e) => {
    if (onTerrain(e)) e.preventDefault();
  });
  on("pointerdown", (e) => {
    if (
      !onTerrain(e) ||
      !region() ||
      points.size >= 2 ||
      e.button > 2 ||
      (e.pointerType === "mouse" && !e.isPrimary)
    )
      return;
    const pin = label(e);
    const multi = points.size > 0;
    const paused = multi ? false : interrupt();
    if (!multi) {
      bounds = canvas.getBoundingClientRect();
      wheelLock = -Infinity;
    }
    const plain = e.button === 0 && !e.shiftKey && !e.ctrlKey;
    if (!pin || multi || !plain) canvas.setPointerCapture(e.pointerId);
    else pin.setPointerCapture(e.pointerId);
    if (multi && drag?.pin) canvas.setPointerCapture(points.keys().next().value);
    points.set(e.pointerId, local(e));
    const pan = e.button === 1 || (e.button !== 2 && !e.ctrlKey && (e.shiftKey ? !state.pan : state.pan));
    const carried = multi && drag?.changed;
    begin(
      multi ? "pair" : pan ? "pan" : "rotate",
      plain && !multi && pin,
      !multi && plain,
      paused,
      e.pointerType === "mouse" ? 3 : 5,
    );
    if (multi) {
      drag.changed = carried;
      prevTap = null;
    }
  });
  on("pointermove", (e) => {
    if (!points.has(e.pointerId) || !region() || !drag) return;
    points.set(e.pointerId, local(e));
    const pos = centre(),
      { first, cam, mode } = drag;
    const dx = pos.x - first.x,
      dy = pos.y - first.y;
    if (!drag.changed) {
      if (mode !== "pair" && Math.hypot(dx, dy) < drag.threshold) return;
      if (drag.pin) canvas.setPointerCapture(e.pointerId);
      save();
      drag.changed = true;
      prevTap = null;
    }
    if (mode === "rotate") {
      state.cam.yaw = cam.yaw - dx * (bounds.width < 660 ? 0.32 : 0.22);
      if (!state.locked) state.cam.tilt = clamp(cam.tilt + dy * 0.2, 6, 85);
    } else {
      let yaw = cam.yaw,
        distance = cam.distance;
      if (mode === "pair") {
        if (first.dist > 24 && pos.dist > 24) {
          const t = twist(first.angle, pos.angle, drag.angle);
          drag.angle = t.angle;
          yaw -= t.yaw;
        }
        distance = zoomDistance(cam, region(), first.dist / pos.dist);
      }
      state.cam = gestureCamera(
        cam,
        region(),
        bounds.width,
        bounds.height,
        first,
        pos,
        yaw,
        distance,
        drag.lift,
        drag.slope,
      );
    }
    const time = performance.now(),
      dt = Math.max(4, time - drag.time);
    const a = Math.min(1, dt / 32);
    drag.vx += ((pos.x - drag.last.x) / dt - drag.vx) * a;
    drag.vy += ((pos.y - drag.last.y) / dt - drag.vy) * a;
    drag.last = pos;
    drag.time = time;
    update();
  });
  function tap({ first: p, start, paused }) {
    if (paused) return false;
    if (
      prevTap &&
      start - prevTap.time < 360 &&
      Math.hypot(p.x - prevTap.x, p.y - prevTap.y) < 28 &&
      !state.trail
    ) {
      // Measure the original spot even if the first tap has already moved the camera.
      select(prevTap.point);
      prevTap = null;
      return false;
    }
    const m = region(),
      v = camera(keepClear(state.cam, m), bounds.width, bounds.height);
    const point = hit(v, p.x, p.y, m);
    prevTap = point ? { ...p, time: start, point } : null;
    if (point) return aim(point);
    return false;
  }
  function coast(g) {
    // Only a deliberate flick gets a short tail. Zero inertia for two-finger
    // gestures, exact positioning, reduced motion and cancelled touches.
    const speed = Math.hypot(g.vx, g.vy);
    if (
      g.mode !== "pan" ||
      !g.tap ||
      speed < 0.48 ||
      performance.now() - g.time > 48 ||
      Math.hypot(g.last.x - g.first.x, g.last.y - g.first.y) < 18 ||
      actions.reduced()
    )
      return false;
    const n = Math.min(54, (Math.min(bounds.width, bounds.height) * 0.135) / speed);
    const target = { x: g.last.x + g.vx * n, y: g.last.y + g.vy * n };
    const cam = state.cam;
    glide(
      gestureCamera(
        cam,
        region(),
        bounds.width,
        bounds.height,
        g.last,
        target,
        cam.yaw,
        cam.distance,
        lift(cam),
      ),
      155,
      "coast",
    );
    return true;
  }
  function up(e) {
    if (e.type === "lostpointercapture" && e.target !== canvas) return;
    if (!points.delete(e.pointerId) || !drag) return;
    const g = drag;
    if (points.size) {
      // Lift either finger without changing yaw or snapping the view. The
      // remaining finger can position the target, never tap or fling it.
      begin("pan", null, false, false, 5);
      drag.changed = g.changed;
      return;
    }
    drag = null;
    if (!region()) return;
    if (e.type === "pointerup") {
      if (g.changed && coast(g)) return;
      if (g.tap && !g.pin && !g.changed && performance.now() - g.start < 360 && tap(g)) return;
    }
    settle();
  }
  for (const evt of ["pointerup", "pointercancel", "lostpointercapture"]) on(evt, up);
  on(
    "wheel",
    (e) => {
      if (!region() || !onTerrain(e)) return;
      e.preventDefault();
      if (!e.deltaY || drag) return;
      const time = performance.now();
      if (time - wheelLock > 170) {
        interrupt();
        bounds = canvas.getBoundingClientRect();
      }
      wheelLock = time;
      const cam = state.cam;
      const k = (e.deltaMode === 1 ? 15 : e.deltaMode === 2 ? 180 : 1) * (e.ctrlKey ? 0.009 : 0.00116);
      const distance = zoomDistance(cam, region(), Math.exp(clamp(e.deltaY * k, -0.32, 0.32)));
      if (distance === cam.distance) return;
      save("wheel");
      const at = local(e);
      state.cam = gestureCamera(
        cam,
        region(),
        bounds.width,
        bounds.height,
        at,
        at,
        cam.yaw,
        distance,
        lift(cam),
      );
      update();
    },
    { passive: false },
  );
  on("keydown", (e) => {
    if (!region() || drag || e.ctrlKey || e.metaKey || e.altKey) return;
    const delta = { ArrowLeft: [1, 0], ArrowRight: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key];
    if (!delta && !["+", "=", "-", "_", "Home", "Backspace"].includes(e.key)) return;
    e.preventDefault();
    if (e.key === "Home") return reset();
    if (e.key === "Backspace") return back();
    if (!delta) return adjust(["+", "="].includes(e.key) ? 0.8 : 1.25);
    interrupt();
    save("key");
    const cam = state.cam;
    if (state.pan !== e.shiftKey) {
      const w = canvas.clientWidth,
        h = canvas.clientHeight;
      const c = { x: w / 2, y: h * 0.52 };
      const p = { x: c.x + delta[0] * 42, y: c.y + delta[1] * 42 };
      state.cam = gestureCamera(cam, region(), w, h, c, p, cam.yaw, cam.distance, lift(cam));
    } else if (delta[0]) cam.yaw -= delta[0] * 7;
    else if (!state.locked) cam.tilt = clamp(cam.tilt + delta[1] * 4, 6, 85);
    else return adjust(delta[1] > 0 ? 0.88 : 1.14);
    update();
  });
  const cancel = () => {
    drag = prevTap = null;
    wheelLock = -Infinity;
    for (const id of points.keys()) if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
    points.clear();
  };
  return {
    held: () => points.size > 0,
    cancel,
    dispose() {
      for (const remove of listeners) remove();
      cancel();
    },
  };
}
