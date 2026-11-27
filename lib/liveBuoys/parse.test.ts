import { describe, it, expect } from "vitest";
import {
  cdipObs, decimalPeriod, erddapObs, mergeWithNdbc, ndbcMeasurements, ndbcObs, ndbcSplit, parseCdipAscii, parseCdipDdsLength,
  parseErddapCsv, parseNdbcSpec, parseNdbcTxt, summarize,
} from "./parse";
import { STATIONS } from "./stations";

// Every fixture below is copied verbatim from the live files fetched 2026-09-29 ~14:11Z (NDBC realtime2, CDIP THREDDS,
// NERACOOS ERDDAP); the 44007/44020 August and 2026-09-21 rows are from the full 45-day files fetched 14:39Z, and the
// actual_time ERDDAP rows from 14:55Z. Only the -999 ERDDAP case and the untrusted-actual_time case are derived (ERDDAP
// prints its -999 _FillValue as NaN).
const TXT_HEAD = `#YY  MM DD hh mm WDIR WSPD GST  WVHT   DPD   APD MWD   PRES  ATMP  WTMP  DEWP  VIS PTDY  TIDE
#yr  mo dy hr mn degT m/s  m/s     m   sec   sec degT   hPa  degC  degC  degC  nmi  hPa    ft
`;
const SPEC_HEAD = `#YY  MM DD hh mm WVHT  SwH  SwP  WWH  WWP SwD WWD  STEEPNESS  APD MWD
#yr  mo dy hr mn    m    m  sec    m  sec  -  degT     -      sec degT
`;

