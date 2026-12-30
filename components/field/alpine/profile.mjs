import { sections, traceRun, followCam, trailCamera, flightCamera } from "./lines.mjs";
import { clamp, visible } from "./geo.mjs";
import { icon } from "./icons.mjs";
export function inspector({ frame, clear, stop, root, format, metric, track, travel }) {
  const $ = (id) => root.querySelector('[data-role="' + id + '"]');
  const ft = format;
  const fmtDist = (metres) =>
    metric() && metres > 1000
      ? (metres / 1000).toFixed(2) + " km"
      : !metric() && metres > 320
        ? (metres / 1609.344).toFixed(2) + " mi"
        : ft(metres);
  const overlay = $("trackOverlay"),
    past = $("traveled"),
    lines = [...overlay.querySelectorAll("path")];
  let distances = [],
    following = false;
  const follow = $("follow"),
    fly = $("fly");
  let flying = false,
    flight = null,
    lastFrame = 0;
  function setFly(next) {
    flying = next;
    flight = null;
    lastFrame = 0;
    fly.setAttribute("aria-pressed", String(next));
    fly.title = next ? "Show the whole trail" : "Fly down this trail";
    fly.setAttribute("aria-label", next ? "Exit flight" : "Fly trail");
    fly.querySelector("span").textContent = next ? "Exit" : "Fly";
    if (next) root.dataset.flying = "true";
    else delete root.dataset.flying;
  }
  function chase(at, now = 0) {
    const dt = (now - lastFrame) / 1000;
    lastFrame = now;
    flight = flightCamera(part, at, m, dt > 0 && dt < 0.2 ? flight : null, dt);
    return flight;
  }
  function setFollow(next) {
    if (following === next) return;
    following = next;
    follow.setAttribute("aria-pressed", String(next));
    follow.title = next ? "Show entire trail" : "Follow trail marker";
    follow.setAttribute("aria-label", follow.title);
  }
  follow.onclick = () => {
    stopPlay();
    setFly(false);
    setFollow(!following);
    fit();
  };
  const handle = $("scrub"),
    marker = $("cursor"),
    box = $("runProfile"),
    needle = $("needle"),
    play = $("playRun");
  let parts = [],
    part = null,
    trace = null,
    m = null,
    run = null,
    view = null,
    index = 0;
  let anim = 0,
    start = 0,
    u = 0,
    base = 0,
    dy = 0,
    above = false;
  function stopPlay() {
    if (anim) cancelAnimationFrame(anim);
    anim = 0;
    play.querySelector("i").innerHTML = icon("play");
    play.setAttribute("aria-label", u === 1 ? "Replay trail" : "Play trail");
  }
  function setPosition(f, moveCamera = false, now = 0) {
    u = clamp(f, 0, 1);
    if (!part) return;
    const d = part.distance * u;
    const position = part.at(d),
      angle = part.pitch(d);
    const pitch =
      angle == null
        ? "Short section"
        : Math.abs(angle) < 1
          ? "Level"
          : Math.round(Math.abs(angle)) + "° " + (angle < 0 ? "up" : "down");
    const height = ft(position[2]);
    if ($("trailLevel").textContent !== height) $("trailLevel").textContent = height;
    if ($("trailAngle").textContent !== pitch) $("trailAngle").textContent = pitch;
    needle.style.left = u * 100 + "%";
    needle.style.setProperty("--y", (clamp((base - position[2]) * dy + 4, 1, 43) / 44) * 100 + "%");
    handle.value = Math.round(u * 1000);
    handle.setAttribute(
      "aria-valuetext",
      fmtDist(d) + " along the trail · " + height + " elevation · " + pitch,
    );
    if (following && moveCamera) track(position);
    if (flying && moveCamera) travel(chase(u, now));
    locate();
  }
  // Project the traced line at screen width, using the same eye, pitch,
  // scale and height field as the WebGL terrain. No second texture per run.
  function drawLine(motion) {
    const path = [];
    distances = [];
    let prior = null,
      total = 0;
    const points = trace.samples,
      step = Math.max(1, Math.ceil(points.length / (motion ? 32 : 140)));
    let unblocked = true;
    for (let i = 0; i < points.length; i++) {
      const p = points[i],
        [x, y, z] = view.project(p);
      if (i % step === 0 || i === points.length - 1) unblocked = visible(view, p, m);
      if (unblocked && z > 10 && Math.abs(x) < view.w * 6 && Math.abs(y) < view.h * 6) {
        if (prior) total += Math.hypot(x - prior[0], y - prior[1]);
        path.push((prior ? "L" : "M") + x.toFixed(2) + " " + y.toFixed(2));
        prior = [x, y];
      } else prior = null;
      distances.push(total);
    }
    overlay.setAttribute("viewBox", "0 0 " + view.w + " " + view.h);
    const cmd = path.join(" ");
    for (const line of lines) line.setAttribute("d", cmd);
    overlay.removeAttribute("hidden");
  }
  function locate(next, motion = false) {
    if (next) {
      view = next;
      if (part) drawLine(motion);
    }
    if (!part || !view) return;
    if (distances.length) {
      const at = u * (distances.length - 1),
        a = Math.floor(at),
        b = Math.min(a + 1, distances.length - 1);
      past.setAttribute(
        "stroke-dasharray",
        distances[a] + (distances[b] - distances[a]) * (at - a) + " " + (distances.at(-1) + 10),
      );
    }
    const p = trace.at(part.distance * u),
      [x, y, d] = view.project(p);
    above = x > 0 && y > 0 && d > 12 && x < view.w && y < view.h && visible(view, p, m);
    marker.hidden = !above;
    if (above) marker.style.transform = "translate3d(" + x + "px," + y + "px,0)";
  }
  const duration = () =>
    flying ? clamp(part.distance * 32, 8800, 110000) : clamp(part.distance * 6, 8500, 19000);
  function move(now) {
    if (!part) return;
    setPosition((now - start) / duration(), true, now);
    if (u >= 1) {
      stopPlay();
      return;
    }
    anim = requestAnimationFrame(move);
  }
  function toggle() {
    if (anim) {
      stopPlay();
      return;
    }
    stop();
    if (u >= 1) setPosition(0, true);
    start = performance.now() - u * duration();
    play.querySelector("i").innerHTML = icon("pause");
    play.setAttribute("aria-label", "Pause trail");
    anim = requestAnimationFrame(move);
  }
  function fit() {
    if (!part || !root.clientWidth || !root.clientHeight) return;
    if (flying) {
      frame(chase(u));
      return;
    }
    if (following) {
      frame(trailCamera(part, u));
      return;
    }
    frame(followCam(part, m, root.clientWidth, root.clientHeight, box.offsetHeight + 24), index);
  }
  function switchSection(i, refit = true) {
    if (refit) {
      stopPlay();
      setFollow(false);
      setFly(false);
    }
    index = i % parts.length;
    part = parts[index];
    trace = traceRun(part, m);
    if (view) drawLine(false);
    box.hidden = false;
    $("runName").textContent = run.label;
    $("segment").hidden = parts.length <= 1;
    $("segment").textContent = "Part " + (index + 1) + "/" + parts.length;
    $("segment").title = "Show the next mapped section";
    $("trailAngle").title = "Estimated pitch along " + Math.round(part.reach * 2) + " m of the mapped path";
    const points = part.samples;
    const z = points.map((p) => p[2]);
    base = Math.max(...z);
    dy = 36 / Math.max(base - Math.min(...z), 1.1);
    const line = z
      .map(
        (v, j) =>
          (j ? "L" : "M") + ((300 * j) / (z.length - 1)).toFixed(1) + " " + ((base - v) * dy + 4).toFixed(1),
      )
      .join(" ");
    $("sectionLine").setAttribute("d", line);
    $("sectionFill").setAttribute("d", line + "L300 44H0Z");
    if (refit) u = 0;
    describe();
    if (refit) fit();
  }
  function describe() {
    if (!part) return;
    $("runKind").textContent =
      (run.grade ? run.grade + " · " : "") + fmtDist(part.distance) + " · " + ft(part.drop) + " drop";
    setPosition(u);
  }
  function show(track, model, i = 0) {
    run = track;
    m = model;
    parts = sections(track, m);
    if (!parts.length) {
      clear();
      return;
    }
    switchSection(i);
  }
  function refine() {
    if (!part || !run) return;
    parts = sections(run, m);
    switchSection(index, false);
  }
  function hide() {
    stopPlay();
    setFollow(false);
    setFly(false);
    trace = part = run = view = m = null;
    parts = [];
    distances = [];
    overlay.setAttribute("hidden", "");
    marker.hidden = true;
    box.hidden = true;
  }
  $("clearRun").onclick = clear;
  play.onclick = toggle;
  fly.onclick = () => {
    if (!part) return;
    stopPlay();
    setFollow(false);
    setFly(!flying);
    if (flying && u >= 1) setPosition(0);
    fit();
    if (flying) toggle();
  };
  $("segment").onclick = () => switchSection(index + 1);
  handle.oninput = () => {
    setPosition(handle.valueAsNumber / 1000, true);
    stopPlay();
  };
  return {
    show,
    hide,
    locate,
    fit,
    refine,
    stop: stopPlay,
    release: () => {
      setFollow(false);
      setFly(false);
    },
    describe,
  };
}
