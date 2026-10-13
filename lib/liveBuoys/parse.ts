/**
 * Pure parsers and merge rules for the live buoy API. No I/O here: fetch.ts hands in raw response text, so every rule below
 * is unit-tested against real rows (parse.test.ts). Units are the sources' own: m, s, °true FROM, m/s, °C. Missing is null,
 * never 0. Every observation is stamped at the END of its wave sample, in UTC:
 *   NDBC-owned hulls      the .spec stamp (see CARRY_LO): NDBC's wave-acquisition table puts these hulls' 20-min samples at
 *                         :20-:40 and :50-:10, every .spec stamp is :10/:40, while the .txt DPD row is 10 min later
 *   other NDBC .txt       row stamp (the CDIP-run buoys prove it: CDIP sample start + 30 min == NDBC row stamp)
 *   CDIP THREDDS          waveTimeBounds upper bound. waveTime is the sample START and the length differs by station:
 *                         160 is 1800 s (13:30 -> 14:00), 263/147/192/250 are 1600 s (14:00 -> 14:26:40, NDBC prints 14:26),
 *                         so a fixed +30 min would be 3 min 20 s late on those
 *   NERACOOS ERDDAP       actual_time ("Actual time of observation"), 18-20 min before the nominal hour `time` it is filed
 *                         under (A01 14:00Z = 13:41:40, B01/E01 14:00Z = 13:40:00 on 2026-09-29). NDBC relays the nominal
 *                         hour, so the nominal stamp is kept as t_nominal for the merge
 */

import type { StationDef, WaveSource } from "./stations";

export interface Obs {
  t: string;
  /** NERACOOS only: the nominal hour the record is filed under (ERDDAP `time`, also NDBC's relay stamp) when t differs */
  t_nominal?: string;
  hs_m: number | null;
  /** peak (dominant) period; decimal when a decimal source exists */
  tp_s: number | null;
  /** true when tp_s is NDBC's whole-second DPD because no decimal period could be matched */
  tp_whole?: boolean;
  /** average period as each source defines it: NDBC-owned hulls sqrt(m0/m2); CDIP waveTa (and NDBC's APD for CDIP-run
   *  buoys) m0/m1, which runs longer for the same sea (NDBC faq/wavecalc.shtml). NERACOOS publishes none. */
  apd_s: number | null;
  /** waves FROM, degrees true (see StationDef.dirKind for peak vs mean) */
  dir_deg: number | null;
  wspd_ms: number | null; wdir_deg: number | null; gust_ms: number | null; wtmp_c: number | null;
  /** which feed this point came from (a CDIP/NERACOOS station falls back to, or is extended by, NDBC .txt points) */
  src: WaveSource;
}
export interface Partition { hs_m: number | null; tp_s: number | null; dir_deg: number | null }
export interface Split {
  /** same stamp as the Obs it belongs to, which is the .spec record's own stamp (spec_t, kept for traceability) */
  t: string; spec_t: string;
  swell: Partition; windsea: Partition;
  /** NDBC's categorical STEEPNESS word (SWELL / AVERAGE / STEEP / VERY_STEEP) */
  steepness: string | null;
}

export interface NdbcRow {
  t: number;
  wdir: number | null; wspd: number | null; gst: number | null;
  wvht: number | null; dpd: number | null; apd: number | null; mwd: number | null; wtmp: number | null;
}
export interface SpecRow {
  t: number;
  wvht: number | null; swh: number | null; swp: number | null; wwh: number | null; wwp: number | null;
  swd: number | null; wwd: number | null; steepness: string | null; apd: number | null; mwd: number | null;
}
export interface CdipRow { t: number; hs: number | null; tp: number | null; dp: number | null; ta: number | null }
export interface ErddapRow { t: number; nominal: number; hs: number | null; tp: number | null; dir: number | null }

const MIN = 60_000;
export const iso = (ms: number) => new Date(ms).toISOString().replace(/\.000Z$/, "Z");
const num = (s: string | undefined): number | null => {
  if (s === undefined || s === "MM" || s === "") return null;
  const v = Number(s);
  return Number.isFinite(v) ? v : null;
};

// ------------------------------------------------------------------ NDBC realtime2 (.txt / .spec)

const COMPASS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
/** .spec SwD/WWD are 16-point compass words: the direction is only known to ±11.25°. */
export const compassDeg = (s: string | undefined) => { const i = COMPASS.indexOf(s ?? ""); return i < 0 ? null : i * 22.5; };