// 44007 Portland (NDBC-owned): top of the file. Newest rows have WVHT=MM (wind every 10 min, waves every 30 min); each wave
// measurement appears twice, 13:10 with DPD=MM and 13:20 with DPD=8.
const T44007 = TXT_HEAD + `2026 09 29 13 40 350  7.0  9.0    MM    MM    MM  MM 1012.4  14.0  13.3  12.8   MM   MM    MM
2026 09 29 13 30 350  7.0  9.0    MM    MM    MM  MM 1012.3  14.0  13.3  12.7   MM   MM    MM
2026 09 29 13 20 340  7.0  9.0   1.2     8   5.5 117 1012.2  13.9  13.3  12.7   MM   MM    MM
2026 09 29 13 10 340  7.0  9.0   1.2    MM   5.5 117 1012.3  13.9  13.3  12.8   MM   MM    MM
2026 09 29 13 00 350  6.0  8.0    MM    MM    MM  MM 1012.2  13.9  13.3  12.8   MM +1.4    MM
2026 09 29 12 50 350  7.0  8.0   1.3     8   5.7 116 1012.2  13.9    MM  12.8   MM   MM    MM
2026 09 29 12 40 350  7.0  8.0   1.3    MM   5.7 116 1012.1  13.8  13.4  12.8   MM   MM    MM
`;
const S44007 = SPEC_HEAD + `2026 09 29 13 40  1.4  1.3  8.3  0.6  5.3  SE   E    AVERAGE  5.7 125
2026 09 29 13 10  1.2  1.0  8.3  0.6  5.0 ESE   E    AVERAGE  5.5 117
2026 09 29 12 40  1.3  1.2  8.3  0.6  5.0 ESE   E    AVERAGE  5.7 116
`;
// 44007 the day before: the .spec separation failed (SwH 0.0, SwP/SwD MM) on the 15:40 and 15:10 records.
const T44007_SEP = TXT_HEAD + `2026 09 28 15 50  40 10.0 12.0   2.5     8   5.8 103 1013.9  12.7  13.7  12.1   MM   MM    MM
2026 09 28 15 40  40 10.0 13.0    MM    MM    MM  MM 1013.9  12.7  13.7  12.1   MM   MM    MM
2026 09 28 15 30  40 11.0 14.0    MM    MM    MM  MM 1013.9  12.7  13.8  12.1   MM   MM    MM
2026 09 28 15 20  50 11.0 14.0   2.7     8   6.0  96 1014.0  12.7  13.8  12.1   MM   MM    MM
2026 09 28 15 10  50 11.0 14.0   2.7    MM   6.0  96 1014.0  12.7  13.8  12.1   MM   MM    MM
`;
const S44007_SEP = SPEC_HEAD + `2026 09 28 15 40  2.5  0.0   MM  2.5  8.3  MM ESE      STEEP  5.8 103
2026 09 28 15 10  2.7  0.0   MM  2.7  8.3  MM   E      STEEP  6.0  96
`;
// 44008 Nantucket SE: one record repeated on three DPD=MM rows (00:30/00:40/00:50), and a DPD=MM row 20 min before its
// DPD row (01:00 / 01:20).
const T44008 = TXT_HEAD + `2026 09 29 01 20 210  6.0  7.0   2.7     7   6.1 206 1010.3  19.2  17.3  18.0   MM   MM    MM
2026 09 29 01 10 220  6.0  7.0    MM    MM    MM  MM 1010.1  18.9  17.3  18.0   MM   MM    MM
2026 09 29 01 00 220  6.0  7.0   2.7    MM   6.1 206 1010.1  19.0  17.2  18.1   MM +0.3    MM
2026 09 29 00 50 220  6.0  9.0   2.5    MM   6.2 211 1010.2  19.1  17.1  18.1   MM   MM    MM
2026 09 29 00 40 210  4.0  5.0   2.5    MM   6.2 211 1010.3  18.9  16.7  18.0   MM   MM    MM
2026 09 29 00 30 210  4.0  6.0   2.5    MM   6.2 211 1010.1  19.0  16.8  18.0   MM   MM    MM
2026 09 29 00 20 210  5.0  6.0   2.4     8   6.2 218 1010.2  18.9  16.7  17.9   MM   MM    MM
`;
const S44008 = SPEC_HEAD + `2026 09 29 01 10  2.7  2.4  6.7  1.2  5.3 SSW SSW VERY_STEEP  6.1 206
2026 09 29 00 40  2.5  2.4  7.7  0.6  4.0 SSW SSW      STEEP  6.2 211
2026 09 29 00 10  2.4  2.4  7.7  0.5  3.6  SW SSW      STEEP  6.2 218
`;
// 44079 OOI Pioneer North: one hourly record split over two rows (WVHT+DPD at :20, WVHT+MWD at :30), no APD.
const T44079 = TXT_HEAD + `2026 09 29 11 30  80  5.0   MM   0.6    MM    MM 105 1016.8  20.8    MM    MM   MM   MM    MM
2026 09 29 11 20  80  4.0   MM   0.6    10    MM  MM 1016.8  20.9    MM    MM   MM   MM    MM
2026 09 29 11 10  70  4.0   MM    MM    MM    MM  MM 1016.8  20.9    MM    MM   MM   MM    MM
`;
// 44098 Jeffreys Ledge (UNH, run by CDIP 160).
const T44098 = TXT_HEAD + `2026 09 29 13 30  MM   MM   MM   1.6     8   5.2 109     MM  13.7  14.6    MM   MM   MM    MM
2026 09 29 13 00  MM   MM   MM   1.6     9   5.3 109     MM  13.6  14.7    MM   MM   MM    MM
2026 09 29 12 30  MM   MM   MM   1.7     8   5.4 120     MM  13.7  14.8    MM   MM   MM    MM
`;
const S44098 = SPEC_HEAD + `2026 09 29 13 30  1.6  0.4 10.0  1.6  8.3 ESE ESE    AVERAGE  5.2 109
2026 09 29 13 00  1.6  0.3 10.0  1.6  8.7 ESE ESE    AVERAGE  5.3 109
2026 09 29 12 30  1.7  0.3 10.0  1.7  7.7   E ESE    AVERAGE  5.4 120
`;
// CDIP 160 (= 44098), .ascii?waveTime[19423:1:19428],waveTimeBounds[19423:1:19428][0:1:1],waveHs,...,waveTz
const C160 = `Dataset {
    Int32 waveTime[waveTime = 6];
    Int32 waveTimeBounds[waveTime = 6][metaBoundsCount = 2];
    Byte waveFlagPrimary[waveTime = 6];
    Float32 waveHs[waveTime = 6];
    Float32 waveTp[waveTime = 6];
    Float32 waveTa[waveTime = 6];
    Float32 waveDp[waveTime = 6];
    Float32 waveTz[waveTime = 6];
} cdip/realtime/160p1_rt.nc;
---------------------------------------------
waveTime[6]
1790679600, 1790681400, 1790683200, 1790685000, 1790686800, 1790688600

waveTimeBounds[6][2]
[0], 1790679600, 1790681400
[1], 1790681400, 1790683200
[2], 1790683200, 1790685000
[3], 1790685000, 1790686800
[4], 1790686800, 1790688600
[5], 1790688600, 1790690400

waveFlagPrimary[6]
1, 1, 1, 1, 1, 1

waveHs[6]
1.63, 1.62, 1.68, 1.63, 1.61, 1.56

waveTp[6]
7.69, 8.7, 7.69, 8.7, 8.33, 8.7

waveTa[6]
5.26, 5.28, 5.36, 5.3, 5.24, 5.25

waveDp[6]
117.34065, 108.9011, 120.15384, 108.81319, 108.9011, 101.60439

waveTz[6]
4.67, 4.68, 4.79, 4.69, 4.66, 4.64
`;
// CDIP 171 (= 44088) samples 39969..39971: a flag-4 sample full of -999.99 fills, and a flag-4 sample with values.
// NDBC 44088 prints WVHT=MM for both (2026-09-25 00:30 and 01:00); the kept sample matches 2026-09-24 22:30 below.
const C171 = `Dataset {
    Int32 waveTime[waveTime = 3];
    Int32 waveTimeBounds[waveTime = 3][metaBoundsCount = 2];
    Byte waveFlagPrimary[waveTime = 3];
    Float32 waveHs[waveTime = 3];
    Float32 waveTp[waveTime = 3];
    Float32 waveTa[waveTime = 3];
    Float32 waveDp[waveTime = 3];
} cdip/realtime/171p1_rt.nc;
---------------------------------------------
waveTime[3]
1790287200, 1790294400, 1790296200

waveTimeBounds[3][2]
[0], 1790287200, 1790289000
[1], 1790294400, 1790296200
[2], 1790296200, 1790298000

waveFlagPrimary[3]
1, 4, 4

waveHs[3]
5.51, -999.99, 5.48

waveTp[3]
14.29, -999.99, 13.33

waveTa[3]
8.93, -999.99, 8.96

waveDp[3]
73.62637, -999.99, 72.92308
`;
const T44088 = TXT_HEAD + `2026 09 25 01 00  MM   MM   MM    MM    MM    MM  MM     MM  19.5  22.5    MM   MM   MM    MM
2026 09 25 00 30  MM   MM   MM    MM    MM    MM  MM     MM  19.5  22.5    MM   MM   MM    MM
2026 09 24 22 30  MM   MM   MM   5.5    14   8.9  74     MM  21.0  21.7    MM   MM   MM    MM
2026 09 24 22 00  MM   MM   MM   5.2    15   8.7  72     MM  20.7  21.7    MM   MM   MM    MM
`;
// NERACOOS B01 (= 44030): 13:00Z served twice, and 12:00Z repeating 11:00Z exactly.
const B01 = `time,significant_wave_height,dominant_wave_period,mean_wave_direction,significant_wave_height_qc_agg,dominant_wave_period_qc_agg,mean_wave_direction_qc_agg
UTC,m,s,degree,,,
2026-09-29T10:00:00Z,1.2291,8.333,100.74,1,1,1
2026-09-29T11:00:00Z,1.2388,9.091,105.73,1,1,1
2026-09-29T12:00:00Z,1.2388,9.091,105.73,1,1,1
2026-09-29T13:00:00Z,1.3774,7.692,128.28,1,1,1
2026-09-29T13:00:00Z,1.3774,7.692,128.28,1,1,1
`;
// NERACOOS A01 (= 44029): a missing hour (NaN, QARTOD 9 = MISSING).
const A01 = `time,significant_wave_height,dominant_wave_period,mean_wave_direction,significant_wave_height_qc_agg,dominant_wave_period_qc_agg,mean_wave_direction_qc_agg
UTC,m,s,degree,,,
2026-09-25T18:00:00Z,2.9552,9.091,121.6,1,1,1
2026-09-25T19:00:00Z,2.9188,10.0,119.86,1,1,1
2026-09-25T20:00:00Z,NaN,NaN,NaN,9,9,9
2026-09-25T21:00:00Z,2.8503,8.333,104.24,1,1,1
2026-09-25T22:00:00Z,2.7757,12.121,106.05,1,1,1
`;
const T44029 = TXT_HEAD + `2026 09 29 12 10 320  6.0  7.0    MM    MM    MM  MM     MM  13.9    MM    MM   MM   MM    MM
2026 09 29 12 00 320  6.0  7.0   1.4     8    MM  MM     MM  13.8  15.3    MM   MM   MM    MM
2026 09 29 11 50 320  6.0  7.0    MM    MM    MM  MM     MM  13.7    MM    MM   MM   MM    MM
`;
const A01_NOW = `time,significant_wave_height,dominant_wave_period,mean_wave_direction,significant_wave_height_qc_agg,dominant_wave_period_qc_agg,mean_wave_direction_qc_agg
UTC,m,s,degree,,,
2026-09-29T12:00:00Z,1.3681,8.333,101.5,1,1,1
2026-09-29T13:00:00Z,1.3366,8.333,102.96,1,1,1
`;
// 44489 West Chedabucto Bay (ECCC): hourly WVHT + whole-second DPD only.
const T44489 = TXT_HEAD + `2026 09 29 14 00  90  6.0  7.0   1.2     7    MM  MM 1016.1  14.1  14.4    MM   MM -0.7    MM
2026 09 29 13 00  90  6.0  8.0   1.3     7    MM  MM 1016.4  14.0  14.4    MM   MM -0.4    MM
`;

