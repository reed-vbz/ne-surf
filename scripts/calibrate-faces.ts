/**
 * Pair our daytime-max face per spot per day with the NWS surf-zone forecast for that spot's zone, archive the pairs,
 * and refit the period bins of data/face-calibration.json once a bin has enough evidence. The breaking-wave reference
 * the face calibration rests on (the buoy side is workers/nesurf/calibrate.py).
 *
 *   npx tsx scripts/calibrate-faces.ts [--quiet] [--force] [--no-write]
 *
 * Reads  public/cache/manifest.json -> runs/<revision>/{ww3,hrrr,ecmwf}, public/cache/{tides,calibration}, data/bathymetry.json
 *        public/cache/reference/surfzone.json      (workers/nesurf/fetch_surfzone.py)
 *        workers/.verification/faces/pairs.jsonl   (every earlier pair; append-only, unique on spot+day+issued)
 * Writes workers/.verification/faces/pairs.jsonl, workers/.verification/faces/last-paired.txt (the reference's generated_at)
 *        public/cache/reference/face-fit.json      (diagnostics: every bin, fitted or not, and today's table)
 *        data/face-calibration.json                (only the `fitted` array; the seed is never touched)
 *
 * A pair: {spot, day, issued, office, zone, coast, lead_days, nws_lo, nws_hi, ref_lo, ref_hi, ref_src, our_face_ft, our_hb_ft,
 * tp_s, usable_hs_m}. The scale we match is Surfline's (what every other swell forecast reads like): ref is a Surfline daily
 * height when one was noted by hand for that spot and day (workers/.verification/faces/surfline.jsonl; Surfline has no API
 * and is not scraped), else the NWS value times office_scale (data/face-calibration.json; Boston/Norton quotes ~2x Surfline).
 * our_hb_ft is the face recomputed with unit transfer for every partition, so k = ref_mid / our_hb is the empirical factor a bin needs.
 * Fit per bin: median k over pairs at leads 0-2 days (further out both sides are guessing), used only with >= min_pairs
 * over >= min_days distinct issue days. Pairs that carry both references also report the NWS/Surfline ratio per office, the
 * evidence for refining office_scale by hand.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import bathyJson from "@/data/bathymetry.json";
import calibration from "@/data/face-calibration.json";
import type { Bathymetry, Calibration, EcmwfSpots, HrrrIndex, HrrrSpots, TideStation, Ww3Index, Ww3Spots } from "@/lib/cache";
import { dayKeyOf, forecastFor, isDaylight, type ForecastData, type ForecastPoint } from "@/lib/forecast";
import type { FaceCalibration } from "@/lib/quality/breaking";
import { scoreSpot } from "@/lib/quality/score";
import { SPOTS } from "@/lib/spots";

const ROOT = process.cwd();
const CACHE = process.env.NESURF_CACHE_DIR ?? join(ROOT, "public/cache");
const ARCHIVE = process.env.NESURF_ARCHIVE_DIR ?? join(ROOT, "workers/.verification");
// A mixed sea has a different transfer per train. Dividing the combined
// height by the dominant train's factor biases the reference used to refit it.
const UNIT_TRANSFER: FaceCalibration = {
  seed: { a: 1, b: 0, lo: 1, hi: 1 }, fitted: [], min_pairs: 0, min_days: 0,
};
const BINS: Array<[number, number]> = [[0, 5.5], [5.5, 7.5], [7.5, 9.5], [9.5, 11.5], [11.5, 99]];
const args = new Set(process.argv.slice(2));
const quiet = args.has("--quiet"), force = args.has("--force"), noWrite = args.has("--no-write");
const say = (...a: unknown[]) => { if (!quiet) console.log(...a); };
const J = <T,>(p: string): T | null => (existsSync(p) ? (JSON.parse(readFileSync(p, "utf8")) as T) : null);

interface Period { label: string; date: string; night: boolean; surf: Array<{ coast: string | null; lo: number; hi: number; raw: string }> }
interface Product { office: string; issued: string; zones: Array<{ ugc: string; name: string; periods: Period[] }> }
interface Reference { generated_at: string; products: Record<string, Product> }
interface Pair { spot: string; day: string; issued: string; office: string; zone: string; coast: string | null; lead_days: number; nws_lo: number; nws_hi: number;
  ref_lo: number; ref_hi: number; ref_src: "surfline" | "nws"; our_face_ft: number; our_hb_ft: number; tp_s: number; usable_hs_m: number }
interface SurflineNote { spot: string; day: string; lo: number; hi: number }
type Cal = FaceCalibration & { office_scale?: Record<string, number | string> };

function loadRun(): ForecastData | null {
  const m = J<{ revision?: string }>(join(CACHE, "manifest.json"));
  const base = m?.revision && /^\d{10}-[a-f0-9]{8}$/.test(m.revision) ? join(CACHE, "runs", m.revision) : CACHE;
  const wi = J<Ww3Index>(join(base, "ww3/index.json")), ws = J<Ww3Spots>(join(base, "ww3/spots.json"));
  if (!wi || !ws || ws.cycle !== wi.cycle) return null;
  const hi = J<HrrrIndex>(join(base, "hrrr/index.json")), hs = J<HrrrSpots>(join(base, "hrrr/spots.json"));
  const ti = J<{ stations: Array<{ id: string }> }>(join(CACHE, "tides/index.json"));
  const tides: Record<string, TideStation> = {};
  for (const st of ti?.stations ?? []) { const t = J<TideStation>(join(CACHE, "tides", `${st.id}.json`)); if (t) tides[st.id] = t; }
  const cal = J<Calibration>(join(CACHE, "calibration/latest.json"));
  return { ww3: { index: wi, spots: ws }, hrrr: hi && hs && hs.cycle === hi.cycle ? { index: hi, spots: hs } : null,
    ecmwf: J<EcmwfSpots>(join(base, "ecmwf/spots.json")), tides, cal: cal?.cycle === wi.cycle ? cal : null, bathy: bathyJson as unknown as Bathymetry, checkedAt: Date.now() };
}

/** Daytime maximum face per New York day, with the point it came from. */
function dayMaxima(points: ForecastPoint[], loc: { lat: number; lon: number }): Map<string, ForecastPoint> {
  const out = new Map<string, ForecastPoint>();
  for (const p of points) {
    if (!isDaylight(Date.parse(p.valid_time), loc)) continue;
    const k = dayKeyOf(p.valid_time), b = out.get(k);
    if (!b || p.result.face_ft > b.result.face_ft) out.set(k, p);
  }
  return out;
}

