/**
 * Wave-field textures for the Rolling Wavefronts shader: index + one RGBA PNG per WW3 step, published by
 * workers/nesurf/wavefield.py (or served live by workers/pinn/api.py). The PNG is decoded with premultiplication and
 * colour conversion OFF so the data channels reach the GPU byte-exact.
 */
import { CACHE_BASE, loadJson } from "./cache";
import { timeoutSignal } from "./abort";

/** t_scale_s: this step's seconds per 16-bit unit when its travel outgrows the index-wide scale (short-period wind sea) */
export interface WavefieldStep { hour: number; valid_time: string; file: string; hs0_m: number; tp_s: number; dir_from_deg: number; omega: number; t_max_s: number; t_scale_s?: number }
export const stepTimeScale = (index: WavefieldIndex, step: WavefieldStep) => step.t_scale_s ?? index.encoding.t_scale_s;
export interface WavefieldIndex { cycle: string; solver_version?: number; domain_version?: number; source_hash?: string; bounds: [number, number, number, number]; shape: [number, number]; res_deg: number; encoding: { t_scale_s: number; h_max_m: number; geometry?: { file: string; sdf_offset_m: number; depth_scale_m: number } }; steps: WavefieldStep[] }
export interface Wavefield { image: ImageBitmap; geometry: ImageBitmap | null; bounds: [number, number, number, number]; omega: number; tScale: number; hMax: number; step: WavefieldStep }

/** Live PINN API when configured (NEXT_PUBLIC_PINN_API), else the published cache. */
const liveBase = process.env.NEXT_PUBLIC_PINN_API?.replace(/\/$/, "");
const fieldBase = (base: string) => liveBase ?? `${base}/wavefield`;
export function validWavefieldIndex(value: unknown): value is WavefieldIndex {
  if (!value || typeof value !== "object") return false;
  const v = value as WavefieldIndex;
  return Number.isFinite(Date.parse(v.cycle)) && Array.isArray(v.bounds) && v.bounds.length === 4 && v.bounds.every(Number.isFinite)
    && v.bounds[0] < v.bounds[2] && v.bounds[1] < v.bounds[3]
    && Array.isArray(v.shape) && v.shape.length === 2 && v.shape.every((n) => Number.isInteger(n) && n > 0)
    && !!v.encoding && Number.isFinite(v.encoding.t_scale_s) && v.encoding.t_scale_s > 0 && Number.isFinite(v.encoding.h_max_m) && v.encoding.h_max_m > 0
    && Array.isArray(v.steps) && v.steps.length > 0 && v.steps.every((s) => /^f\d+\.png$/.test(s.file)
      && Number.isFinite(Date.parse(s.valid_time)) && Number.isFinite(s.hs0_m) && s.hs0_m >= 0
      && Number.isFinite(s.tp_s) && s.tp_s > 0 && Number.isFinite(s.omega) && s.omega > 0
      && (s.t_scale_s === undefined || (Number.isFinite(s.t_scale_s) && s.t_scale_s > 0))
      && Number.isFinite(s.dir_from_deg) && Number.isFinite(s.t_max_s) && s.t_max_s <= 65535*stepTimeScale(v, s));
}
export const loadWavefieldIndex = async (base = CACHE_BASE) => {
  const index = await loadJson<unknown>(`${fieldBase(base)}/index.json`);
  return validWavefieldIndex(index) ? index : null;
};
// Cache compressed blobs only. Each caller owns its decoded bitmap and closes
// it on replacement; evicting a shared ImageBitmap could invalidate a live layer.
const images = new Map<string, Promise<Blob | null>>();
export async function loadWavefieldImage(file: string, base = CACHE_BASE, cycle?: string, revision?: string): Promise<ImageBitmap | null> {
  if (!/^(?:f\d+|geometry)\.png$/.test(file)) return null;
  const query=new URLSearchParams();
  if (cycle) query.set("cycle",cycle);
  if (revision) query.set("revision",revision);
  const url = `${fieldBase(base)}/${file}${query.size ? `?${query}` : ""}`;
  let request = images.get(url);
  if (!request) {
    request = fetch(url, { cache: "no-cache", signal: timeoutSignal(20000) })
      .then((r) => r.ok ? r.blob() : null).catch(() => null)
      .then((blob) => { if (!blob) images.delete(url); return blob; });
    images.set(url, request);
    if (images.size > 16) images.delete(images.keys().next().value!);
  }
  const blob = await request;
  if (!blob) return null;
  try { return await createImageBitmap(blob, { premultiplyAlpha: "none", colorSpaceConversion: "none", imageOrientation: "none" }); }
  catch { images.delete(url); return null; }
}
