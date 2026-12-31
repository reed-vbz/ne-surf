import { icon } from "./icons.mjs";
import { nearestRuns } from "./lines.mjs";
import { clamp, visible } from "./geo.mjs";

const overlaps = (a, b, g = 6) => a[0] < b[2] + g && a[2] + g > b[0] && a[1] < b[3] + g && a[3] + g > b[1];
const labelName = { summit: "Summit", mid: "Mid", base: "Base" };
const round = (n) => Math.round(n * 2) / 2;

// A peak's label can fit the sky while its dot lands on a value already
// placed below it. Reserve the dot against controls AND existing labels,
// without allocating a rectangle for each obstacle on each camera frame.
export function clearAnchor(x, y, taken) {
  for (const box of taken) {
    if (x > box[0] - 7 && x < box[2] + 7 && y > box[1] - 7 && y < box[3] + 7) return false;
  }
  return true;
}

// The eight preferred slots can all collide near a corner. At rest, a
// forecast label may also tuck alongside the edge of the obstacle. Only
// consider nearby candidates: never draw a leader across half the screen.
export function stationSlot(x, y, width, height, w, h, blockers, stations) {
  const gap = h < 320 ? 4 : 7;
  const keep = blockers.slice();
  const cols = new Set([x - width / 2, x + 16, x - width - 16]);
  const rows = new Set([y - height / 2, y + 16, y - height - 16]);
  for (const [u, v, d] of stations) {
    if (d > 10) keep.push([u - 5, v - 5, u + 5, v + 5]);
  }
  for (const [left, top, right, bottom] of keep) {
    cols.add(left - width - gap - 1).add(right + gap + 1);
    rows.add(top - height - gap - 1).add(bottom + gap + 1);
  }
  let best,
    cost = Infinity;
  for (const left of cols) {
    const l = round(left);
    if (l < 5 || l + width > w - 5 || l > x + 78 || l + width < x - 78) continue;
    for (const top of rows) {
      const t = round(top);
      if (t < 5 || t + height > h - 5 || t > y + 78 || t + height < y - 78) continue;
      const box = [l, t, l + width, t + height];
      const dx = clamp(x, l + 6, l + width - 6) - x;
      const dy = clamp(y, t + 5, t + height - 5) - y;
      const length = Math.hypot(dx, dy);
      if (length > 78 || length >= cost || keep.some((a) => overlaps(box, a, gap))) continue;
      // Keep the stem clear of the neighbouring labels and controls too.
      if (
        blockers.some((a) =>
          [0.25, 0.5, 0.75].some((k) => overlaps([x + k * dx, y + k * dy, x + k * dx, y + k * dy], a, 1)),
        )
      )
        continue;
      cost = length;
      best = { l, t, i: -2 };
    }
  }
  return best;
}

