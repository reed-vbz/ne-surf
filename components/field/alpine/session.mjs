import { camera, clamp, defaults, blendCam, hit, rad } from "./geo.mjs";
import { keepClear, gestures, limits, motionBudget } from "./control.mjs";
import { lighting, renderer } from "./view.mjs";
import { flyover } from "./flight.mjs";
import { inspector } from "./profile.mjs";
import { contourInterval } from "./lines.mjs";
import { markers } from "./pins.mjs";
import { stream } from "./stream.mjs";
import { surfaceAt } from "./slope.mjs";
import { loadScene } from "./load";
import { elevationText } from "../series";
import { sampleWeather } from "../grids";

// The React tree owns the forecast, units and control state. Pointer deltas,
// projection, GPU uploads and label placement stay outside the render loop.
export function start(root, init, events) {
  const $ = (id) => root.querySelector('[data-role="' + id + '"]');
  const canvas = $("gl");
  const pending = new AbortController();
  const reduced = matchMedia("(prefers-reduced-motion:reduce)");
  let props = init,
    model = null,
    gpu,
    tiles,
    dead = false,
    raf = 0,
    tween = null,
    settleTimer = 0,
    movingUntil = 0;
  let width = 0,
    height = 0,
    previous = 0,
    untouched = true,
    lastReading = "",
    lastLight = "",
    orbit = false,
    tour = null,
    tourSeconds = 0;
  let preview = null;
  const adapt = motionBudget();
  const state = {
    ...props.settings,
    pose: "resort",
    cam: null,
    probe: null,
    selected: null,
    trail: null,
    budget: 1,
  };
  const light = () => state.sun || lighting[state.light];
  const elevation = (m) => elevationText(m, props.unit);
  const report = () => ({ labels: props.labels, elevation });
  const pins = markers(root, $("markers"), choose);
  const profile = inspector({
    root,
    format: elevation,
    metric: () => props.unit === "m",
    clear: () => props.selectTrail(""),
    stop: pause,
    frame: (cam) => animate(cam),
    travel: (cam) => {
      if (tween) tween.to = cam;
      else {
        state.cam = cam;
        move();
      }
    },
    track: (position) => {
      // Continue the close fly-in even if the scrubber or play button is
      // used immediately. Canceling here stranded the camera at resort scale.
      if (tween) tween.to.target = position;
      else {
        state.cam.target = position;
        move();
      }
    },
  });
  const input = gestures(canvas, state, {
    region: () => model,
    update: move,
    settle,
    select: inspect,
    interrupt: () => {
      profile.release();
      profile.stop();
      interrupt();
    },
    reset: () => pose("resort"),
  });

  function request() {
    if (!raf && !dead && model && !document.hidden) raf = requestAnimationFrame(draw);
  }
  function fail() {
    if (dead) return;
    destroy();
    events.failed();
  }
  function visibility() {
    if (document.hidden) {
      interrupt();
      input.cancel();
      cancelAnimationFrame(raf);
      raf = 0;
      profile.stop();
      previous = 0;
    } else {
      tiles?.resume();
      pins.refresh();
      request();
    }
  }
  function interrupted() {
    if (orbit) {
      orbit = false;
      events.orbit(false);
    }
    if (tour) {
      tour = null;
      events.flyover(false);
      pins.refresh(true);
    }
  }
  function pause() {
    if (orbit || tour) interrupted();
    untouched = false;
    props.onPause();
  }
  function interrupt() {
    pause();
    tween = null;
  }
  function move() {
    movingUntil = performance.now() + 135;
    clearTimeout(settleTimer);
    settleTimer = window.setTimeout(settle, 145);
    request();
  }
  function settle() {
    if (dead || !model) return;
    clearTimeout(settleTimer);
    movingUntil = 0;
    tiles.schedule(state.cam);
    request();
  }
  function animate(cam) {
    if (!model) return;
    interrupt();
    cam.scale = props.paint.lift;
    if (reduced.matches || !state.cam) {
      state.cam = cam;
      settle();
      return;
    }
    tween = { from: state.cam, to: cam, time: performance.now() };
    request();
  }
  function pose(name) {
    if (!model) return;
    if (state.trail) {
      state.trail = null;
      profile.hide();
      props.selectTrail("");
    }
    events.inspection(null);
    preview = null;
    state.probe = null;
    state.selected = model.stations[props.level];
    state.pose = name;
    pins.refresh(true);
    events.pose(name);
    animate(defaults(model, width, height, name));
    untouched = true;
  }
  function inspect(p) {
    if (!model || !p || state.trail) return;
    interrupt();
    const q = surfaceAt(model, p[0], p[1]);
    state.selected = null;
    preview = q.at;
    events.inspection({ kind: "point", ...q });
    state.probe = null;
    pins.refresh(true);
    request();
  }
  function choose(p, type) {
    if (!model) return;
    interrupt();
    state.selected = p;
    preview = null;
    if (type === "trail") {
      state.selected = model.stations[props.level];
      props.selectTrail(p.name);
      return;
    }
    if (type === "peak") {
      state.pose = "range";
      events.pose("range");
      events.inspection({ kind: "peak", id: p.id, name: p.name, m: p.m });
      state.probe = null;
      animate({
        ...state.cam,
        target: p.at.slice(),
        tilt: 16,
        distance: Math.min(3400, model.range.span * 0.18),
      });
    } else {
      const level = model.stations.indexOf(p);
      props.onPick({ level, id: model.id, x: 0, y: 0, w: 0, h: 0 });
      state.probe = p.m;
      events.inspection({ kind: "station", m: p.m, level });
    }
    pins.refresh(true);
    request();
  }
  function showTrail(name) {
    const run = model.tracks.get(name);
    if (run) {
      preview = null;
      state.trail = name;
      state.probe = null;
      events.inspection(null);
      profile.show(run, model);
    } else if (state.trail) {
      state.trail = null;
      profile.hide();
      pose("resort");
    }
    pins.refresh(true);
  }
  function update(next) {
    const old = props;
    props = next;
    Object.assign(state, next.settings, { paint: next.paint, slice: next.slice });
    if (!model || dead) return;
    if (old.settings.style !== state.style) tiles.schedule(state.cam);
    if (old.unit !== props.unit) profile.describe();
    if (old.level !== props.level) {
      state.selected = model.stations[props.level];
      if (state.probe != null) {
        state.probe = state.selected.m;
        events.inspection({ kind: "station", level: props.level, m: state.probe });
      }
    }
    const reading = JSON.stringify([props.labels, props.unit]);
    if (reading !== lastReading) {
      pins.update(report());
      lastReading = reading;
    }
    const l = light();
    const key = l.az + "/" + l.el;
    if (lastLight !== key) {
      if (lastLight) gpu.setSun(l, reduced.matches);
      lastLight = key;
    }
    const trail = props.paint.trails ? props.paint.selectedTrail : "";
    if (trail !== (state.trail || "")) showTrail(trail);
    if (props.paused && !old.paused) {
      profile.stop();
      if (orbit || tour) interrupted();
    }
    pins.refresh();
    request();
  }
  function command(key, value) {
    if (dead || !model) return;
    if (key === "pose") pose(value);
    else if (key === "zoom") {
      profile.stop();
      input.adjust(value);
    } else if (key === "flyover") {
      if (tour) {
        interrupt();
        settle();
      } else if (!state.trail) {
        const next = flyover(model, gpu.routes());
        events.inspection(null);
        preview = null;
        state.probe = null;
        animate(next.at(0));
        tour = next;
        tourSeconds = 0;
        events.flyover(true);
        tiles.schedule(next.at(0.22));
      }
    } else if (key === "orbit") {
      if (orbit) {
        interrupted();
        settle();
      } else {
        interrupt();
        profile.release();
        profile.stop();
        orbit = true;
        events.orbit(true);
        request();
      }
    } else if (key === "station") {
      if (state.trail) pose("resort");
      choose(model.stations[value], model.stations[value].name);
    } else if (key === "trace") {
      state.probe = value;
      request();
    } else if (key === "dismiss") {
      state.probe = null;
      state.selected = model.stations[props.level];
      preview = null;
      events.inspection(null);
      pins.refresh();
      request();
    } else if (key === "slope") {
      const v = camera(keepClear(state.cam, model), width, height);
      inspect(hit(v, width / 2, height / 2, model) || state.cam.target);
    } else if (key === "focus" && preview) {
      const next = { ...state.cam, target: preview.slice() };
      next.distance = clamp(Math.min(460, state.cam.distance * 0.58), ...limits(next, model));
      animate(next);
    }
  }
  function annotations(v, motion) {
    const point = $("sample");
    if (preview) {
      const [x, y, z] = v.project(preview);
      point.hidden = z < 10 || x < 0 || y < 0 || x > width || y > height;
      if (!point.hidden) point.style.transform = "translate3d(" + x + "px," + y + "px,0)";
    } else point.hidden = true;
    const wind = $("wind");
    const flow = props.paint.winds && sampleWeather(props.forecast, props.place);
    wind.hidden = !flow || !(flow.speed > 0);
    if (!wind.hidden) {
      const bearing = Math.atan2(flow.u, flow.v) / rad - state.cam.yaw;
      wind.firstElementChild.style.transform = "rotate(" + bearing + "deg)";
      const speed =
        props.unit === "m" ? Math.round(flow.speed * 1.852) + " km/h" : Math.round(flow.speed) + " kt";
      if (wind.lastElementChild.textContent !== speed) wind.lastElementChild.textContent = speed;
    }
    $("north").style.transform = "rotate(" + -state.cam.yaw + "deg)";
    if (!tour) pins.render(v, state, motion);
    profile.locate(v, motion);
  }
  function draw(now) {
    raf = 0;
    if (dead || !model || !width || !height || document.hidden) return;
    try {
      if (tween) {
        const u = clamp((now - tween.time) / 420, 0, 1);
        state.cam = blendCam(tween.from, tween.to, u);
        if (u === 1) {
          tween = null;
          tiles.schedule(state.cam);
        }
      }
      const delta = previous ? Math.min(65, now - previous) : 0;
      if (orbit) state.cam.yaw += delta * 0.0075;
      if (tour && !tween) {
        const before = tourSeconds;
        tourSeconds += delta / 1000;
        const fraction = Math.min(1, tourSeconds / tour.seconds);
        state.cam = tour.at(fraction);
        if (before < tour.seconds * 0.48 && fraction >= 0.48) tiles.schedule(state.cam);
        if (fraction === 1) {
          interrupted();
          tiles.schedule(state.cam);
        }
      }
      const motion = !!tween || orbit || !!tour || now < movingUntil;
      state.budget = adapt(motion ? delta : 0);
      previous = motion ? now : 0;
      state.cam.scale = props.paint.lift;
      const fixed = keepClear(state.cam, model);
      const view = camera(fixed, width, height);
      const changing = gpu.draw(view, state, motion, now);
      annotations(view, motion);
      if (!root.dataset.chartReady) {
        root.dataset.chartReady = "alpine";
        events.ready({
          source: model.source,
          photo: model.photo,
          lo: model.detail.lo,
          hi: model.detail.hi,
          ground: model.stations.map((p) => p.at[2]),
          span: model.detail.span,
          resolution: model.detail.size,
          closeSpacing: model.coreBox
            ? Math.round((10 * model.coreBox[2]) / model.coreBox[3]) / 10
            : undefined,
        });
        window.dispatchEvent(new Event("noreast-chart-ready"));
      }
      if (!motion) {
        root.dataset.distance = String(Math.round(state.cam.distance));
        root.dataset.angle = String(Math.round(state.cam.tilt));
        if (state.style === 2) $("interval").textContent = contourInterval(state.cam, model) + " m contours";
      }
      if (tween || orbit || tour || changing) request();
    } catch {
      fail();
    }
  }
  function resize() {
    const w = root.clientWidth,
      h = root.clientHeight;
    if (!w || !h || (w === width && h === height)) return;
    width = w;
    height = h;
    if (!model) return;
    if (state.trail) profile.fit();
    else if (untouched) {
      tween = null;
      state.cam = defaults(model, width, height, state.pose);
    }
    pins.refresh(true);
    request();
  }
  const watch = new ResizeObserver(resize);
  watch.observe(root);
  document.addEventListener("visibilitychange", visibility);
  canvas.addEventListener("webglcontextlost", fail);
  async function begin() {
    const data = await loadScene(init.terrain, init.place, init.places, pending.signal);
    if (dead) return;
    gpu = renderer(canvas);
    gpu.populate(data, light());
    data.woods.width = data.woods.height = 1;
    model = data.m;
    width = root.clientWidth;
    height = root.clientHeight;
    state.cam = defaults(model, width || 390, height || 485);
    state.selected = model.stations[props.level];
    tiles = stream(
      model,
      gpu,
      light,
      (kind) => {
        if (dead) return;
        if (kind === "skyline") root.dataset.skyline = "outer";
        else if (kind === "forest") root.dataset.forest = "canopy";
        else if (kind === "surroundings") root.dataset.surroundings = "canopy";
        else if (kind === "branches") root.dataset.trees = "modeled";
        else if (kind === "clearings") root.dataset.cuts = "mapped";
        else if (kind === "structures") root.dataset.structures = "mapped";
        else if (kind === "horizon") {
          root.dataset.horizon = "ridge";
          pins.refresh(true);
        } else if (kind !== "survey") root.dataset.detail = kind;
        if (state.selected?.id && kind === "ridge") state.cam.target = state.selected.at.slice();
        if (kind === "survey") {
          root.dataset.survey = "close";
          profile.refine();
        }
        request();
      },
      () => state.style === 1,
    );
    pins.build(model, report());
    update(props);
    request();
  }
  function destroy() {
    if (dead) return;
    dead = true;
    pending.abort();
    watch.disconnect();
    window.clearTimeout(settleTimer);
    cancelAnimationFrame(raf);
    input.dispose();
    profile.hide();
    document.removeEventListener("visibilitychange", visibility);
    canvas.removeEventListener("webglcontextlost", fail);
    tiles?.dispose();
    gpu?.dispose();
    $("markers").replaceChildren();
    delete root.dataset.chartReady;
    delete root.dataset.horizon;
    delete root.dataset.surroundings;
    delete root.dataset.structures;
    delete root.dataset.skyline;
    delete root.dataset.forest;
    delete root.dataset.cuts;
    delete root.dataset.trees;
    delete root.dataset.detail;
    delete root.dataset.survey;
    model = null;
  }
  begin().catch(() => {
    if (!dead) fail();
  });
  return { command, update, destroy };
}
