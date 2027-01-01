import { type Outfit, defaultKit, gateCount, type PersonalBest } from "@/lib/crew/rider";
import { shortMountainName } from "@/lib/mountainLabel";
import type { Lease } from "./gl";
import { type Mode, Downhill, still } from "./physics";
import { clamp, linesAt, type Line, type Start } from "./course";
import { Mountain } from "./mountain";
import { Flight } from "./flight";
import { analog, type Finger } from "./stick";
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
  const mountain = new Mountain(model, lines);
  const { descents } = mountain;
  const { lifts } = descents;
  let launch: Start =
    courseKey === "1"
      ? top
      : courseKey
        ? (lines.find((l) => l.key === courseKey) ?? lifts.find((l) => l.key === courseKey) ?? top)
        : (lines.find((l) => l.name === selected && l.part === part) ?? top);
  const scene = gameScene(lease);
  const sounds = effects(emit);
  const keys = new Set<string>();
  const pointers = new Map<number, Finger>();
  let spin = 0,
    targetSpin = 0,
    raf = 0,
    last = 0,
    hud = 0,
    lens = 0,
    disposed = false;
  let w = container.clientWidth,
    h = container.clientHeight,
    controlWidth = w,
    controlHeight = h;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  let run = new Downhill(descents.course(launch), mountain);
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
    run.input = still();
    root.querySelectorAll("[data-held]").forEach((el) => el.removeAttribute("data-held"));
  }
  function input() {
    const pressed = new Set<string>();
    for (const key of keys) pressed.add(bindings[key]);
    let drag = 0;
    for (const { action, turn, throttle } of pointers.values()) {
      if (action === "drag") {
        if (Math.abs(turn) >= Math.abs(drag)) drag = turn;
        if (throttle) pressed.add(throttle > 0 ? "tuck" : "brake");
      } else pressed.add(action);
    }
    run.input.steer = clamp(+pressed.has("right") - +pressed.has("left") + drag, -1, 1);
    run.input.brake = pressed.has("brake");
    if (run.input.brake) pressed.delete("tuck");
    run.input.tuck = pressed.has("tuck");
    for (const button of root.querySelectorAll<HTMLButtonElement>("[data-hold]")) {
      button.toggleAttribute("data-held", pressed.has(button.dataset.hold!));
    }
  }
  function pick(start: Start, mode: Mode = run.mode) {
    clear();
    targetSpin = spin = 0;
    chosen = null;
    best = null;
    launch = start;
    const race = mode === "gates" && !("kind" in start) && gateCount(start.length) > 0;
    run = new Downhill(race ? mountain.course(start) : descents.course(start), mountain);
    run.mode = race ? "gates" : "explore";
    run.sport = outfit.sport;
    last = 0;
    emit();
  }
  function fly() {
    clear();
    sounds.quiet();
    run.flight = new Flight(run.course, reduced);
    last = 0;
    container.focus({ preventScroll: true });
    emit();
  }
  function scout(action: "toggle" | "speed" | "exit" | number) {
    const f = run.flight;
    if (!f) return;
    if (action === "exit") {
      pick(launch);
      return;
    }
    if (action === "toggle") f.toggle();
    else if (action === "speed") f.rate = f.rate === 1 ? 2 : f.rate === 2 ? 0.5 : 1;
    else f.seek(action);
    run.s = f.distance;
    last = 0;
    emit();
  }
  function drop() {
    const f = run.flight;
    if (!f) return;
    // A drop partway down is always a free ride. The finish action
    // launches a complete run from the top with the previous settings.
    const fromHere = f.distance > 0 && f.course.line.length - f.distance > 3;
    run.s = fromHere ? f.distance : 0;
    if (fromHere) {
      run.mode = "explore";
      run.course = descents.course(launch);
    }
    run.dropIn = fromHere || f.distance === 0;
    run.flight = undefined;
    start();
  }
  function start() {
    clear();
    chosen = null;
    targetSpin = spin;
    sounds.wake();
    run.start(reduced);
    if (run.dropIn && !reduced) run.countdown = 1.16;
    last = 0;
    container.focus({ preventScroll: true });
    emit();
  }
  function pause() {
    clear();
    if (run.flight) run.flight.playing = false;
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
    if (run.mode === "explore" && run.glide?.onTrail)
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
      if ((active() || run.flight?.playing) && dt > 1.5) pause();
      const state = run.phase;
      const next = chosen && fork();
      const prior = run.course;
      const wasFlying = run.flight?.playing;
      if (run.flight) {
        run.flight.update(dt);
        run.s = run.flight.distance;
      } else run.update(dt);
      if (next && next.line === chosen && run.s >= next.at && run.course === prior && run.glide?.onTrail) {
        run.junction(next.line);
        chosen = null;
      }
      if (run.course !== prior || !next) chosen = null;
      if (lease.surface.g.isContextLost()) throw Error("Drawing context unavailable");
      const done = state === "riding" && run.phase === "finish";
      const shifting = Math.abs(targetSpin - spin) > 0.004;
      if (shifting) spin += (targetSpin - spin) * (reduced ? 1 : 1 - Math.exp(-dt * 13));
      else spin = targetSpin;
      const motion = active() || !!run.flight?.playing || shifting || pointers.size > 0;
      scene.draw(run, outfit, dt, spin, lens, w, h, motion, weather, fitting);
      sounds.tick(run);
      if (run.split && !best) {
        best = {
          course: run.split.line.key,
          sport: run.sport,
          mode: "explore",
          points: 0,
          gates: 0,
          hits: 0,
          medals: 0,
          timeMs: run.split.timeMs,
        };
        events.finish(best);
      }
      if (done) {
        clear();
        sounds.quiet();
        if (run.eligible && !best) {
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
      }
      if (run.phase !== state || run.course !== prior || run.flight?.playing !== wasFlying || t - hud >= 80) {
        hud = t;
        events.changed();
      }
      // Keep geometry frozen in motion. A deep link can start before
      // trees and lift stations arrive. Drain one safe upload per frame.
      const decoration = lease.decorate();
      if (active() || run.flight?.playing || shifting || decoration) invalidate();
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
    input();
    invalidate();
  }
  root.addEventListener(
    "pointerdown",
    (e) => {
      const el = e.target as HTMLElement;
      if (e.button !== 0 || run.flight) return;
      const control = el.closest<HTMLElement>("[data-hold]");
      if (!control && el !== container) return;
      if (!active() && !(run.phase === "ready" && !control)) return;
      e.preventDefault();
      const action = control?.dataset.hold || "drag";
      (control || container).setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, { action, x: e.clientX, y: e.clientY, from: spin, turn: 0, throttle: 0 });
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
        analog(p, e.clientX, e.clientY, w, h);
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
      if (run.flight) {
        if (e.code === "Escape" || e.code === "KeyP" || (e.code === "Space" && e.target === container)) {
          e.preventDefault();
          e.stopImmediatePropagation();
          if (!e.repeat) scout(e.code === "Escape" ? "exit" : "toggle");
        }
        return;
      }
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
    if (active() || run.flight?.playing) pause();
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
    // A fold can arrive over many small resize events. Measure from the
    // layout where the gesture started. Safari toolbar movement alone
    // should not release either thumb, and rotation should release both.
    if (Math.abs(w - controlWidth) > 48 || Math.abs(h - controlHeight) > 120) {
      clear();
      last = 0;
    }
    if (!pointers.size && !keys.size) {
      controlWidth = w;
      controlHeight = h;
    }
    invalidate();
  });
  watch.observe(container);
  lease.onScenery(invalidate);
  invalidate();
  return {
    get launch() {
      return launch;
    },
    lifts,
    preview(start: Start) {
      return run.mode === "gates" && !("kind" in start) && gateCount(start.length)
        ? mountain.course(start)
        : descents.course(start);
    },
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
    label: shortMountainName(model.name),
    id: model.id,
    pick,
    fly,
    scout,
    drop,
    recover() {
      run.recover();
      resume();
    },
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
