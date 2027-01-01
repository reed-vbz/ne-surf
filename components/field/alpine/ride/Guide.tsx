import { useMemo, useState } from "react";
import type { Course, Sample, Line } from "./course";
import type { Downhill } from "./physics";
import type { Mountain } from "./mountain";
import ui from "./ride.module.css";

// North stays up. Rebuild the whole line only when the trail changes.
// The forward view is in local metres, capped at a few dozen samples.
function route(c: Course) {
  const p = c.points;
  const x = p.map((v) => v.x),
    y = p.map((v) => v.y);
  const x0 = Math.min(...x),
    x1 = Math.max(...x);
  const y0 = Math.min(...y),
    y1 = Math.max(...y);
  const scale = 82 / Math.max(1, x1 - x0, y1 - y0);
  const px = (v: Sample) => 50 + scale * (v.x - (x0 + x1) * 0.5);
  const py = (v: Sample) => 50 - scale * (v.y - (y0 + y1) * 0.5);
  const pos = (v: Sample) => px(v).toFixed(2) + "," + py(v).toFixed(2);
  const path =
    "M" +
    p
      .filter((_, i) => i % Math.ceil(p.length / 175) === 0 || i === p.length - 1)
      .map(pos)
      .join(" ");
  return { path, pos, end: pos(p[p.length - 1]), start: pos(p[0]) };
}
// Static geometry in local metres. Only the SVG transform changes as
// the player turns. Re-index after 40 m of travel, not every HUD tick.
function roads(mountain: Mountain | undefined, x: number, y: number, c: Course) {
  if (!mountain) return "";
  const seen = new Map<Line, Set<number>>();
  mountain.visit(x, y, 248, ({ line, i }) => {
    if (line === c.line) return;
    let parts = seen.get(line);
    if (!parts) seen.set(line, (parts = new Set()));
    parts.add(i);
  });
  const point = ([u, v]: number[]) => (u - x).toFixed(1) + "," + (y - v).toFixed(1) + " ";
  let path = "";
  for (const [line, spans] of seen) {
    let last = -1;
    for (const i of Array.from(spans).sort((a, b) => a - b)) {
      if (last !== i - 1) path += "M" + point(line.path[i - 1]);
      path += point(line.path[i]);
      last = i;
    }
  }
  return path;
}
function preview(run: Downhill) {
  const c = run.course,
    here = run.position;
  const angle = Math.atan2(here.dx, here.dy);
  const s = Math.sin(angle),
    cs = Math.cos(angle);
  const scale = 0.51;
  const pos = (p: Sample) => {
    const dx = p.x - here.x,
      dy = p.y - here.y;
    return (50 + (dx * cs - dy * s) * scale).toFixed(2) + "," + (81 - (dy * cs + dx * s) * scale).toFixed(2);
  };
  const near = Math.max(run.s - 45, 0),
    far = Math.min(run.s + 195, c.line.length);
  let path = "M" + pos(c.sample(near));
  for (let d = near + 6; d < far; d += 6) path += " " + pos(c.sample(d));
  path += " " + pos(c.sample(far));
  return {
    pos,
    path,
    start: near === 0 ? pos(c.points[0]) : null,
    end: far === c.line.length ? pos(c.points.at(-1)!) : null,
  };
}

export function Guide({ run }: { run: Downhill }) {
  const [override, change] = useState<boolean | null>(null);
  const close = override ?? (!!run.glide && (run.connected || run.glide.gap > 5 || !run.glide.full));
  const c = run.course;
  const full = useMemo(() => route(c), [c]);
  const { pos, start, end, path } = close ? preview(run) : full;
  const here = run.position;
  const tileX = Math.round(here.x / 40) * 40,
    tileY = Math.round(here.y / 40) * 40;
  const mountain = close && run.glide ? run.mountain : undefined;
  const network = useMemo(() => roads(mountain, tileX, tileY, c), [mountain, tileX, tileY, c]);
  const heading = (Math.atan2(here.dx, here.dy) * 180) / Math.PI;
  const face = close ? 0 : heading;
  const upcoming =
    run.mode === "gates"
      ? c.gates.slice(run.gate, run.gate + 4).map((g) => g.point)
      : c.forks
          .filter((f) => f.at > run.s)
          .slice(0, 4)
          .map((f) => c.sample(f.at));
  return (
    <button
      className={ui.guide}
      onClick={() => change(!close)}
      aria-label={close ? "Show full trail" : "Show upcoming turns"}
      aria-pressed={close}
    >
      <svg viewBox="0 0 100 100" aria-hidden="true">
        <path
          stroke="#425b70"
          strokeWidth=".5"
          d="M25 0V100M50 0V100M75 0V100M0 25H100M0 50H100M0 75H100"
          fill="none"
        />
        {network && (
          <path
            d={network}
            stroke="#8caec7"
            strokeWidth="3.6"
            strokeLinecap="round"
            opacity=".84"
            fill="none"
            transform={`translate(50 81) rotate(${-heading}) scale(.51) translate(${tileX - here.x} ${here.y - tileY})`}
          />
        )}
        <path
          d={path}
          strokeWidth={close ? 10 : 5}
          strokeLinecap="round"
          strokeLinejoin="round"
          stroke="#345873"
          fill="none"
        />
        <path
          d={path}
          stroke="#b7e1ff"
          strokeWidth={close ? 2.8 : 2.25}
          strokeLinecap="round"
          strokeLinejoin="round"
          fill="none"
        />
        {upcoming.map((v, i) => (
          <circle
            key={i}
            transform={"translate(" + pos(v) + ")"}
            r="2.6"
            stroke="#102636"
            strokeWidth="1"
            fill="#ffb37e"
          />
        ))}
        {start && <circle transform={"translate(" + start + ")"} r="2.5" fill="white" />}
        {end && (
          <rect
            transform={"translate(" + end + ")"}
            x="-3"
            y="-3"
            width="6"
            height="6"
            stroke="#b7e1ff"
            strokeWidth="1"
            fill="#101f30"
          />
        )}
        <g transform={"translate(" + pos(here) + ") rotate(" + face + ")"}>
          <circle r="7" fill="#0c1f30" />
          <path d="M0 -6 4 4 0 2 -4 4Z" fill="var(--orange)" stroke="#ffe1cb" strokeWidth=".65" />
        </g>
      </svg>
      <small>{close ? "Ahead" : c.descent?.base ? "To base" : "Trail"}</small>
    </button>
  );
}
