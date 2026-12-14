/**
 * Dev-only owner tool behind /verify-spots: GET returns data/spots.json as it is on disk, POST { id, lat, lon, verified: true }
 * writes one spot's position back as "verified". In production both answer 404 — this never ships to users.
 * The write goes through spliceSpot, which edits only that spot's `location`, `confidence` and `verification` spans and
 * leaves the rest of the file byte-identical (indent, key order, `124.0` style numbers, trailing newline).
 */

import { readFile, writeFile } from "node:fs/promises";
import { z } from "zod";
import { spotsFile } from "./projectRoot";
import { spliceSpot } from "./spliceSpot";

export const dynamic = "force-dynamic";

const METHOD = "hand-placed on Esri World Imagery (verify-spots page)";
const isDev = () => process.env.NODE_ENV !== "production";

const Body = z.object({
  id: z.string().min(1),
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
  verified: z.literal(true),
});

/** Local calendar date, YYYY-MM-DD (the owner's machine clock, not UTC). */
const today = () => {
  const d = new Date(), p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

export async function GET() {
  if (!isDev()) return Response.json({ error: "not found" }, { status: 404 });
  const text = await readFile(spotsFile(), "utf8");
  return new Response(text, { headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
}

let writeQueue: Promise<void> = Promise.resolve();

export async function POST(request: Request) {
  if (!isDev()) return Response.json({ error: "not found" }, { status: 404 });
  let raw: unknown;
  try { raw = await request.json(); } catch { return Response.json({ error: "body must be JSON" }, { status: 400 }); }
  const parsed = Body.safeParse(raw);
  if (!parsed.success) return Response.json({ error: "expected { id, lat (-90..90), lon (-180..180), verified: true }", issues: parsed.error.issues }, { status: 400 });
  const { id, lat, lon } = parsed.data;

  const run = async () => {
    const file = spotsFile();
    const text = await readFile(file, "utf8");
    let result;
    try { result = spliceSpot(text, { id, lat, lon, date: today(), method: METHOD }); }
    catch (e) { return Response.json({ error: e instanceof Error ? e.message : "rewrite failed" }, { status: 500 }); }
    if (!result) return Response.json({ error: `no spot with id ${JSON.stringify(id)}` }, { status: 404 });
    await writeFile(file, result.text, "utf8");
    return Response.json({ ok: true, spot: result.spot, movedM: result.movedM }, { headers: { "Cache-Control": "no-store" } });
  };
  const next = writeQueue.then(run, run);
  writeQueue = next.then(() => undefined, () => undefined);
  return next;
}
