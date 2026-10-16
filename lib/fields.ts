/**
 * Bilinear samplers over the forecast grids (wind vectors, scalar fields), apart from overlays.ts so the page that needs only
 * these does not download that module's coast mask and bathymetry grid (414 KB of JSON) in its first load.
 */
import type { Flat, GridIndex, HrrrStep, Ww3Step } from "./cache";

export interface VectorField { at(lat: number, lon: number): { u: number; v: number; speed: number } | null; bounds: { lat0: number; lat1: number; lon0: number; lon1: number } }

/** Bilinear 10 m wind (m/s, toward) on HRRR or GFS, including shoreline and land samples. */
export function windVectorField(src: { index: GridIndex; step: HrrrStep } | { index: GridIndex; step: Ww3Step }): VectorField {
  const { index } = src; const [nlat, nlon] = index.shape;
  let u: Flat, v: Flat;
  if ("u10" in src.step.fields) { u = src.step.fields.u10; v = src.step.fields.v10; }
  else {
    const f = src.step.fields; u = new Array(nlat * nlon); v = new Array(nlat * nlon);
    for (let k = 0; k < nlat * nlon; k++) { const s = f.wind_speed?.[k], d = f.wind_dir?.[k];
      if (s == null || d == null) { u[k] = null; v[k] = null; continue; } const r = ((d + 180) * Math.PI) / 180; u[k] = s * Math.sin(r); v[k] = s * Math.cos(r); }
    // the wave grid is land-masked: borrow neighbours so lines reach the shore
    for (let pass = 0; pass < 2; pass++) { const nu = u.slice(), nv = v.slice();
      for (let i = 0; i < nlat; i++) for (let j = 0; j < nlon; j++) { const k = i * nlon + j; if (u[k] != null) continue; let au = 0, av = 0, n = 0;
        for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) { const ii = i + di, jj = j + dj; if (ii < 0 || jj < 0 || ii >= nlat || jj >= nlon) continue; const kk = ii * nlon + jj; if (u[kk] != null) { au += u[kk]!; av += v[kk]!; n++; } }
        if (n) { nu[k] = au / n; nv[k] = av / n; } }
      u = nu; v = nv; }
  }
  const lat0 = index.lat[0], lat1 = index.lat[nlat - 1], lon0 = index.lon[0], lon1 = index.lon[nlon - 1];
  const bil = (f: Flat, fi: number, fj: number): number | null => {
    const i0 = Math.floor(fi), j0 = Math.floor(fj), ti = fi - i0, tj = fj - j0; let acc = 0, ws = 0;
    for (const [di, dj, w] of [[0, 0, (1 - ti) * (1 - tj)], [1, 0, ti * (1 - tj)], [0, 1, (1 - ti) * tj], [1, 1, ti * tj]] as const) {
      const i = i0 + di, j = j0 + dj; if (i < 0 || j < 0 || i >= nlat || j >= nlon) continue; const x = f[i * nlon + j]; if (x == null) continue; acc += x * w; ws += w; }
    return ws < 0.3 ? null : acc / ws;
  };
  return {
    at(lat, lon) {
      if (lat < lat0 || lat > lat1 || lon < lon0 || lon > lon1) return null;
      const fi = ((lat - lat0) / (lat1 - lat0)) * (nlat - 1), fj = ((lon - lon0) / (lon1 - lon0)) * (nlon - 1);
      const uu = bil(u, fi, fj), vv = bil(v, fi, fj); if (uu === null || vv === null) return null;
      const s = Math.hypot(uu, vv) || 1e-6; return { u: uu / s, v: vv / s, speed: s };
    },
    bounds: { lat0, lat1, lon0, lon1 },
  };
}

/** Bilinear scalar sampler over a flat WW3/HRRR grid, extended 3 cells past the land mask so fields reach the shore. */
export function bilinearField(index: GridIndex, f: Flat): (lat: number, lon: number) => number | null {
  const [nlat, nlon] = index.shape;
  let cur = f.slice();
  for (let p = 0; p < 3; p++) { const next = cur.slice();
    for (let i = 0; i < nlat; i++) for (let j = 0; j < nlon; j++) { const k = i * nlon + j; if (cur[k] != null) continue; let acc = 0, n = 0;
      for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) { const ii = i + di, jj = j + dj; if (ii < 0 || jj < 0 || ii >= nlat || jj >= nlon) continue; const v = cur[ii * nlon + jj]; if (v != null) { acc += v; n++; } }
      if (n) next[k] = acc / n; } cur = next; }
  const lat0 = index.lat[0], lat1 = index.lat[nlat - 1], lon0 = index.lon[0], lon1 = index.lon[nlon - 1];
  return (lat, lon) => {
    if (lat < lat0 || lat > lat1 || lon < lon0 || lon > lon1) return null;
    const fi = ((lat - lat0) / (lat1 - lat0)) * (nlat - 1), fj = ((lon - lon0) / (lon1 - lon0)) * (nlon - 1);
    const i0 = Math.floor(fi), j0 = Math.floor(fj), ti = fi - i0, tj = fj - j0; let acc = 0, ws = 0;
    for (const [di, dj, w] of [[0, 0, (1 - ti) * (1 - tj)], [1, 0, ti * (1 - tj)], [0, 1, (1 - ti) * tj], [1, 1, ti * tj]] as const) {
      const i = i0 + di, j = j0 + dj; if (i < 0 || j < 0 || i >= nlat || j >= nlon) continue; const v = cur[i * nlon + j]; if (v == null) continue; acc += v * w; ws += w; }
    return ws < 0.2 ? null : acc / ws;
  };
}