export function markers(stage, holder, choose) {
  let items = [],
    blocked = [],
    dirty = true,
    current,
    runLabels = [];

  function build(m, frame) {
    holder.replaceChildren();
    current = m;
    const make = (p, type) => {
      const anchor = document.createElement("div");
      anchor.className = "a-anchor";
      anchor.dataset.type = type;
      anchor.innerHTML = '<span class="stem"></span><span class="pinDot"></span>';
      const button = document.createElement("button");
      button.type = "button";
      button.className = "a-pin";
      button.dataset.type = type;
      button.dataset.place = type === "peak" ? p.id : type;
      button.innerHTML =
        '<span class="label">' +
        icon(type === "trail" ? "route" : type) +
        "<span><small></small><b></b><em></em></span></span>";
      const title = type === "peak" ? p.name : labelName[type] || "";
      button.querySelector("small").textContent = title;
      anchor.hidden = true;
      if (type === "peak") button.querySelector("small").textContent = frame.elevation(p.m);
      button.onclick = () => choose(p, type);
      anchor.append(button);
      if (type === "summit") {
        const game = document.createElement("button");
        game.type = "button";
        game.className = "a-ride-top";
        game.setAttribute("aria-label", "Ride from summit");
        game.title = "Ride from summit";
        game.innerHTML = icon("ride") + "<span>Ride</span>";
        game.onclick = () => choose(p, "ride");
        anchor.append(game);
      }
      holder.append(anchor);
      return {
        p,
        button,
        anchor,
        type,
        title,
        stem: anchor.firstElementChild,
        dot: anchor.children[1],
        show: false,
        slot: -1,
      };
    };
    items = [...m.stations, ...m.near].map((p, i) => make(p, i > 2 ? "peak" : p.name));
    if (m.tracks.size) runLabels = [make({}, "trail"), make({}, "trail")];
    update(frame);
  }
  function update(frame) {
    for (const [i, { p, button, title, type }] of items.entries()) {
      const peak = type === "peak";
      const [snow, height] = peak ? ["", frame.elevation(p.m)] : frame.labels[i];
      button.querySelector("small").textContent = peak ? height : title;
      button.querySelector("b").textContent = peak ? title : snow;
      button.querySelector("em").textContent = peak ? "" : height;
      const description = title + " · " + (peak ? "" : snow + " snowfall · ") + height;
      button.setAttribute("aria-label", description);
      button.title = description + (peak ? " · Explore peak" : " · Trace elevation");
    }
    dirty = true;
  }
  function measure() {
    const basis = stage.getBoundingClientRect();
    blocked = [...stage.querySelectorAll("[data-block]")]
      .filter((e) => e.offsetWidth && e.offsetHeight)
      .map((e) => {
        const b = e.getBoundingClientRect();
        return [b.left - basis.left, b.top - basis.top, b.right - basis.left, b.bottom - basis.top];
      });
    for (const it of items) {
      it.anchor.hidden = false;
      it.show = true;
    }
    for (const it of items) {
      it.w = it.anchor.offsetWidth;
      it.h = it.anchor.offsetHeight;
      it.slot = -1;
      it.last = null;
    }
    dirty = false;
  }
  function runsAt(view, state, motion) {
    const cam = state.cam;
    if (!runLabels.length) return [];
    const show =
      !motion &&
      !state.trail &&
      state.paint.trails &&
      !state.hidePins &&
      cam.distance < Math.min(930, current.extent * 0.47);
    const next = show
      ? nearestRuns(current, cam).filter((p) => {
          const [x, y, z] = view.project(p.at);
          return (
            z > 10 && x > 15 && x < view.w - 15 && y > 15 && y < view.h - 15 && visible(view, p.at, current)
          );
        })
      : [];
    const compact = view.w < 620 || view.h < 350;
    const picks = [];
    for (const item of runLabels) {
      const run = next[picks.length];
      if (!run || (compact && picks.length)) {
        if (item.show) {
          item.anchor.hidden = true;
          item.show = false;
        }
        continue;
      }
      if (item.p.name !== run.name) {
        item.button.querySelector("small").textContent = run.grade || "Trail";
        item.button.querySelector("b").textContent = run.name;
        item.button.setAttribute("aria-label", "Inspect trail " + run.name);
        item.slot = -1;
        item.w = 0;
      }
      Object.assign(item.p, run);
      if (!item.w) {
        item.anchor.hidden = false;
        item.show = true;
        item.w = item.button.offsetWidth;
        item.h = item.button.offsetHeight;
      }
      picks.push(item);
    }
    return picks;
  }
  function render(view, state, motion) {
    if (!current) return;
    if (dirty) measure();
    const { w, h } = view;
    const tight = w < 660 || h < 430,
      short = h < 320;
    let left = state.pose === "resort" ? (tight ? 1 : 2) : tight ? 3 : 5;
    const taken = blocked.slice(),
      places = [];
    const sorted = items.slice();
    // Existing peak labels get first refusal while rotating. A newly
    // visible neighbor must not displace one that still fits.
    sorted.sort((a, b) => Number(a.type === "peak" && !a.show) - Number(b.type === "peak" && !b.show));
    if (state.selected) {
      const i = sorted.findIndex((it) => it.p === state.selected);
      if (i > 0) sorted.unshift(...sorted.splice(i, 1));
    }
    // Some small areas use one coordinate for two forecast levels. Keep
    // distinct callouts around that shared anchor, with no fictitious offset.
    const stations =
      state.stations && !state.trail && !state.hidePins && state.pose === "resort"
        ? current.stations.map((station) => view.project(station.at))
        : [];
    sorted.push(...runsAt(view, state, motion));
    for (const it of sorted) {
      const { p, button, anchor, type, stem, dot } = it;
      const peak = type === "peak",
        active = p === state.selected;
      const [x, y, z] = view.project(p.at);
      const ax = round(x),
        ay = round(y);
      const trail = type === "trail";
      if (motion && !it.show && it.last && Math.hypot(ax - it.last.x, ay - it.last.y) < 48) continue;
      const allowed = peak ? state.peaks : trail || state.stations;
      const on =
        allowed &&
        !state.trail &&
        !state.hidePins &&
        (active || ((state.pose !== "range" || peak || trail || type === "summit") && (!peak || left > 0)));
      let pick;
      if (
        on &&
        z > 10 &&
        x > 7 &&
        y > 7 &&
        x < w - 7 &&
        y < h - 7 &&
        (!peak || state.pose === "range" || state.cam.distance >= current.extent * 0.9 || active) &&
        clearAnchor(ax, ay, taken) &&
        (!(peak || trail) || !places.some(([u, v]) => Math.hypot(x - u, y - v) < (peak ? 60 : 72))) &&
        visible(view, p.at, current)
      ) {
        const g = peak ? (tight ? 14 : 22) : tight ? 22 : 35,
          r = it.w,
          b = it.h;
        const pos = [
          [0.5, -1, 0, -g],
          [-1, -0.5, -g, 0],
          [0, -0.5, g, 0],
          [0.5, 0, 0, g],
          [-1, -1, -g, -g * 0.59],
          [0, -1, g, -g * 0.59],
          [-1, 0, -g, g * 0.62],
          [0, 0, g, g * 0.62],
        ];
        const order =
          peak || type === "summit"
            ? [0, 4, 5, 1, 2, 3, 6, 7]
            : type === "mid"
              ? [2, 1, 5, 4, 6, 7, 0, 3]
              : [3, 7, 6, 1, 2, 4, 5, 0];
        // Keep the leader on the same side of its summit while moving.
        // If it runs into a control or another label, wait for a little
        // screen travel before letting it enter again on the other side.
        // At rest all normal placements remain available.
        const fixed = motion && it.show && it.last;
        if (!fixed && it.slot >= 0) order.unshift(it.slot);
        for (const i of fixed ? [it.slot] : order) {
          const [fx, fy, dx, dy] = fixed ? [0, 0, -it.last.dx, -it.last.dy] : pos[i];
          const l = round(ax + (fx === 0.5 ? -0.5 : fx) * r + dx),
            t = round(ay + fy * b + dy);
          const box = [l, t, l + r, t + b];
          if (
            l < 5 ||
            l + r > w - 5 ||
            t < 5 ||
            t + b > h - 5 ||
            taken.some((a) => overlaps(box, a, (short ? 4 : 7) + (motion && !it.show ? 4 : 0)))
          )
            continue;
          if (places.some(([u, v]) => overlaps(box, [u, v, u, v], 10))) continue;
          if (stations.some(([u, v, d]) => d > 10 && overlaps(box, [u, v, u, v], 8))) continue;
          pick = { l, t, i };
          taken.push(box);
          places.push([x, y]);
          break;
        }
        if (!pick && stations.length && !peak && !trail && !motion) {
          pick = stationSlot(ax, ay, r, b, w, h, taken, stations);
          if (pick) {
            taken.push([pick.l, pick.t, pick.l + r, pick.t + b]);
            places.push([x, y]);
          }
        }
      }
      if (!pick) {
        if (it.show) {
          anchor.hidden = true;
          it.show = false;
        }
        if (!motion) {
          it.slot = -1;
          it.last = null;
        }
        continue;
      }
      if (peak) left--;
      const { l, t, i } = pick;
      const dx = ax - l,
        dy = ay - t;
      it.last ??= {};
      it.last.x = ax;
      it.last.y = ay;
      it.last.dx = dx;
      it.last.dy = dy;
      if (!it.show) {
        it.show = true;
        anchor.hidden = false;
      }
      if (it.active !== active) {
        button.setAttribute("aria-pressed", String(active));
        anchor.dataset.active = String(active);
        it.active = active;
      }
      if (it.slot !== i || i === -2) {
        it.slot = i;
        const endX = clamp(dx, 6, it.w - 6),
          endY = clamp(dy, 5, it.h - 5);
        stem.style.left = dot.style.left = dx + "px";
        stem.style.top = dot.style.top = dy + "px";
        stem.style.width = Math.hypot(endX - dx, endY - dy) + "px";
        stem.style.transform = "rotate(" + Math.atan2(endY - dy, endX - dx) + "rad)";
      }
      anchor.style.transform = "translate3d(" + l + "px," + t + "px,0)";
    }
  }
  return {
    build,
    update,
    render,
    refresh: (reset = false) => {
      dirty = true;
      if (reset) for (const it of items) it.slot = -1;
    },
  };
}
