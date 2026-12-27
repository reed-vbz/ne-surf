/**
 * Offline forecast comparison, never part of ingestion. Input is one matched model
 * cycle and the operator's manual daily ranges for that cycle. Print the candidate
 * for review without writing to the app. No local beach measurements are implied.
 * npx tsx scripts/fit-breaks.ts workers/.verification/runs/2026101112 workers/.verification/faces/surfline.jsonl
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import bathy from "@/data/bathymetry.json";
import type { Bathymetry, EcmwfSpots, Ww3Index, Ww3Spots } from "@/lib/cache";
import { byDay, forecastFor, isDaylight } from "@/lib/forecast";
import { FACE_CALIBRATION, scoreSpot } from "@/lib/quality";
import { SPOTS } from "@/lib/spots";

const [dir, file] = process.argv.slice(2);
const read = (name: string) => JSON.parse(gunzipSync(readFileSync(join(dir, name + "-spots.json.gz"))).toString());
const ws: Ww3Spots = read("ww3"), es: EcmwfSpots = read("ecmwf");
if (ws.cycle !== es.cycle) throw new Error("Mismatched wave cycles");
const index = {cycle:ws.cycle, steps:ws.spots[0].series} as unknown as Ww3Index;
const data = {ww3:{index,spots:ws}, ecmwf:es, hrrr:null, tides:{}, cal:null, bathy:bathy as unknown as Bathymetry};
const notes = new Map<string,number>();
const cycle = ws.cycle.slice(0,10)+" "+ws.cycle.slice(11,13)+"Z";
for (const line of readFileSync(file,"utf8").trim().split(/\r?\n/)) {
  const {source,spot,day,lo,hi} = JSON.parse(line);
  if (!source?.endsWith(cycle)) continue;
  const key = spot+"|"+day;
  if (notes.has(key) || !Number.isFinite(lo+hi) || lo < 0 || hi < lo) throw new Error("Invalid reference "+key);
  notes.set(key,(lo+hi)/2);
}
// Match the historical daytime-max calibration target. Evaluate against
// best-window cards separately. Exclude incomplete days at the run edges.
const raw = { ...FACE_CALIBRATION, fitted:[], seed:{a:1,b:0,lo:1,hi:1} };
const seed = { ...FACE_CALIBRATION, fitted:[] };
type Row = {spot:string; day:string; peak:number; ratio:number; best:number; baseline:number; mid:number};
const rows: Row[] = [];
for(const s of SPOTS) {
  if (s.break_type !== "beach") continue;
  const points = forecastFor(s,data);
  // Rank without using the candidate's coefficients to break ties.
  const fixed = points.map(p => ({...p,result:scoreSpot(s,p.cond,seed)}));
  for(const {day,points:group,best} of byDay(fixed,s.location)) {
    const mid = notes.get(s.id+"|"+day);
    if(mid == null) continue;
    const lit = group.filter(p => isDaylight(Date.parse(p.valid_time),s.location));
    if(lit.length < 8 || isDaylight(Date.parse(lit[0].valid_time)-3600000,s.location)
      || isDaylight(Date.parse(lit.at(-1)!.valid_time)+3600000,s.location)) continue;
    const peak = Math.max(...lit.map(p => scoreSpot(s,p.cond,raw).face_ft));
    if(peak > 0) rows.push({spot:s.id,day,mid,peak,ratio:mid/peak,
      best:scoreSpot(s,best.cond,raw).face_ft,baseline:best.result.face_ft});
  }
}
const median = (xs:Row[]) => {
  const a=xs.map(x=>x.ratio).sort((a,b)=>a-b);
  return (a[Math.floor(a.length/2)]+a[Math.floor((a.length-1)/2)])/2;
};
// Shrink each local median toward the pooled median with a week of prior weight.
function fit(sample:Row[],spot:string) {
  const local=sample.filter(r=>r.spot===spot);
  return (local.length*median(local)+7*median(sample))/(local.length+7);
}
const factors: Record<string,number> = {};
for(const spot of new Set(rows.map(r=>r.spot))) {
  const local=rows.filter(r=>r.spot===spot);
  if(local.length<6) continue;
  const miss = (fn:(r:Row)=>number)=>local.reduce((sum,r)=>sum+Math.abs(r.mid-fn(r)),0)/local.length;
  const held=miss(r=>r.best*fit(rows.filter(q=>q.day!==r.day),spot)), regional=miss(r=>r.baseline);
  console.error(spot, "mean midpoint miss (ft)", {regional,held});
  if(held < regional) factors[spot]=+fit(rows,spot).toFixed(4);
}
// Test transfer to an unseen beach, keeping all of its dates out together.
const heldBeach = rows.map(r => {
  const other = rows.filter(q=>q.spot!==r.spot);
  return Math.abs(r.mid-r.best*median(other));
});
const mae = (values:number[]) => values.reduce((s,v)=>s+v,0)/values.length;
const regionalMAE = mae(rows.map(r=>Math.abs(r.mid-r.baseline)));
const beachMAE = mae(heldBeach);
console.error("Held-out beach MAE (ft)", {regionalMAE,beachMAE});
if(new Set(rows.map(r=>r.spot)).size < 3 || !(beachMAE < regionalMAE)) throw new Error("Beach transfer failed");
if(!Object.keys(factors).length) throw new Error("No supported adjustments");
console.log(JSON.stringify({cycle:ws.cycle,source:"Manual Surfline daily forecast comparisons, not observations",spotDays:rows.length,beach:+median(rows).toFixed(4),maxRawFt:+Math.max(...rows.map(r=>r.peak)).toFixed(4),factors},null,2));
