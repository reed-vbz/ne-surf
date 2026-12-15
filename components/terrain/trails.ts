import areas from "@/data/terrain-trails.json";
import { frameFor, frameKey } from "./mesh";
import type { Mountain } from "@/lib/mountains";

type Run = [name: string, grade: string, xy: number[]];
export type Trails = {
  runs: Run[];
  choices: { name: string; grade: string }[];
};

export async function loadTrails(m: Mountain, signal: AbortSignal): Promise<Trails | null> {
  if (!Object.hasOwn(areas, m.id)) return null;
  const res = await fetch("/atlas/trails/" + m.id + ".json", { signal });
  if (!res.ok) return null;
  const data: { frame: string; runs: Run[] } = await res.json();
  if (data.frame !== frameKey(frameFor(m)) || !data.runs.length) return null;
  const names = new Map<string, string>();
  for (const [name, grade] of data.runs) {
    if (!name) continue;
    names.set(name, names.has(name) && names.get(name) !== grade ? "mixed" : grade);
  }
  const choices = Array.from(names, ([name, grade]) => ({ name, grade }));
  choices.sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }));
  return { runs: data.runs, choices };
}

export type TrailLayer = { canvas: HTMLCanvasElement; bounds: number[]; selected: boolean };

// Use the available texels for the trail network itself. The surrounding
// transparent gutter keeps clamped samples clear outside the crop.
export function trailBounds(runs: Run[]) {
  let left = 1, right = 0, top = 1, bottom = 0;
  for (const [, , xy] of runs) {
    for (let i = 0; i < xy.length; i += 2) {
      const u = xy[i] / 65535, v = xy[i + 1] / 65535;
      left = Math.min(left, u);
      right = Math.max(right, u);
      top = Math.min(top, v);
      bottom = Math.max(bottom, v);
    }
  }
  const span = Math.max(right - left, bottom - top, 0.16) + 0.04;
  return [(left + right - span) / 2, (top + bottom - span) / 2, 1 / span];
}

// Rasterize once per selection. Terrain UVs handle tilt, occlusion and rotation
// without drawing thousands of line segments again on every camera movement.
export function trailLayer({ runs }: Trails, selected: string): TrailLayer | null {
  const canvas = document.createElement("canvas");
  const size = 1536;
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.lineJoin = ctx.lineCap = "round";
  const bounds = trailBounds(runs);
  const [u, v, scale] = bounds;
  const x = (value: number) => (value / 65535 - u) * scale * size;
  const y = (value: number) => (value / 65535 - v) * scale * size;
  const groups = new Map<string, Path2D>();
  for (const [name, grade, xy] of runs) {
    const key = selected ? (name === selected ? "selected" : "muted") : grade;
    let path = groups.get(key);
    if (!path) groups.set(key, (path = new Path2D()));
    path.moveTo(x(xy[0]), y(xy[1]));
    for (let i = 2; i < xy.length; i += 2) path.lineTo(x(xy[i]), y(xy[i + 1]));
  }
  const paint = (path: Path2D, width: number, color: string) => {
    ctx.lineWidth = width * scale;
    ctx.strokeStyle = color;
    ctx.stroke(path);
  };
  for (const [key, path] of groups) {
    if (key === "selected") continue;
    if (key === "muted") {
      paint(path, 2.2, "#becfda55");
      continue;
    }
    const easy = key === "easy" || key === "novice";
    const hard = ["advanced", "expert", "extreme"].includes(key);
    paint(path, 4.6, "#05101ad9");
    paint(path, 2.55, easy ? "#6be6b4" : key === "intermediate" ? "#5abaff" : hard ? "#f1f5fa" : "#a2aec0");
  }
  const highlight = groups.get("selected");
  if (highlight) {
    paint(highlight, 11, "#0d1621");
    paint(highlight, 7, "#ffa669");
    paint(highlight, 1.6, "#fff3db");
  }
  return { canvas, bounds, selected: !!highlight };
}
