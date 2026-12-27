/**
 * Static mountain pages (F-D; CONTRACTS C8, C15; DESIGN 5.5 "Pages", F6): one page per catalogue entry with `page: true`,
 * prerendered at build from `public/data/mountains.json` (read with node fs, once per build). `dynamicParams = false`: any
 * other id is a 404, and an id that is not in the page set is `notFound()` as well. The route copies `app/spots/[id]`:
 * awaited params, `generateStaticParams`, `generateMetadata`.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { notFound } from "next/navigation";
import MountainView from "@/components/mountains/MountainView";
import { kindWord, mountainStaticParams, pageMountains } from "@/components/mountains/mountainData";
import type { Mountain } from "@/lib/mountains";

export const dynamicParams = false;

// from this file, not process.cwd(): `next dev <dir>` keeps the launcher's working directory (the workspace folder here)
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const CATALOGUE = join(ROOT, "public", "data", "mountains.json");
let cached: { pages: Mountain[]; generatedAt: string } | null = null;
/** The catalogue's `page: true` entries and its `generated_at`, read once per build. */
function catalogue(): { pages: Mountain[]; generatedAt: string } {
  if (!cached) {
    const raw: unknown = JSON.parse(readFileSync(CATALOGUE, "utf8"));
    const generatedAt = typeof raw === "object" && raw !== null && typeof (raw as { generated_at?: unknown }).generated_at === "string"
      ? (raw as { generated_at: string }).generated_at : "";
    cached = { pages: pageMountains(raw), generatedAt };
  }
  return cached;
}
const byId = (id: string) => catalogue().pages.find(m => m.id === id);
// the mountain webcams published by scripts/check-webcams.mjs --mountains (public/data/mountain-cams.json): the count on the page's
// camera mark, which opens them on the map (?snow=1&m=<id>&cams=1); no census file = no mark
const CAMS = join(ROOT, "public", "data", "mountain-cams.json");
let camCounts: Map<string, number> | null = null;
function camsAt(id: string): number {
  if (!camCounts) {
    camCounts = new Map();
    try {
      const raw = JSON.parse(readFileSync(CAMS, "utf8")) as { cams?: Array<{ mountainId?: string | null }> };
      for (const c of raw.cams ?? []) if (c.mountainId) camCounts.set(c.mountainId, (camCounts.get(c.mountainId) ?? 0) + 1);
    } catch { /* no census yet */ }
  }
  return camCounts.get(id) ?? 0;
}

export function generateStaticParams() {
  return mountainStaticParams(JSON.parse(readFileSync(CATALOGUE, "utf8")));
}

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const m = byId(id);
  return {
    title: m ? `${m.name} snow forecast` : { absolute: "Nor’easter" },
    description: m ? `${kindWord(m.kind)} in the ${m.region}. Compare the week ahead at the summit, mid-mountain and base, with local forecast times and recent snow where available.` : undefined,
  };
}

export default async function MountainPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const m = byId(id);
  if (!m) notFound();
  return <MountainView id={m.id} mountain={m} catalogueDate={catalogue().generatedAt || undefined} cams={camsAt(m.id)} />;
}