const at = (s: string) => Date.parse(s);
const def = (id: string) => STATIONS.find((s) => s.id === id)!;

describe("NDBC realtime2 .txt", () => {
  it("reads columns by header name, MM as null, oldest first", () => {
    const rows = parseNdbcTxt(T44007);
    expect(rows).toHaveLength(7);
    expect(rows[0].t).toBe(at("2026-09-29T12:40:00Z"));
    expect(rows.at(-1)).toEqual({ t: at("2026-09-29T13:40:00Z"), wdir: 350, wspd: 7, gst: 9, wvht: null, dpd: null, apd: null, mwd: null, wtmp: 13.3 });
  });
  it("drops a line cut short by a Range response", () => {
    expect(parseNdbcTxt(T44007 + "2026 09 29 12 30 350  7.0  8.0    MM    MM    MM  MM 1012.0  13").map((r) => r.t)).not.toContain(at("2026-09-29T12:30:00Z"));
  });
  it("latest is the newest row WITH a wave height, not the newest row (trap 1)", () => {
    const obs = ndbcObs(parseNdbcTxt(T44007), null);
    expect(obs.at(-1)!.t).toBe("2026-09-29T13:20:00Z");
    expect(summarize(obs, at("2026-09-29T14:11:00Z")).latest!.t).toBe("2026-09-29T13:20:00Z");
  });
  it("collapses the DPD=MM duplicate into the DPD row (trap 2) and keeps that row's own wind", () => {
    const obs = ndbcObs(parseNdbcTxt(T44007), null);
    expect(obs.map((o) => o.t)).toEqual(["2026-09-29T12:50:00Z", "2026-09-29T13:20:00Z"]);
    expect(obs[1]).toMatchObject({ hs_m: 1.2, tp_s: 8, tp_whole: true, apd_s: 5.5, dir_deg: 117, wdir_deg: 340, wspd_ms: 7, gust_ms: 9, wtmp_c: 13.3, src: "ndbc" });
    expect(obs[0].wtmp_c).toBeNull(); // 12:50 row has WTMP=MM; the 12:40 twin's 13.4 is not borrowed
  });
  it("collapses a three-row repeat and a DPD=MM row 20 min ahead of its DPD row", () => {
    const m = ndbcMeasurements(parseNdbcTxt(T44008));
    expect(m.map((x) => [new Date(x.t).toISOString(), x.wvht, x.dpd])).toEqual([
      ["2026-09-29T00:20:00.000Z", 2.4, 8], ["2026-09-29T00:50:00.000Z", 2.5, null], ["2026-09-29T01:20:00.000Z", 2.7, 7]]);
  });
  it("merges the OOI record split across a WVHT+DPD row and a WVHT+MWD row", () => {
    const obs = ndbcObs(parseNdbcTxt(T44079), null);
    expect(obs).toHaveLength(1);
    expect(obs[0]).toMatchObject({ t: "2026-09-29T11:20:00Z", hs_m: 0.6, tp_s: 10, tp_whole: true, dir_deg: 105, apd_s: null, wdir_deg: 80, wspd_ms: 4, gust_ms: null });
  });
  it("joins the OOI pair even when its two WVHT values differ by 0.1 m", () => {
    const rows = parseNdbcTxt(TXT_HEAD + `2026 09 28 15 30 290  5.0   MM   0.9    MM    MM  12 1013.5  19.6    MM    MM   MM   MM    MM
2026 09 28 15 20 300  5.0   MM   0.9    10    MM  MM 1013.5  19.6    MM    MM   MM   MM    MM
2026 09 28 15 10 300  5.0   MM    MM    MM    MM  MM 1013.5  19.6    MM    MM   MM   MM    MM
2026 09 28 14 30 300  4.0   MM   0.8    MM    MM   9 1013.5  19.5    MM    MM   MM   MM    MM
2026 09 28 14 20 290  5.0   MM   0.9    10    MM  MM 1013.3  19.4    MM    MM   MM   MM    MM
2026 09 28 14 10 300  5.0   MM    MM    MM    MM  MM 1013.1  19.4    MM    MM   MM   MM    MM
`);
    expect(ndbcObs(rows, null).map((o) => [o.t, o.hs_m, o.tp_s, o.dir_deg])).toEqual([
      ["2026-09-28T14:20:00Z", 0.9, 10, 9], ["2026-09-28T15:20:00Z", 0.9, 10, 12]]);
    // NDBC-owned rows carry APD, so two different 30-min measurements 0.1 m apart are never joined (44007 13:20 / 13:50)
    expect(ndbcObs(parseNdbcTxt(TXT_HEAD + `2026 09 29 13 50 340  7.0  9.0   1.4     8   5.7 125 1012.5  13.9  13.3  12.9   MM   MM    MM
2026 09 29 13 40 350  7.0  9.0   1.4    MM   5.7 125 1012.4  14.0  13.3  12.8   MM   MM    MM
2026 09 29 13 30 350  7.0  9.0    MM    MM    MM  MM 1012.3  14.0  13.3  12.7   MM   MM    MM
2026 09 29 13 20 340  7.0  9.0   1.2     8   5.5 117 1012.2  13.9  13.3  12.7   MM   MM    MM
`), null).map((o) => o.t)).toEqual(["2026-09-29T13:20:00Z", "2026-09-29T13:50:00Z"]);
  });
  it("ECCC rows: whole-second DPD, no APD/MWD", () => {
    expect(ndbcObs(parseNdbcTxt(T44489), null).at(-1)).toMatchObject({ t: "2026-09-29T14:00:00Z", hs_m: 1.2, tp_s: 7, tp_whole: true, apd_s: null, dir_deg: null, wtmp_c: 14.4 });
  });
});

