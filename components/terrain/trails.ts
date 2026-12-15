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

// Rasterize once per selection. Terrain UVs handle tilt, occlusion and rotation
// without drawing thousands of line segments again on every camera movement.
export function trailLayer({ runs }: Trails, selected: string) {
  const canvas = document.createElement("canvas");
  const size = 1536;
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.lineJoin = ctx.lineCap = "round";
  const groups = new Map<string, Path2D>();
  for (const [name, grade, xy] of runs) {
    const key = selected ? (name === selected ? "selected" : "muted") : grade;
    let path = groups.get(key);
    if (!path) groups.set(key, (path = new Path2D()));
    const s = size / 65535;
    path.moveTo(xy[0] * s, xy[1] * s);
    for (let i = 2; i < xy.length; i += 2) path.lineTo(xy[i] * s, xy[i + 1] * s);
  }
  const paint = (path: Path2D, width: number, color: string) => {
    ctx.lineWidth = width;
    ctx.strokeStyle = color;
    ctx.stroke(path);
  };
  for (const [key, path] of groups) {
    if (key === "selected") continue;
    if (key === "muted") {
      paint(path, 3, "#1d385b66");
      continue;
    }
    const easy = key === "easy" || key === "novice";
    const hard = ["advanced", "expert", "extreme"].includes(key);
    paint(path, 5.5, hard ? "#e0f3ffe6" : "#071422e6");
    paint(path, 3.2, easy ? "#66efb6" : key === "intermediate" ? "#59baff" : hard ? "#0a1626" : "#cfdbeb");
  }
  const highlight = groups.get("selected");
  if (highlight) {
    paint(highlight, 12, "#081624");
    paint(highlight, 7, "#ffcf66");
  }
  return canvas;
}
