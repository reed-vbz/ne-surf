/** Native NOAA global grid. No extrapolation across land, temporal morphing,
 * fabricated storm tracks, or assumption that swell partition IDs track a storm. */
export const OCEAN_FIELDS = ["hs", "wind_speed", "wind_dir", "wind_hs", ...[1, 2, 3].flatMap(p => [`swell${p}_hs`, `swell${p}_tp`, `swell${p}_dp`])];
export interface OceanStep { hour: number; valid_time: string; file: string; sha256: string; bytes: number }
export interface OceanIndex { version: number; model: string; grid: string; cycle: string; generated_at: string; shape: [number, number]; lat0: number; lon0: number; resolution: number; fields: string[]; scales: number[]; missing: number; steps: OceanStep[] }
export interface OceanFrame { index: OceanIndex; step: OceanStep; fields: Record<string, Uint16Array> }
export type OceanMode = "total" | "swell1" | "swell2" | "swell3" | "wind";
export const HEIGHT_STOPS: [number, [number, number, number]][] = [[0,[19,54,78]],[1,[33,109,139]],[2,[29,162,161]],[3,[114,199,169]],[4,[225,216,128]],[6,[236,149,86]],[8,[209,80,94]],[12,[145,75,164]],[16,[239,210,247]]];
export const WIND_STOPS: typeof HEIGHT_STOPS = [[0,[19,54,78]],[5,[33,109,139]],[10,[29,162,161]],[15,[114,199,169]],[20,[225,216,128]],[25,[236,149,86]],[30,[209,80,94]],[40,[145,75,164]],[50,[239,210,247]]];
export function oceanColor(value: number, wind = false): [number,number,number] {
  const stops = wind ? WIND_STOPS : HEIGHT_STOPS;
  for (let i=1; i<stops.length; i++) if (value <= stops[i][0]) {
    const t = Math.max(0,(value-stops[i-1][0])/(stops[i][0]-stops[i-1][0]));
    return stops[i][1].map((v,k)=>Math.round(stops[i-1][1][k]+(v-stops[i-1][1][k])*t)) as [number,number,number];
  }
  return stops.at(-1)![1];
}
export function validOceanIndex(i: OceanIndex): boolean {
  return !!i && i.version === 1 && i.grid === "global.0p25" && i.shape?.[0] === 721 && i.shape?.[1] === 1440 && i.resolution === .25 && i.lat0 === -90 && i.lon0 === -180 && i.missing === 65535
    && i.fields?.join() === OCEAN_FIELDS.join() && i.scales?.length === OCEAN_FIELDS.length && i.scales.every(s=>s===100)
    && Number.isFinite(Date.parse(i.cycle)) && Array.isArray(i.steps) && i.steps.length > 0 && i.steps.every((s,n)=>Number.isInteger(s.hour) && s.hour >= 0 && s.hour <= 384 && (!n || s.hour > i.steps[n-1].hour) && Date.parse(s.valid_time) === Date.parse(i.cycle)+s.hour*3600000 && /^\d{10}\/f\d{3}-[a-f0-9]{12}\.bin\.gz$/.test(s.file) && /^[a-f0-9]{64}$/.test(s.sha256) && s.bytes > 0);
}
export function decodeOceanFrame(buffer: ArrayBuffer, index: OceanIndex, step: OceanStep): OceanFrame {
  const count=index.shape[0]*index.shape[1];
  if(buffer.byteLength!==32+2*count*index.fields.length) throw Error("Ocean frame length mismatch");
  const h = new DataView(buffer);
  if(h.getUint32(0,true)!==0x314f534e || h.getUint32(4,true)!==1 || h.getUint32(8,true)!==index.shape[0] || h.getUint32(12,true)!==index.shape[1] || h.getUint32(16,true)*1000!==Date.parse(index.cycle) || h.getUint32(20,true)*1000!==Date.parse(step.valid_time) || h.getUint32(24,true)!==step.hour || h.getUint32(28,true)!==index.fields.length) throw Error("Ocean frame identity mismatch");
  // Typed arrays are little endian on supported browsers; detect instead of silently misreading.
  if(new Uint8Array(new Uint16Array([1]).buffer)[0]!==1) throw Error("Unsupported byte order");
  return {index,step,fields:Object.fromEntries(index.fields.map((name,n)=>[name,new Uint16Array(buffer,32+n*count*2,count)]))};
}
export async function fetchOceanFrame(base: string, index: OceanIndex, step: OceanStep, signal: AbortSignal): Promise<OceanFrame> {
  const response=await fetch(`${base}/ocean/${step.file}`,{signal:AbortSignal.any([signal,AbortSignal.timeout(60000)])});
  if(!response.ok) throw Error(`Ocean forecast unavailable (${response.status})`);
  const compressed=await response.arrayBuffer();
  if(compressed.byteLength!==step.bytes) throw Error("Incomplete ocean forecast download");
  const digest=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",compressed)),b=>b.toString(16).padStart(2,"0")).join("");
  if(digest!==step.sha256) throw Error("Ocean forecast checksum mismatch");
  const stream=new Blob([compressed]).stream().pipeThrough(new DecompressionStream("gzip"));
  return decodeOceanFrame(await new Response(stream).arrayBuffer(),index,step);
}
export function oceanValue(frame: OceanFrame, name: string, cell: number): number | null {
  const raw=frame.fields[name]?.[cell];
  return raw===undefined || raw===65535 ? null : raw/100;
}
export function oceanCell(index: OceanIndex, lon: number, lat: number): number | null {
  if(!Number.isFinite(lon)||!Number.isFinite(lat)||lat < -90||lat>90) return null;
  const x=((lon-index.lon0)%360+360)%360;
  return Math.round((lat-index.lat0)/index.resolution)*index.shape[1]+Math.round(x/index.resolution)%index.shape[1];
}
export function oceanSample(frame: OceanFrame, lon: number, lat: number): Record<string,number|null> | null {
  const cell=oceanCell(frame.index,lon,lat);
  if(cell===null||oceanValue(frame,"hs",cell)===null) return null;
  return Object.fromEntries(frame.index.fields.map(f=>[f,oceanValue(frame,f,cell)]));
}
export function heightField(mode: OceanMode) {return mode==="wind"?"wind_speed":mode==="total"?"hs":`${mode}_hs`;}
/** Screen-space directional glyphs deliberately have no travel-time/phase meaning. */
export function propagationVector(fromDeg: number): [number,number] {
  const a=fromDeg*Math.PI/180; return [-Math.sin(a), -Math.cos(a)]; // east, north
}