describe("NDBC .spec", () => {
  it("parses compass words to degrees and N/A steepness to null", () => {
    const s = parseNdbcSpec(S44007).at(-1)!;
    expect(s).toEqual({ t: at("2026-09-29T13:40:00Z"), wvht: 1.4, swh: 1.3, swp: 8.3, wwh: 0.6, wwp: 5.3, swd: 135, wwd: 90, steepness: "AVERAGE", apd: 5.7, mwd: 125 });
  });
  it("stamps NDBC-owned measurements at the .spec record (the sample end), DPD from the row 10 min later (trap 3)", () => {
    const obs = ndbcObs(parseNdbcTxt(T44007), parseNdbcSpec(S44007));
    // 12:40 <- DPD row 12:50 (SwP 8.3 / WWP 5.0); 13:10 <- DPD row 13:20; 13:40 is in the .spec before any .txt row reprints
    // it (the 13:40 row still says WVHT=MM at 14:11Z), so it has no DPD yet and no period.
    expect(obs.map((o) => [o.t, o.hs_m, o.tp_s, o.apd_s, o.dir_deg])).toEqual([
      ["2026-09-29T12:40:00Z", 1.3, 8.3, 5.7, 116], ["2026-09-29T13:10:00Z", 1.2, 8.3, 5.5, 117], ["2026-09-29T13:40:00Z", 1.4, null, 5.7, 125]]);
    expect(obs.every((o) => o.tp_whole === undefined)).toBe(true);
    // wind/temperature are the .txt row AT the stamp: 12:40 has WTMP 13.4 (the 12:50 DPD row has MM)
    expect(obs[0]).toMatchObject({ wdir_deg: 350, wspd_ms: 7, gust_ms: 8, wtmp_c: 13.4, src: "ndbc" });
    expect(obs[1]).toMatchObject({ wdir_deg: 340, wspd_ms: 7, gust_ms: 9, wtmp_c: 13.3 });
    // 44008: 00:10 <- DPD row 00:20 (DPD 8 -> SwP 7.7); the triple repeat 00:30-00:50 is the 00:40 record (no DPD);
    // 01:10 is reprinted 10 min BEFORE (01:00) and after (01:20, DPD 7 -> SwP 6.7)
    expect(ndbcObs(parseNdbcTxt(T44008), parseNdbcSpec(S44008)).map((o) => [o.t, o.hs_m, o.tp_s])).toEqual([
      ["2026-09-29T00:10:00Z", 2.4, 7.7], ["2026-09-29T00:40:00Z", 2.5, null], ["2026-09-29T01:10:00Z", 2.7, 6.7]]);
  });
  it("keeps a .txt measurement the .spec lacks, at its .txt stamp", () => {
    // 44007 2026-09-21: no 23:10 record in .spec or .data_spec, but the .txt has a 23:20 WVHT+DPD row
    const rows = parseNdbcTxt(TXT_HEAD + `2026 09 21 23 50 290  2.0  3.0   0.4     7   5.3 129 1021.4  15.7  15.8  13.4   MM   MM    MM
2026 09 21 23 40 290  2.0  3.0    MM    MM    MM  MM 1021.3  15.7  15.8  13.2   MM   MM    MM
2026 09 21 23 30 300  2.0  3.0    MM    MM    MM  MM 1021.0  15.7  15.8  13.2   MM   MM    MM
2026 09 21 23 20 270  2.0  2.0   0.4     7    MM  MM 1020.8  15.7  15.7  13.3   MM   MM    MM
`);
    const spec = parseNdbcSpec(SPEC_HEAD + `2026 09 21 23 40  0.4  0.4  6.7  0.1  3.8  SE   E        N/A  5.3 129
2026 09 21 22 40  0.4  0.4  7.7  0.2  3.6  SE ESE        N/A  4.9 135
`);
    expect(ndbcObs(rows, spec).map((o) => [o.t, o.tp_s, o.tp_whole ?? false])).toEqual([
      ["2026-09-21T22:40:00Z", null, false], ["2026-09-21T23:20:00Z", 7, true], ["2026-09-21T23:40:00Z", 6.7, false]]);
  });
  it("does not file a calm DPD-less record under the next one (44020 2026-08-15)", () => {
    // Every row 0.2 m, no DPD, APD 2.4 on the 03:40 and 04:10 records: the .txt-only grouping joins 03:50+04:10 into one
    // measurement stamped 04:10 and leaves 04:20 as another, so two points sit 10 min apart and the 03:40 record vanishes.
    const rows = parseNdbcTxt(TXT_HEAD + `2026 08 15 04 50 300  6.0  7.0   0.2    MM   2.5  MM 1017.9  23.1  25.0    MM   MM   MM    MM
2026 08 15 04 40 310  6.0  7.0   0.2    MM   2.5  MM 1017.8  23.2  25.0    MM   MM   MM    MM
2026 08 15 04 30 300  6.0  7.0    MM    MM    MM  MM 1017.8  23.2  24.9    MM   MM   MM    MM
2026 08 15 04 20 300  6.0  7.0   0.2    MM   2.4  MM 1017.6  23.3  24.9    MM   MM   MM    MM
2026 08 15 04 10 300  6.0  7.0   0.2    MM   2.4  MM 1017.6  23.3  24.9    MM   MM   MM    MM
2026 08 15 04 00 290  6.0  7.0    MM    MM    MM  MM 1017.6  23.3  24.8    MM   MM +0.4    MM
2026 08 15 03 50 290  6.0  7.0   0.2    MM   2.4  MM 1017.5  23.3  24.8    MM   MM   MM    MM
`);
    const spec = parseNdbcSpec(SPEC_HEAD + `2026 08 15 04 40  0.2   MM   MM   MM   MM  MM  MM        N/A  2.5 -99
2026 08 15 04 10  0.2   MM   MM   MM   MM  MM  MM        N/A  2.4 -99
2026 08 15 03 40  0.2   MM   MM   MM   MM  MM  MM        N/A  2.4 -99
`);
    expect(ndbcObs(rows, null).map((o) => o.t)).toEqual(["2026-08-15T04:10:00Z", "2026-08-15T04:20:00Z", "2026-08-15T04:50:00Z"]);
    expect(spec.map((x) => x.mwd)).toEqual([null, null, null]); // -99 is NDBC's missing marker here, never a direction
    expect(ndbcObs(rows, spec).map((o) => [o.t, o.hs_m, o.apd_s, o.dir_deg])).toEqual([
      ["2026-08-15T03:40:00Z", 0.2, 2.4, null], ["2026-08-15T04:10:00Z", 0.2, 2.4, null], ["2026-08-15T04:40:00Z", 0.2, 2.5, null]]);
  });
  it("chooses the partition whose period rounds to DPD", () => {
    const s = parseNdbcSpec(SPEC_HEAD + "2026 09 29 08 10  1.2  0.7  8.3  1.0  5.9  SE ESE      STEEP  4.7 103\n")[0];
    expect(decimalPeriod(6, s)).toEqual({ tp_s: 5.9 }); // 44007 08:20 DPD 6: the wind-sea peak is dominant
    expect(decimalPeriod(8, s)).toEqual({ tp_s: 8.3 });
    expect(decimalPeriod(11, s)).toEqual({ tp_s: 11, tp_whole: true });
    expect(decimalPeriod(null, s)).toEqual({ tp_s: null });
  });
  it("keeps DPD whole when both partitions round to it (44020 2026-08-18, checked against .data_spec)", () => {
    const spec = parseNdbcSpec(SPEC_HEAD + `2026 08 18 20 40  0.3  0.2  4.3  0.2  3.8 ESE ESE        N/A  3.8 123
2026 08 18 19 40  0.3  0.2  4.2  0.2  3.8  SE  SE        N/A  3.6 128
`);
    // .data_spec peaks: 20:50 0.23 Hz (4.35 s, the SwP) and 19:50 0.26 Hz (3.85 s, the WWP); "closest to DPD" got both wrong
    expect(decimalPeriod(4, spec[1])).toEqual({ tp_s: 4, tp_whole: true });
    expect(decimalPeriod(4, spec[0])).toEqual({ tp_s: 4, tp_whole: true });
  });
  it("gives the split for the latest measurement of an NDBC-owned hull", () => {
    const spec = parseNdbcSpec(S44007);
    expect(ndbcSplit(def("44007"), spec, "2026-09-29T13:10:00Z")).toEqual({
      t: "2026-09-29T13:10:00Z", spec_t: "2026-09-29T13:10:00Z", steepness: "AVERAGE",
      swell: { hs_m: 1.0, tp_s: 8.3, dir_deg: 112.5 }, windsea: { hs_m: 0.6, tp_s: 5.0, dir_deg: 90 },
    });
    expect(ndbcSplit(def("44007"), spec, "2026-09-29T13:20:00Z")).toBeUndefined(); // a .txt stamp is not a record
  });
  it("treats SwH 0.0 with SwP/SwD MM as a missing split, but still takes the decimal period (trap 5)", () => {
    const rows = parseNdbcTxt(T44007_SEP), spec = parseNdbcSpec(S44007_SEP);
    expect(spec[1]).toMatchObject({ swh: 0, swp: null, swd: null, wwh: 2.5, wwp: 8.3 });
    expect(ndbcSplit(def("44007"), spec, "2026-09-28T15:40:00Z")).toBeUndefined();
    expect(ndbcObs(rows, spec).map((o) => [o.t, o.tp_s])).toEqual([["2026-09-28T15:10:00Z", 8.3], ["2026-09-28T15:40:00Z", 8.3]]);
  });
  it("never uses the CDIP-run .spec split: SwP is pinned at 10.0 s while the real peak is 8.33 s (trap 4)", () => {
    const spec = parseNdbcSpec(S44098);
    expect(spec.map((s) => s.swp)).toEqual([10, 10, 10]);
    expect(def("44098").hasSplit).toBe(false);
    expect(ndbcSplit(def("44098"), spec, "2026-09-29T13:30:00Z")).toBeUndefined();
    expect(STATIONS.filter((s) => s.hasSplit).every((s) => s.owner === "NDBC" && s.source === "ndbc")).toBe(true);
  });
});