function nwsFor(ref: Reference, zone: string, coast: string | undefined): { office: string; issued: string; byDay: Map<string, { lo: number; hi: number }> } | null {
  for (const prod of Object.values(ref.products)) {
    const z = prod.zones.find((z) => z.name.toLowerCase().split(" / ").some((n) => n === zone.toLowerCase()));
    if (!z) continue;
    const byDay = new Map<string, { lo: number; hi: number }>();
    for (const q of z.periods) {
      if (q.night || !q.surf.length) continue;
      // the sub-coast when the period splits one; the extended days carry a single unlabelled value for the whole zone
      const s = q.surf.find((s) => (coast ? s.coast?.toLowerCase() === coast.toLowerCase() : s.coast === null)) ?? q.surf.find((s) => s.coast === null) ?? (coast ? undefined : q.surf[0]);
      if (!s) continue;
      const prev = byDay.get(q.date);   // two day periods on one date (REST OF TODAY + ...): keep the larger
      if (!prev || s.hi > prev.hi) byDay.set(q.date, { lo: s.lo, hi: s.hi });
    }
    return { office: prod.office, issued: prod.issued, byDay };
  }
  return null;
}

const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : NaN; };

function main(): number {
  const ref = J<Reference>(join(CACHE, "reference/surfzone.json"));
  if (!ref) { say("no reference/surfzone.json yet (run nesurf.fetch_surfzone)"); return 1; }
  const dir = join(ARCHIVE, "faces"); mkdirSync(dir, { recursive: true });
  const marker = join(dir, "last-paired.txt");
  if (!force && existsSync(marker) && readFileSync(marker, "utf8").trim() === ref.generated_at) { say("reference unchanged since last pairing"); return 0; }
  const data = loadRun();
  if (!data?.ww3) { say("no served run"); return 1; }
  const cal = calibration as Cal;
  const scale = (office: string) => { const v = cal.office_scale?.[office]; return typeof v === "number" ? v : 1; };
  const notes = new Map<string, SurflineNote>();
  const notesPath = join(dir, "surfline.jsonl");
  if (existsSync(notesPath)) for (const ln of readFileSync(notesPath, "utf8").split("\n")) if (ln.trim()) { const n = JSON.parse(ln) as SurflineNote; notes.set(`${n.spot}|${n.day}`, n); }
  const cycleDay = dayKeyOf(data.ww3.index.cycle);
  const pairsPath = join(dir, "pairs.jsonl");
  const seen = new Set<string>();
  const all: Pair[] = [];
  if (existsSync(pairsPath)) for (const ln of readFileSync(pairsPath, "utf8").split("\n")) if (ln.trim()) { const p = JSON.parse(ln) as Pair; all.push(p); seen.add(`${p.spot}|${p.day}|${p.issued}`); }

  const fresh: Pair[] = [];
  const table: string[] = [];
  for (const spot of SPOTS) {
    if (!spot.nws_surf_zone) continue;
    const nws = nwsFor(ref, spot.nws_surf_zone.zone, spot.nws_surf_zone.coast);
    if (!nws) { say(`  ${spot.id}: zone "${spot.nws_surf_zone.zone}" not in today's products`); continue; }
    const maxima = dayMaxima(forecastFor(spot, data), spot.location);
    const row: string[] = [];
    for (const [day, v] of [...nws.byDay.entries()].sort()) {
      const p = maxima.get(day);
      if (!p || !p.result.dominant) continue;
      const tp = p.result.dominant.tp;
      const raw = scoreSpot(spot, p.cond, UNIT_TRANSFER);
      const lead = Math.round((Date.parse(day) - Date.parse(cycleDay)) / 86_400_000);
      const note = notes.get(`${spot.id}|${day}`);
      const ref = note ? { lo: note.lo, hi: note.hi, src: "surfline" as const } : { lo: +(v.lo * scale(nws.office)).toFixed(2), hi: +(v.hi * scale(nws.office)).toFixed(2), src: "nws" as const };
      const pair: Pair = { spot: spot.id, day, issued: nws.issued, office: nws.office, zone: spot.nws_surf_zone.zone, coast: spot.nws_surf_zone.coast ?? null, lead_days: lead,
        nws_lo: v.lo, nws_hi: v.hi, ref_lo: ref.lo, ref_hi: ref.hi, ref_src: ref.src,
        our_face_ft: +p.result.face_ft.toFixed(2), our_hb_ft: +raw.face_ft.toFixed(2), tp_s: tp, usable_hs_m: +p.result.usable_hs_m.toFixed(2) };
      const fmt = (lo: number, hi: number) => (lo === hi ? `${lo}` : `${lo}-${hi}`);
      row.push(`${day.slice(5)} ${p.result.face_ft.toFixed(1).padStart(4)} vs ${note ? `SL ${fmt(note.lo, note.hi)}` : `NWS ${fmt(v.lo, v.hi)}→${fmt(ref.lo, ref.hi)}`}`);
      const key = `${pair.spot}|${pair.day}|${pair.issued}`;
      if (!seen.has(key)) { seen.add(key); fresh.push(pair); all.push(pair); }
    }
    table.push(`${spot.id.padEnd(28)} ${(spot.nws_surf_zone.zone + (spot.nws_surf_zone.coast ? ` ${spot.nws_surf_zone.coast}` : "")).padEnd(28)} ${row.join(" | ")}`);
  }
  say(`ours (daytime max face, ft) vs reference (SL = Surfline noted by hand; NWS zone → scaled to Surfline's scale), by day:\n${table.join("\n")}`);

  // fit
  // Leads 0-2 days (further out both sides are guessing); surfable days only (a "2 ft" floor against a 1 ft day says nothing
  // about the transfer); one sample per zone-day when the reference is the NWS, since the seven NH spots share one number
  // (their faces are averaged), while a Surfline note is per spot.
  const near = all.filter((p) => p.lead_days >= 0 && p.lead_days <= 2 && p.our_hb_ft > 0.3 && p.ref_hi >= 2);
  const groups = new Map<string, { tp: number[]; hb: number[]; ref: number; issued: string }>();
  for (const p of near) {
    const key = p.ref_src === "surfline" ? `${p.spot}|${p.day}|${p.issued}` : `${p.zone}|${p.coast ?? ""}|${p.day}|${p.issued}`;
    const g = groups.get(key) ?? { tp: [], hb: [], ref: (p.ref_lo + p.ref_hi) / 2, issued: p.issued };
    g.tp.push(p.tp_s); g.hb.push(p.our_hb_ft); groups.set(key, g);
  }
  const samples = [...groups.values()].map((g) => ({ tp: median(g.tp), k: g.ref / (g.hb.reduce((a, b) => a + b, 0) / g.hb.length), issued: g.issued }));
  const fitted = BINS.map(([lo, hi]) => {
    const ss = samples.filter((s) => s.tp >= lo && s.tp < hi);
    const days = new Set(ss.map((s) => s.issued.slice(0, 10))).size;
    const k = ss.length ? +median(ss.map((s) => s.k)).toFixed(3) : null;
    return { tp_lo: lo, tp_hi: hi, k, n: ss.length, days, used: k !== null && ss.length >= cal.min_pairs && days >= cal.min_days };
  });
  say(`\nfit (leads 0-2 d, ref >= 2 ft, ${near.length} pairs in ${samples.length} zone-day samples): ` + fitted.map((b) => `${b.tp_lo}-${b.tp_hi}s k=${b.k ?? "-"} n=${b.n} days=${b.days}${b.used ? " USED" : ""}`).join(" · "));
  // NWS vs Surfline where a day carries both: the evidence behind office_scale
  const officeRatio: Record<string, { n: number; median_nws_over_surfline: number }> = {};
  for (const office of ["gyx", "box"]) {
    const both = all.filter((p) => p.office === office && p.ref_src === "surfline" && p.ref_lo + p.ref_hi > 0);
    const rs = both.map((p) => (p.nws_lo + p.nws_hi) / (p.ref_lo + p.ref_hi));
    if (rs.length) officeRatio[office] = { n: rs.length, median_nws_over_surfline: +median(rs).toFixed(2) };
  }
  say(`office NWS/Surfline ratio: ${JSON.stringify(officeRatio)} (office_scale in use: ${JSON.stringify({ gyx: scale("gyx"), box: scale("box") })})`);
  const diag = { generated_at: new Date().toISOString(), reference_generated_at: ref.generated_at, pairs_total: all.length, pairs_new: fresh.length, surfline_notes: notes.size, bins: fitted, seed: cal.seed, office_scale: { gyx: scale("gyx"), box: scale("box") }, office_ratio: officeRatio, today: table };
  if (noWrite) return 0;
  if (fresh.length) appendFileSync(pairsPath, fresh.map((p) => JSON.stringify(p)).join("\n") + "\n");
  writeFileSync(marker, ref.generated_at + "\n");
  mkdirSync(join(CACHE, "reference"), { recursive: true });
  writeFileSync(join(CACHE, "reference/face-fit.json"), JSON.stringify(diag, null, 1) + "\n");
  const bins = fitted.map((b) => ({ tp_lo: b.tp_lo, tp_hi: b.tp_hi, k: b.k, n: b.n, days: b.days }));
  const file = join(ROOT, "data/face-calibration.json");
  const cur = JSON.parse(readFileSync(file, "utf8")) as FaceCalibration;
  if (JSON.stringify(cur.fitted) !== JSON.stringify(bins)) writeFileSync(file, JSON.stringify({ ...cur, fitted: bins }, null, 1) + "\n");
  say(`\n${fresh.length} new pairs (${all.length} total) -> ${pairsPath}`);
  return 0;
}
process.exit(main());
