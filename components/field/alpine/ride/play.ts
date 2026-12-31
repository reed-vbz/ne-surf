import { type Outfit, defaultKit, type PersonalBest } from "@/lib/crew/rider";
import type { Lease } from "./gl";
import { type Mode, Downhill, still } from "./physics";
import { clamp, courseFor, linesAt, type Line } from "./course";
import type { Fitting } from "./camera";
import { scenes, type Weather } from "./weather";
import { effects } from "./effects";
import { gameScene } from "./scene";

type Callbacks = {
  changed: () => void;
  fail: (error: unknown) => void;
  finish: (result: PersonalBest) => void;
  close: () => void;
};
const bindings: Record<string, string> = {
  ArrowLeft: "left",
  KeyA: "left",
  ArrowRight: "right",
  KeyD: "right",
  ArrowUp: "tuck",
  KeyW: "tuck",
  ArrowDown: "brake",
  KeyS: "brake",
  Space: "jump",
};
export function player(
  container: HTMLElement,
  root: HTMLElement,
  lease: Lease,
  events: Callbacks,
  courseKey?: string,
) {
  const { model, selected, part } = lease;
  const { lines, top } = linesAt(model);
  const initial =
    courseKey === "1"
      ? top
      : courseKey
        ? (lines.find((l) => l.key === courseKey) ?? top)
        : (lines.find((l) => l.name === selected && l.part === part) ?? top);
  const scene = gameScene(lease);
  const sounds = effects(emit);
  const keys = new Set<string>();
  const pointers = new Map<number, { action: string; x: number; from: number }>();
  let drag = 0,
    spin = 0,
    targetSpin = 0,
    raf = 0,
    last = 0,
    hud = 0,
    lens = 0,
    disposed = false;
  let w = container.clientWidth,
    h = container.clientHeight;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  let run = new Downhill(courseFor(initial, model, lines));
  let fitting: Fitting | undefined;
  let outfit = defaultKit;
  let weather: Weather = "Bluebird";
  let chosen: Line | null = null;
  let best: PersonalBest | null = null;
  const pending = new AbortController();
  const opts = { signal: pending.signal };
  function invalidate() {
    if (!disposed && !raf && !document.hidden) raf = requestAnimationFrame(frame);
  }
  function emit() {
    events.changed();
    invalidate();
  }
  function clear() {
    keys.clear();
    pointers.clear();
    drag = 0;
    run.input = still();
    root.querySelectorAll("[data-held]").forEach((el) => el.removeAttribute("data-held"));
  }
  function input() {
    const pressed = new Set<string>();
    for (const key of keys) pressed.add(bindings[key]);
    for (const { action } of pointers.values()) pressed.add(action);
    run.input.steer = clamp(+pressed.has("right") - +pressed.has("left") + drag, -1, 1);
    run.input.brake = pressed.has("brake");
    run.input.tuck = pressed.has("tuck");
    for (const button of root.querySelectorAll<HTMLButtonElement>("[data-hold]")) {
      button.toggleAttribute("data-held", pressed.has(button.dataset.hold!));
    }
  }
  function pick(line: Line, mode: Mode = run.mode) {
    clear();
    targetSpin = spin = 0;
    chosen = null;
    best = null;
    run = new Downhill(
      !run.connected && run.course.line === line ? run.course : courseFor(line, model, lines),
    );
    run.mode = run.course.gates.length ? mode : "explore";
    run.sport = outfit.sport;
    last = 0;
    emit();
  }
  function start() {
    clear();
    chosen = null;
    targetSpin = spin;
    sounds.wake();
    run.start(reduced);
    last = 0;
    container.focus({ preventScroll: true });
    emit();
  }
  function pause() {
    clear();
    sounds.quiet();
    run.pause();
    last = 0;
    emit();
  }
  function resume() {
    clear();
    sounds.wake();
    run.resume();
    last = 0;
    container.focus({ preventScroll: true });
    emit();
  }
  function toggle() {
    if (run.phase === "paused") resume();
    else if (run.phase === "riding" || run.phase === "start") pause();
  }
  function camera() {
    lens = (lens + 1) % 3;
    emit();
  }
  function active() {
    return run.phase === "riding" || run.phase === "start";
  }
  function fork() {
    if (run.mode === "explore")
      return run.course.forks.find((f) => f.at - run.s > 0 && f.at - run.s < Math.max(52, run.speed * 5));
  }
  function branch(line: Line) {
    chosen = chosen === line ? null : line;
    emit();
  }
  function frame(t: number) {
    raf = 0;
    if (disposed || document.hidden) return;
    try {
      const dt = last ? Math.max(0, (t - last) / 1000) : 0;
      last = t;
      if (active() && dt > 1.5) pause();
      const state = run.phase;
      const next = chosen && fork();
      run.update(dt);
      if (next && next.line === chosen && run.s >= next.at) {
        const before = run;
        const entry = before.course.sample(before.s, before.offset);
        run = new Downhill(courseFor(next.line, model, lines, entry));
        run.inherit(before);
        // Do not release a held thumb, brake or key at a trail junction.
        chosen = null;
        input();
        emit();
      }
      if (lease.surface.g.isContextLost()) throw Error("Drawing context unavailable");
      const done = state === "riding" && run.phase === "finish";
      const shifting = Math.abs(targetSpin - spin) > 0.004;
      if (shifting) spin += (targetSpin - spin) * (reduced ? 1 : 1 - Math.exp(-dt * 13));
      else spin = targetSpin;
      const motion = active() || shifting || pointers.size > 0;
      scene.draw(run, outfit, dt, spin, lens, w, h, motion, weather, fitting);
      sounds.tick(run);
      if (done) {
        clear();
        sounds.quiet();
        best = {
          course: run.course.line.key,
          sport: run.sport,
          mode: run.mode,
          points: run.total,
          medals: run.medals,
          gates: run.mode === "gates" ? run.course.gates.length : 0,
          hits: run.hits,
          timeMs: Math.max(1, Math.round(run.seconds * 1000)),
        };
        events.finish(best);
      }
      if (run.phase !== state || t - hud >= 84) {
        hud = t;
        events.changed();
      }
      // Keep geometry frozen in motion. A deep link can start before
      // trees and lift stations arrive. Drain one safe upload per frame.
      if (active() || shifting || lease.decorate()) invalidate();
      else last = 0;
    } catch (e) {
      sounds.destroy();
      events.fail(e);
    }
  }
  function release(e: PointerEvent) {
    const prev = pointers.get(e.pointerId);
    if (!prev) return;
    pointers.delete(e.pointerId);
    if (prev.action === "drag") drag = 0;
    input();
    invalidate();
  }
  root.addEventListener(
    "pointerdown",
    (e) => {
      const el = e.target as HTMLElement;
      if (e.button !== 0) return;
      const control = el.closest<HTMLElement>("[data-hold]");
      if (!control && el !== container) return;
      if (!active() && !(run.phase === "ready" && !control)) return;
      e.preventDefault();
      const action = control?.dataset.hold || "drag";
      (control || container).setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, { action, x: e.clientX, from: spin });
      if (action === "jump") run.input.jump = true;
      input();
      invalidate();
    },
    opts,
  );
  root.addEventListener(
    "pointermove",
    (e) => {
      const p = pointers.get(e.pointerId);
      if (!p) return;
      if (p.action !== "drag") {
        // Pointer capture keeps the original target. Let a thumb roll across
        // opposite steering or speed keys without lifting between them.
        if (p.action === "jump" || Math.abs(p.x - e.clientX) < 6) return;
        const neighbor = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>("[data-hold]");
        const key = neighbor?.dataset.hold;
        if (
          key &&
          neighbor &&
          root.contains(neighbor) &&
          ((key === "right" && p.action === "left") ||
            (key === "left" && p.action === "right") ||
            (key === "brake" && p.action === "tuck") ||
            (key === "tuck" && p.action === "brake"))
        ) {
          p.x = e.clientX;
          p.action = key;
          input();
        }
        return;
      }
      const dx = e.clientX - p.x;
      if (run.phase === "ready") {
        targetSpin = spin = p.from + dx / Math.max(52, w * 0.15);
        invalidate();
      } else {
        drag = clamp(dx / Math.min(85, w * 0.15), -1, 1);
        input();
      }
    },
    opts,
  );
  root.addEventListener("pointerup", release, opts);
  root.addEventListener("pointercancel", release, opts);
  root.addEventListener("lostpointercapture", release, opts);
  root.addEventListener(
    "contextmenu",
    (e) => {
      if (active()) e.preventDefault();
    },
    opts,
  );
  const keyboard = { ...opts, capture: true };
  window.addEventListener(
    "keydown",
    (e) => {
      if (
        e.metaKey ||
        e.ctrlKey ||
        e.altKey ||
        e.target instanceof HTMLSelectElement ||
        root.querySelector("dialog[open]")
      )
        return;
      if (e.code === "Escape" || e.code === "KeyP") {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (!e.repeat) {
          if (active() || run.phase === "paused") toggle();
          else if (e.code === "Escape") events.close();
        }
        return;
      }
      if (!active()) return;
      if (e.code === "KeyM") {
        if (!e.repeat && !sounds.unavailable) sounds.toggle();
        return;
      }
      if (e.code === "KeyE") {
        const exit = fork();
        if (!e.repeat && exit) branch(exit.line);
        return;
      }
      if (e.code === "KeyC") {
        if (!e.repeat) camera();
        return;
      }
      if (!(e.code in bindings)) return;
      e.stopImmediatePropagation();
      e.preventDefault();
      if (e.repeat) return;
      keys.add(e.code);
      if (e.code === "Space") run.input.jump = true;
      input();
    },
    keyboard,
  );
  window.addEventListener(
    "keyup",
    (e) => {
      if (keys.delete(e.code)) {
        e.preventDefault();
        input();
      }
    },
    keyboard,
  );
  const background = () => {
    if (active()) pause();
    else clear();
  };
  window.addEventListener("blur", background, opts);
  window.addEventListener("pagehide", background, opts);
  document.addEventListener(
    "visibilitychange",
    () => {
      if (document.hidden) {
        background();
        cancelAnimationFrame(raf);
        raf = 0;
      } else {
        last = 0;
        invalidate();
      }
    },
    opts,
  );
  const watch = new ResizeObserver(() => {
    w = container.clientWidth;
    h = container.clientHeight;
    invalidate();
  });
  watch.observe(container);
  lease.onScenery(invalidate);
  invalidate();
  return {
    get run() {
      return run;
    },
    get result() {
      return best;
    },
    get chosen() {
      return chosen;
    },
    get lens() {
      return lens;
    },
    get outfit() {
      return outfit;
    },
    lines,
    top,
    model,
    name: model.name,
    id: model.id,
    pick,
    start,
    pause,
    resume,
    branch,
    fork,
    equip(value: Outfit) {
      outfit = value;
      run.sport = value.sport;
      emit();
    },
    fit(frame: Fitting) {
      fitting = frame;
      invalidate();
    },
    get weather() {
      return weather;
    },
    light() {
      weather = scenes[(scenes.indexOf(weather) + 1) % scenes.length];
      emit();
    },
    camera,
    sounds,
    rotate() {
      targetSpin += Math.PI / 2;
      emit();
    },
    destroy() {
      disposed = true;
      clear();
      cancelAnimationFrame(raf);
      watch.disconnect();
      pending.abort();
      sounds.destroy();
      scene.destroy();
    },
  };
}
export type Player = ReturnType<typeof player>;