describe("CDIP THREDDS", () => {
  it("reads the .dds array length", () => {
    expect(parseCdipDdsLength("Dataset {\n    Int32 waveTime[waveTime = 19429];\n    Int32 waveTimeBounds[waveTime = 19429][metaBoundsCount = 2];")).toBe(19429);
  });
  it("stamps samples at their END, which is the NDBC .txt stamp", () => {
    const cd = parseCdipAscii(C160);
    expect(cd).toHaveLength(6);
    // sample started 13:00Z (1790686800) -> ends 13:30Z == NDBC 44098 "2026 09 29 13 30 ... 1.6 8 5.2 109"
    const s = cd.find((r) => r.t === at("2026-09-29T13:30:00Z"))!;
    expect(s).toEqual({ t: at("2026-09-29T13:30:00Z"), hs: 1.61, tp: 8.33, dp: 108.9011, ta: 5.24 });
    const n = parseNdbcTxt(T44098).find((r) => r.t === s.t)!;
    expect([n.wvht, n.dpd, n.apd, n.mwd]).toEqual([1.6, 8, 5.2, 109]);
    expect(Math.round(s.hs! * 10) / 10).toBe(n.wvht);
    expect(Math.round(s.tp!)).toBe(n.dpd);
    expect(Math.round(s.dp!)).toBe(n.mwd);
    expect(Math.round(s.ta! * 10) / 10).toBe(n.apd); // NDBC's APD for these hulls is CDIP's Ta
    expect(cdipObs(cd).at(-1)).toMatchObject({ t: "2026-09-29T14:00:00Z", hs_m: 1.56, tp_s: 8.7, dir_deg: 101.60439, apd_s: 5.25, src: "cdip" });
  });
  it("uses the sample's own bound: CDIP 263 samples are 1600 s, and NDBC 44084 prints their end to the minute", () => {
    const c263 = `Dataset {
    Int32 waveTime[waveTime = 3];
    Int32 waveTimeBounds[waveTime = 3][metaBoundsCount = 2];
    Byte waveFlagPrimary[waveTime = 3];
    Float32 waveHs[waveTime = 3];
    Float32 waveTp[waveTime = 3];
    Float32 waveTa[waveTime = 3];
    Float32 waveDp[waveTime = 3];
} cdip/realtime/263p1_rt.nc;
---------------------------------------------
waveTime[3]
1790685000, 1790686800, 1790688600

waveTimeBounds[3][2]
[0], 1790685000, 1790686600
[1], 1790686800, 1790688400
[2], 1790688600, 1790690200

waveFlagPrimary[3]
1, 1, 1

waveHs[3]
0.53, 0.49, 0.51

waveTp[3]
9.090909, 8.333334, 9.090909

waveTa[3]
6.7313747, 6.5499315, 6.999783

waveDp[3]
75.1875, 75.1875, 83.625
`;
    const rows = parseNdbcTxt(TXT_HEAD + `2026 09 29 13 56  MM   MM   MM   0.5     9   7.0  84     MM    MM  18.9    MM   MM   MM    MM
2026 09 29 13 26  MM   MM   MM   0.5     8   6.5  75     MM    MM  18.7    MM   MM   MM    MM
`);
    const merged = mergeWithNdbc(cdipObs(parseCdipAscii(c263)), rows, ndbcObs(rows, null));
    expect(merged.map((o) => [o.t, o.hs_m, o.wtmp_c])).toEqual([
      ["2026-09-29T12:56:40Z", 0.53, null], ["2026-09-29T13:26:40Z", 0.49, 18.7], ["2026-09-29T13:56:40Z", 0.51, 18.9]]);
    expect(merged.every((o) => o.src === "cdip")).toBe(true); // NDBC 13:56 is the same sample, not a newer one
  });
  it("drops flag-4 samples and -999.99 fills", () => {
    const cd = parseCdipAscii(C171);
    expect(cd).toEqual([{ t: at("2026-09-24T22:30:00Z"), hs: 5.51, tp: 14.29, dp: 73.62637, ta: 8.93 }]);
    const n = parseNdbcTxt(T44088).find((r) => r.t === cd[0].t)!;
    expect([n.wvht, n.dpd, n.apd, n.mwd]).toEqual([5.5, 14, 8.9, 74]);
  });
  it("merges NDBC water temperature at the same stamp and does not append older NDBC points", () => {
    const rows = parseNdbcTxt(T44098);
    const merged = mergeWithNdbc(cdipObs(parseCdipAscii(C160)), rows, ndbcObs(rows, null));
    expect(merged.every((o) => o.src === "cdip")).toBe(true);
    expect(merged.find((o) => o.t === "2026-09-29T13:30:00Z")).toMatchObject({ wtmp_c: 14.6, wspd_ms: null });
    expect(merged.at(-1)!.wtmp_c).toBeNull(); // 14:00Z has no NDBC row yet
  });
});