/** Header-driven table reader: column positions come from the "#YY MM DD hh mm ..." line, not from a hard-coded layout. A row
 *  whose token count differs from the header is dropped (a Range response cuts the last line mid-way). Oldest first. */
function ndbcTable(text: string): Array<{ t: number; get: (col: string) => string | undefined }> {
  const lines = text.split("\n");
  const header = lines.find((l) => /^#\s*YY\s/.test(l));
  if (!header) return [];
  const cols = header.replace(/^#\s*/, "").trim().split(/\s+/);
  const at = new Map(cols.map((c, i) => [c, i]));
  const out: Array<{ t: number; get: (col: string) => string | undefined }> = [];
  for (const line of lines) {
    if (!line.trim() || line.startsWith("#")) continue;
    const p = line.trim().split(/\s+/);
    if (p.length !== cols.length) continue;
    const [y, mo, d, h, mi] = ["YY", "MM", "DD", "hh", "mm"].map((c) => Number(p[at.get(c) ?? -1]));
    if (![y, mo, d, h, mi].every(Number.isInteger) || y < 2000 || mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) continue;
    out.push({ t: Date.UTC(y, mo - 1, d, h, mi), get: (col) => { const i = at.get(col); return i === undefined ? undefined : p[i]; } });
  }
  return out.sort((a, b) => a.t - b.t);
}

export function parseNdbcTxt(text: string): NdbcRow[] {
  return ndbcTable(text).map(({ t, get }) => ({
    t, wdir: num(get("WDIR")), wspd: num(get("WSPD")), gst: num(get("GST")), wvht: num(get("WVHT")), dpd: num(get("DPD")),
    apd: num(get("APD")), mwd: num(get("MWD")), wtmp: num(get("WTMP")),
  }));
}

/** .spec MWD is -99 (not MM) when the separation failed: 528 of 44020's 45-day records on 2026-09-29, always with SwH MM. */
export function parseNdbcSpec(text: string): SpecRow[] {
  return ndbcTable(text).map(({ t, get }) => {
    const steep = get("STEEPNESS"), mwd = num(get("MWD"));
    return {
      t, wvht: num(get("WVHT")), swh: num(get("SwH")), swp: num(get("SwP")), wwh: num(get("WWH")), wwp: num(get("WWP")),
      swd: compassDeg(get("SwD")), wwd: compassDeg(get("WWD")), steepness: steep && steep !== "N/A" && steep !== "MM" ? steep : null,
      apd: num(get("APD")), mwd: mwd !== null && mwd >= 0 && mwd <= 360 ? mwd : null,
    };
  });
}

/** One wave measurement reconstructed from the .txt rows that repeat it. */
interface Measurement { t: number; first: number; wvht: number; dpd: number | null; apd: number | null; mwd: number | null; row: NdbcRow; rows: NdbcRow[] }

const agree = (a: number | null, b: number | null) => a === null || b === null || a === b;

/**
 * NDBC-owned hulls log wind every 10 min but waves every 30 min, and repeat each wave measurement on two (sometimes three)
 * rows up to 20 min apart: one carries DPD, the others have DPD=MM (44007 on 2026-09-29: 13:10 DPD=MM, 13:20 DPD=8, same
 * WVHT 1.2 / APD 5.5 / MWD 117). The OOI moorings split one measurement across two rows (WVHT+DPD at :20, WVHT+MWD at :30).
 * Rows are one measurement when they sit within 20 min of the group's first row, carry the same WVHT, and never disagree on
 * APD/MWD; a group holds at most one DPD row (two DPD rows are two measurements). The OOI pair may also differ by 0.1 m in
 * WVHT (44079 2026-09-28 14:20 0.9 m DPD 10 / 14:30 0.8 m MWD 9; NDBC's own .spec files them as one 14:20 record), so a
 * WVHT+DPD-only row and a WVHT+MWD-only row 10 min apart, both without APD, are joined too; NDBC-owned rows always carry
 * APD, so this never merges their 30-min measurements. The group is stamped at its DPD row and takes that row's WVHT, else
 * its newest row; wind/temperature come from that same row only, so no value is relabelled with another row's time.
 * This is the .txt-only path (OOI, ECCC, FRF, CDIP-run fallbacks, and NDBC-owned hulls whose .spec is missing): on an
 * NDBC-owned hull the DPD row is 10 min after the sample end, and in calm DPD-less runs (44020: 33 of 2142 measurements in
 * 45 days) a record's repeat can join the previous group, so ndbcObs builds those hulls from the .spec instead.
 */
export function ndbcMeasurements(rows: NdbcRow[]): Measurement[] {
  const waves = rows.filter((r) => r.wvht !== null).sort((a, b) => a.t - b.t);
  const groups: NdbcRow[][] = [];
  const dpdOnly = (x: NdbcRow) => x.dpd !== null && x.mwd === null && x.apd === null;
  const mwdOnly = (x: NdbcRow) => x.mwd !== null && x.dpd === null && x.apd === null;
  for (const r of waves) {
    const g = groups.at(-1);
    const same = g && r.t - g[0].t <= 20 * MIN && g.every((x) => x.wvht === r.wvht && agree(x.apd, r.apd) && agree(x.mwd, r.mwd)) &&
      !(r.dpd !== null && g.some((x) => x.dpd !== null));
    const split = g?.length === 1 && r.t - g[0].t <= 10 * MIN && Math.abs(g[0].wvht! - r.wvht!) <= 0.1 + 1e-9 &&
      ((dpdOnly(g[0]) && mwdOnly(r)) || (mwdOnly(g[0]) && dpdOnly(r)));
    if (same || split) g!.push(r); else groups.push([r]);
  }
  return groups.map((g) => {
    const row = g.find((x) => x.dpd !== null) ?? g.at(-1)!;
    const pick = (k: "apd" | "mwd") => row[k] ?? g.find((x) => x[k] !== null)?.[k] ?? null;
    return { t: row.t, first: g[0].t, wvht: row.wvht!, dpd: row.dpd, apd: pick("apd"), mwd: pick("mwd"), row, rows: g };
  });
}

/**
 * .txt DPD is whole seconds. The dominant peak lies in one of the two .spec partitions, so its decimal period is SwP or WWP:
 * take the one that rounds to DPD (|p - DPD| <= 0.5), e.g. DPD 8 with SwP 8.3 / WWP 5.0 -> 8.3, DPD 6 with SwP 8.3 / WWP 5.9
 * -> 5.9. When BOTH round to DPD the .txt cannot say which partition holds the peak (44020 2026-08-18 20:50: DPD 4, SwP 4.3,
 * WWP 3.8, .data_spec peak 0.23 Hz = 4.35 s; 19:50: DPD 4, SwP 4.2, WWP 3.8, peak 3.85 s); "closest to DPD" picked the
 * wrong one in 66 of the 208 such records on 7 hulls' 45-day files, so DPD is kept and flagged whole. That check found no
 * other mismatch: every single-candidate pick was the .data_spec peak band. No match -> DPD, flagged whole. No DPD -> null.
 */
export function decimalPeriod(dpd: number | null, s: SpecRow | null): { tp_s: number | null; tp_whole?: boolean } {
  if (dpd === null) return { tp_s: null };
  const cands = new Set(s ? [s.swp, s.wwp].filter((p): p is number => p !== null && Math.abs(p - dpd) <= 0.5 + 1e-9) : []);
  if (cands.size === 1) return { tp_s: [...cands][0] };
  return Number.isInteger(dpd) ? { tp_s: dpd, tp_whole: true } : { tp_s: dpd };
}

/**
 * Which .txt rows reprint a .spec record, relative to its stamp. On NDBC-owned hulls the .spec stamp is the END of the 20-min
 * wave sample: NDBC's "Wave Acquisition Times" (faq/waves.shtml, run 2026-09-28) lists 44007/44008/44011/44013/44014/44020/
 * 44025/44027/44065/41025 as starting at minute 20 for 20 min (:20-:40, and :50-:10 on the half hour), and every .spec stamp
 * is :10 or :40. The .txt reprints the record on met rows from 10 min before to 10 min after that stamp (45 days x 7 hulls:
 * the DPD row is 10 min after it for 14563 records, on it for 413; 44014 also +1/+11); faq/acq.shtml: wave values shown on met
 * lines "will always appear to have the meteorological data time". 44025, which has no met rows, prints :10/:40 like its
 * .spec. Neighbouring records are 30 min away, so this window never reaches their rows.
 */
const CARRY_LO = -10 * MIN, CARRY_HI = 15 * MIN;

/** The .txt row nearest `t` within 5 min (met is logged every 10 min), or null. */
const rowNear = (rows: NdbcRow[], t: number): NdbcRow | null => {
  let best: NdbcRow | null = null;
  for (const r of rows) if (Math.abs(r.t - t) <= 5 * MIN && (!best || Math.abs(r.t - t) < Math.abs(best.t - t))) best = r;
  return best;
};

/**
 * NDBC .txt (+ .spec) -> one Obs per wave measurement, oldest first. With a .spec (NDBC-owned hulls only: a CDIP-run .spec
 * partition period is not the buoy's peak) each .spec record is one measurement, stamped at the .spec stamp: WVHT/APD/MWD
 * from the record, DPD from the .txt row reprinting it (decimal via decimalPeriod), wind/temperature from the .txt row at
 * the stamp. .txt measurements no record accounts for are kept with their .txt stamp: the newest one while the .spec lags
 * the .txt, or a record the .spec never got (44007 2026-09-21 23:20, WVHT+DPD only). Without a .spec: ndbcMeasurements.
 */
export function ndbcObs(rows: NdbcRow[], spec: SpecRow[] | null): Obs[] {
  const ms = ndbcMeasurements(rows);
  const fromTxt = (m: Measurement): Obs => ({
    t: iso(m.t), hs_m: m.wvht, ...decimalPeriod(m.dpd, null), apd_s: m.apd, dir_deg: m.mwd,
    wspd_ms: m.row.wspd, wdir_deg: m.row.wdir, gust_ms: m.row.gst, wtmp_c: m.row.wtmp, src: "ndbc",
  });
  const recs = (spec ?? []).filter((s): s is SpecRow & { wvht: number } => s.wvht !== null);
  if (!recs.length) return ms.map(fromTxt);
  const used = new Set<NdbcRow>();
  const out = recs.map((s): Obs => {
    const carry = rows.filter((r) => r.t >= s.t + CARRY_LO && r.t <= s.t + CARRY_HI && r.wvht === s.wvht && agree(r.apd, s.apd) && agree(r.mwd, s.mwd));
    carry.forEach((r) => used.add(r));
    const dpd = carry.filter((r) => r.dpd !== null).sort((a, b) => Math.abs(a.t - s.t - 10 * MIN) - Math.abs(b.t - s.t - 10 * MIN))[0]?.dpd ?? null;
    const met = rowNear(rows, s.t);
    return {
      t: iso(s.t), hs_m: s.wvht, ...decimalPeriod(dpd, s), apd_s: s.apd ?? carry.find((r) => r.apd !== null)?.apd ?? null,
      dir_deg: s.mwd ?? carry.find((r) => r.mwd !== null)?.mwd ?? null,
      wspd_ms: met?.wspd ?? null, wdir_deg: met?.wdir ?? null, gust_ms: met?.gst ?? null, wtmp_c: met?.wtmp ?? null, src: "ndbc",
    };
  });
  const extra = ms.filter((m) => !m.rows.some((r) => used.has(r))).map(fromTxt);
  return [...out, ...extra].sort((a, b) => Date.parse(a.t) - Date.parse(b.t));
}

/**
 * Swell / wind-sea split for the measurement stamped `t`: the .spec record with that stamp (ndbcObs stamps NDBC-owned
 * measurements at their record). Only for hasSplit stations (CDIP-run partners publish SwP pinned at >= 10 s, a
 * placeholder). A row with SwH 0.0 and SwP/SwD MM (44007 2026-09-28 15:40) is a failed separation, not "all wind sea": the
 * whole split is treated as missing.
 */
export function ndbcSplit(def: Pick<StationDef, "hasSplit">, spec: SpecRow[], t: string): Split | undefined {
  if (!def.hasSplit) return undefined;
  const s = spec.find((x) => iso(x.t) === t);
  if (!s || s.swh === null || !(s.swh > 0) || s.swp === null || s.swd === null) return undefined;
  return {
    t, spec_t: iso(s.t), steepness: s.steepness,
    swell: { hs_m: s.swh, tp_s: s.swp, dir_deg: s.swd },
    windsea: { hs_m: s.wwh, tp_s: s.wwp, dir_deg: s.wwd },
  };
}

// ------------------------------------------------------------------ CDIP THREDDS OPeNDAP (.dds / .ascii)

/** Length of the waveTime dimension from the .dds, used to request only the newest samples. */
export function parseCdipDdsLength(dds: string): number | null {
  const m = dds.match(/Int32 waveTime\[waveTime = (\d+)\]/);
  return m ? Number(m[1]) : null;
}

/**
 * OPeNDAP .ascii answer: after the dashed separator come blank-line separated blocks "name[n]" / values, in the file's
 * variable order (not the query order), 2-D arrays as "[i], a, b" lines. Fill is -999.99; only waveFlagPrimary == 1 (good)
 * samples are kept. The stamp is the sample END: waveTimeBounds[i][1]; only if the bounds are absent, waveTime + 1800 s
 * (160's .das: "Spectral processing performed on 1800-second samples").
 */
export function parseCdipAscii(text: string): CdipRow[] {
  const body = text.replace(/\r\n/g, "\n").split(/^-{10,}$/m)[1] ?? "";
  const arrays = new Map<string, string[][]>();
  for (const block of body.split(/\n\s*\n/)) {
    const lines = block.trim().split("\n");
    const head = lines[0]?.match(/^(\w+)\[\d+\](\[\d+\])?$/);
    if (!head) continue;
    const rows = head[2]
      ? lines.slice(1).map((l) => l.replace(/^\[\d+\],/, "").split(",").map((s) => s.trim()))
      : [lines.slice(1).join(",").split(",").map((s) => s.trim()).filter(Boolean)];
    arrays.set(head[1], rows);
  }
  const flat = (k: string) => arrays.get(k)?.[0] ?? [];
  const time = flat("waveTime"), bounds = arrays.get("waveTimeBounds"), flag = flat("waveFlagPrimary");
  const val = (k: string, i: number, max: number) => {
    const v = num(flat(k)[i]);
    return v === null || v <= -999 || v < 0 || v > max ? null : v;
  };
  const out: CdipRow[] = [];
  time.forEach((ts, i) => {
    const start = Number(ts), end = Number(bounds?.[i]?.[1]);
    if (!Number.isFinite(start) || Number(flag[i]) !== 1) return;
    const row = { t: (Number.isFinite(end) && end > start ? end : start + 1800) * 1000,
      hs: val("waveHs", i, 20), tp: val("waveTp", i, 40), dp: val("waveDp", i, 360), ta: val("waveTa", i, 40) };
    if (row.hs !== null) out.push(row);
  });
  return out.sort((a, b) => a.t - b.t);
}

export const cdipObs = (rows: CdipRow[]): Obs[] => rows.map((r) => ({
  t: iso(r.t), hs_m: r.hs, tp_s: r.tp, apd_s: r.ta, dir_deg: r.dp,
  wspd_ms: null, wdir_deg: null, gust_ms: null, wtmp_c: null, src: "cdip" as const,
}));

// ------------------------------------------------------------------ NERACOOS ERDDAP (.csv)

/**
 * tabledap CSV: a names row, a units row, then data. -999 (the _FillValue) / NaN -> null. A row is kept only when its
 * significant_wave_height_qc_agg is 1 (QARTOD PASS); period/direction are nulled unless their own *_qc_agg is 1 (when those
 * columns were requested). The stamp is actual_time when the query carried it and it is not after the nominal `time` nor
 * more than a day before it (else the nominal time). Rows are deduped by that stamp, keeping the first: on 2026-09-29 B01
 * filed its 10:40:00 observation under 11:00Z and 12:00Z, and its 12:40:00 one under 13:00Z and again under 14:00Z, ahead of
 * the real 14:00Z (13:40:00) row, so keying on the nominal hour would drop the newest observation. A row repeating the
 * previous row's Hs/Tp/direction exactly (4-5 significant digits in three fields) is treated as a re-sent record too, the
 * only guard when actual_time is missing.
 */
export function parseErddapCsv(text: string): ErddapRow[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) return [];
  const cols = lines[0].split(",").map((s) => s.trim());
  const at = (name: string) => cols.indexOf(name);
  const [iT, iA, iH, iP, iD] = ["time", "actual_time", "significant_wave_height", "dominant_wave_period", "mean_wave_direction"].map(at);
  const [qH, qP, qD] = ["significant_wave_height_qc_agg", "dominant_wave_period_qc_agg", "mean_wave_direction_qc_agg"].map(at);
  if (iT < 0 || iH < 0) return [];
  const byTime = new Map<number, ErddapRow>();
  for (const line of lines.slice(2)) {
    const p = line.split(",");
    const nominal = Date.parse(p[iT]), actual = iA >= 0 ? Date.parse(p[iA]) : NaN;
    const t = Number.isFinite(actual) && actual <= nominal && actual > nominal - 24 * 60 * MIN ? actual : nominal;
    const v = (i: number, q: number, max: number) => {
      if (i < 0 || (q >= 0 && num(p[q]) !== 1)) return null;
      const x = num(p[i]);
      return x === null || x <= -999 || x < 0 || x > max ? null : x;
    };
    if (!Number.isFinite(t) || byTime.has(t) || (qH >= 0 && num(p[qH]) !== 1)) continue;
    const row = { t, nominal, hs: v(iH, -1, 25), tp: v(iP, qP, 40), dir: v(iD, qD, 360) };
    if (row.hs !== null) byTime.set(t, row);
  }
  const rows = [...byTime.values()].sort((a, b) => a.t - b.t);
  return rows.filter((r, i) => i === 0 || !(r.hs === rows[i - 1].hs && r.tp === rows[i - 1].tp && r.dir === rows[i - 1].dir));
}

export const erddapObs = (rows: ErddapRow[]): Obs[] => rows.map((r) => ({
  t: iso(r.t), ...(r.nominal !== r.t ? { t_nominal: iso(r.nominal) } : {}), hs_m: r.hs, tp_s: r.tp, apd_s: null, dir_deg: r.dir,
  wspd_ms: null, wdir_deg: null, gust_ms: null, wtmp_c: null, src: "neracoos" as const,
}));

// ------------------------------------------------------------------ merge + summary

/**
 * A CDIP/NERACOOS wave series merged with the station's NDBC .txt. Wind/gust come from the NDBC row stamped within 5 min of
 * the wave point (CDIP ends at :56:40 where NDBC prints :56; NERACOOS actual 13:41:40 -> the 13:40 row). Water temperature
 * comes from the row NDBC files the same record under: the wave point itself for CDIP, the nominal hour for NERACOOS, whose
 * relay prints WTMP only on those :00 rows (44029 13:00Z: WVHT 1.3 / DPD 8 / WTMP 15.3 = A01 13:00Z). NDBC wave points newer
 * than the primary's newest (+5 min, compared on NDBC's stamp) are appended so a lagging primary never hides a fresher NDBC
 * measurement; for NERACOOS those keep NDBC's nominal-hour stamp. With no primary series the NDBC series is used as is.
 */
export function mergeWithNdbc(primary: Obs[] | null, ndbcRows: NdbcRow[], ndbcSeries: Obs[]): Obs[] {
  if (!primary?.length) return ndbcSeries;
  const relayT = (o: Obs) => Date.parse(o.t_nominal ?? o.t);
  const merged = primary.map((o) => {
    const w = rowNear(ndbcRows, Date.parse(o.t)), rel = o.t_nominal ? rowNear(ndbcRows, relayT(o)) : w;
    return w || rel ? { ...o, wspd_ms: w?.wspd ?? null, wdir_deg: w?.wdir ?? null, gust_ms: w?.gst ?? null, wtmp_c: rel?.wtmp ?? null } : o;
  });
  const newest = Math.max(...merged.map(relayT));
  return [...merged, ...ndbcSeries.filter((o) => Date.parse(o.t) > newest + 5 * MIN)];
}

export type Status = "ok" | "stale" | "offline";
export const FRESH_MIN = 180, HISTORY_H = 48;

/** history = the last 48 h of wave measurements (oldest first, one point each); latest = the newest one; ok <= 3 h old. A
 *  stamp more than 10 min in the future is a bad clock and is dropped. */
export function summarize(series: Obs[], now: number): { status: Status; age_min: number | null; latest: Obs | null; history: Obs[]; reason?: string } {
  const history = series.filter((o) => { const t = Date.parse(o.t); return o.hs_m !== null && t >= now - HISTORY_H * 60 * MIN && t <= now + 10 * MIN; })
    .sort((a, b) => Date.parse(a.t) - Date.parse(b.t));
  const latest = history.at(-1) ?? null;
  if (!latest) return { status: "offline", age_min: null, latest: null, history, reason: `no wave observation in the last ${HISTORY_H} h` };
  const age_min = Math.max(0, Math.round((now - Date.parse(latest.t)) / MIN));
  return age_min <= FRESH_MIN ? { status: "ok", age_min, latest, history }
    : { status: "stale", age_min, latest, history, reason: `newest wave observation is ${(age_min / 60).toFixed(1)} h old` };
}