describe("NERACOOS ERDDAP", () => {
  it("dedupes a repeated time row and a re-sent record", () => {
    expect(parseErddapCsv(B01).map((r) => new Date(r.t).toISOString())).toEqual(
      ["2026-09-29T10:00:00.000Z", "2026-09-29T11:00:00.000Z", "2026-09-29T13:00:00.000Z"]);
    expect(erddapObs(parseErddapCsv(B01)).at(-1)).toMatchObject({ t: "2026-09-29T13:00:00Z", hs_m: 1.3774, tp_s: 7.692, dir_deg: 128.28, apd_s: null, src: "neracoos" });
  });
  it("drops NaN / QARTOD-9 rows", () => {
    expect(parseErddapCsv(A01).map((r) => r.hs)).toEqual([2.9552, 2.9188, 2.8503, 2.7757]);
  });
  it("never turns the declared -999 _FillValue into a value (derived from the A01 21:00Z row)", () => {
    const r = parseErddapCsv(A01.replace("2026-09-25T21:00:00Z,2.8503,8.333,104.24,1,1,1", "2026-09-25T21:00:00Z,2.8503,-999.0,-999.0,1,1,1"));
    expect(r.find((x) => x.t === at("2026-09-25T21:00:00Z"))).toEqual({ t: at("2026-09-25T21:00:00Z"), nominal: at("2026-09-25T21:00:00Z"), hs: 2.8503, tp: null, dir: null });
    expect(parseErddapCsv(A01.replace("2026-09-25T21:00:00Z,2.8503", "2026-09-25T21:00:00Z,-999.0")).map((x) => x.hs)).not.toContain(-999);
  });
  it("stamps at actual_time, 18-20 min before the nominal hour, and drops records filed under two hours", () => {
    // B01 as served at 14:55Z with actual_time in the query: the 12:40 observation is now ALSO filed under 14:00Z, ahead of
    // the real 14:00Z (13:40) row. Keyed on the nominal time, the re-sent row would take the 14:00Z slot and the real one
    // would be dropped.
    const b01 = parseErddapCsv(`time,actual_time,significant_wave_height,dominant_wave_period,mean_wave_direction,significant_wave_height_qc_agg,dominant_wave_period_qc_agg,mean_wave_direction_qc_agg
UTC,UTC,m,s,degree,,,
2026-09-29T10:00:00Z,2026-09-29T09:40:00Z,1.2291,8.333,100.74,1,1,1
2026-09-29T11:00:00Z,2026-09-29T10:40:00Z,1.2388,9.091,105.73,1,1,1
2026-09-29T12:00:00Z,2026-09-29T10:40:00Z,1.2388,9.091,105.73,1,1,1
2026-09-29T13:00:00Z,2026-09-29T12:40:00Z,1.3774,7.692,128.28,1,1,1
2026-09-29T14:00:00Z,2026-09-29T12:40:00Z,1.3774,7.692,128.28,1,1,1
2026-09-29T14:00:00Z,2026-09-29T13:40:00Z,1.2445,8.333,120.44,1,1,1
`);
    expect(erddapObs(b01).map((o) => [o.t, o.t_nominal, o.hs_m])).toEqual([
      ["2026-09-29T09:40:00Z", "2026-09-29T10:00:00Z", 1.2291], ["2026-09-29T10:40:00Z", "2026-09-29T11:00:00Z", 1.2388],
      ["2026-09-29T12:40:00Z", "2026-09-29T13:00:00Z", 1.3774], ["2026-09-29T13:40:00Z", "2026-09-29T14:00:00Z", 1.2445]]);
    // derived: an actual_time after the nominal hour, more than a day before it, or NaN is not trusted
    const odd = parseErddapCsv(`time,actual_time,significant_wave_height
UTC,UTC,m
2026-09-29T12:00:00Z,2026-09-29T12:05:00Z,1.3
2026-09-29T13:00:00Z,2026-09-27T12:40:00Z,1.35
2026-09-29T14:00:00Z,NaN,1.4
`);
    expect(odd.map((r) => r.t === r.nominal)).toEqual([true, true, true]);
  });
  it("NERACOOS: wind at the actual time, WTMP from the relay's nominal-hour row, no duplicate from the relay", () => {
    const rows = parseNdbcTxt(TXT_HEAD + `2026 09 29 13 00 330  7.0  8.0   1.3     8    MM  MM     MM  14.3  15.3    MM   MM   MM    MM
2026 09 29 12 50 330  6.0  8.0    MM    MM    MM  MM     MM  14.3    MM    MM   MM   MM    MM
2026 09 29 12 40 330  6.0  8.0    MM    MM    MM  MM     MM  14.2    MM    MM   MM   MM    MM
`);
    const a01 = erddapObs(parseErddapCsv(`time,actual_time,significant_wave_height,dominant_wave_period,mean_wave_direction,significant_wave_height_qc_agg,dominant_wave_period_qc_agg,mean_wave_direction_qc_agg
UTC,UTC,m,s,degree,,,
2026-09-29T13:00:00Z,2026-09-29T12:41:40Z,1.3366,8.333,102.96,1,1,1
`));
    expect(mergeWithNdbc(a01, rows, ndbcObs(rows, null))).toEqual([{
      t: "2026-09-29T12:41:40Z", t_nominal: "2026-09-29T13:00:00Z", hs_m: 1.3366, tp_s: 8.333, apd_s: null, dir_deg: 102.96,
      wspd_ms: 6, wdir_deg: 330, gust_ms: 8, wtmp_c: 15.3, src: "neracoos" }]);
  });
  it("takes NDBC wind at the same stamp and appends only NDBC points newer than ERDDAP", () => {
    const rows = parseNdbcTxt(T44029);
    const merged = mergeWithNdbc(erddapObs(parseErddapCsv(A01_NOW)), rows, ndbcObs(rows, null));
    expect(merged.map((o) => [o.t, o.src])).toEqual([["2026-09-29T12:00:00Z", "neracoos"], ["2026-09-29T13:00:00Z", "neracoos"]]);
    expect(merged[0]).toMatchObject({ hs_m: 1.3681, tp_s: 8.333, wdir_deg: 320, wspd_ms: 6, gust_ms: 7, wtmp_c: 15.3 });
    // with ERDDAP down the NDBC series stands in (whole-second period, no direction)
    expect(mergeWithNdbc(null, rows, ndbcObs(rows, null))).toMatchObject([{ t: "2026-09-29T12:00:00Z", hs_m: 1.4, tp_s: 8, tp_whole: true, dir_deg: null, src: "ndbc" }]);
    // a lagging primary is extended by a newer NDBC measurement (A01 as first fetched at 14:14Z, 5-column query)
    const lagging = erddapObs(parseErddapCsv(`time,significant_wave_height,dominant_wave_period,mean_wave_direction,significant_wave_height_qc_agg
UTC,m,s,degree,
2026-09-29T11:00:00Z,1.2636,9.091,98.7,1
`));
    expect(mergeWithNdbc(lagging, rows, ndbcObs(rows, null)).map((o) => [o.t, o.src, o.hs_m])).toEqual(
      [["2026-09-29T11:00:00Z", "neracoos", 1.2636], ["2026-09-29T12:00:00Z", "ndbc", 1.4]]);
  });
});

describe("summary", () => {
  const obs = ndbcObs(parseNdbcTxt(T44007), null);
  it("ok within 3 h, oldest-first history", () => {
    const s = summarize(obs, at("2026-09-29T14:11:00Z"));
    expect(s).toMatchObject({ status: "ok", age_min: 51 });
    expect(s.history.map((o) => o.t)).toEqual(["2026-09-29T12:50:00Z", "2026-09-29T13:20:00Z"]);
    expect(s.reason).toBeUndefined();
  });
  it("stale after 3 h, offline after 48 h", () => {
    expect(summarize(obs, at("2026-09-29T16:21:00Z"))).toMatchObject({ status: "stale", age_min: 181 });
    const off = summarize(obs, at("2026-10-01T13:21:00Z"));
    expect(off).toMatchObject({ status: "offline", age_min: null, latest: null, history: [] });
    expect(off.reason).toMatch(/48 h/);
  });
});
