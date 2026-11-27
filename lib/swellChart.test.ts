import {describe,it,expect} from 'vitest';
import {matchingSwellStep,advance,traceDisplayCrest,sampleSwell,buildPackets,packetCrests,type SwellGrid} from './swellChart';
import {phaseSpeed} from './refraction';
const grid=(directions=[359,1,359,1]):SwellGrid=>({shape:[2,2],lon0:0,lat0:0,resolution:.25,cells:directions.map(d=>[2,10,d,1000])});
describe('NOAA swell rendering integrity',()=>{
 it('requires the same run and exact regional model hour',()=>{
  const index={cycle:'2026-09-25T18:00:00Z',steps:[{valid_time:'2026-09-26T03:00:00Z',file:'frame.json'}]};
  expect(matchingSwellStep(index,index.cycle,'2026-09-26T03:00:00.000Z').file).toBe('frame.json');
  expect(()=>matchingSwellStep(index,'2026-09-25T12:00:00Z',index.steps[0].valid_time)).toThrow(/matching model run/);
  expect(()=>matchingSwellStep(index,index.cycle,'2026-09-26T02:00:00Z')).toThrow(/selected regional forecast hour/);
  expect(()=>matchingSwellStep(index,index.cycle,'invalid')).toThrow(/Invalid/);
 });
 it('interpolates direction across north, not through south',()=>{
  const c=sampleSwell(grid(),.125,.125)!;expect(Math.min(c[2],360-c[2])).toBeLessThan(.01);expect(c[0]).toBe(2);
 });
 it('does not bridge land or unavailable forecast cells',()=>{
  const g=grid();g.cells[1]=null;expect(sampleSwell(g,.125,.125)).toBeNull();expect(sampleSwell(g,0,0)).not.toBeNull();
 });
 it('does not invent a direction between opposing trains',()=>{expect(sampleSwell(grid([90,270,90,270]),.125,.125)).toBeNull();});
 it('moves crests away from the NOAA FROM bearing with dispersion speed',()=>{
  const [lon,lat]=advance(-68,43,[2,10,90,1000],60);
  expect(lat).toBeCloseTo(43,10);expect(lon).toBeLessThan(-68);
  expect((-68-lon)*111320*Math.cos(43*Math.PI/180)).toBeCloseTo(phaseSpeed(1000,10)*60,6);
 });
 it('slows crest motion in shallow water',()=>{expect(phaseSpeed(3,14)).toBeLessThan(phaseSpeed(1000,14));});
 it('extends crests across the direction field and stops at unavailable coverage',()=>{
  const g:SwellGrid={shape:[12,12],lon0:-70,lat0:40,resolution:.25,cells:Array.from({length:144},()=>[2,10,90,1000])};
  const path=traceDisplayCrest(g,-69,41);
  expect(path.length).toBe(25);
  expect(Math.abs(path.at(-1)![1]-path[0][1])*110540).toBeCloseTo(96000,5);
  expect(path.every(([x,y])=>sampleSwell(g,x,y)!==null)).toBe(true);
  g.cells.fill(null,6*12,7*12);
  const clipped=traceDisplayCrest(g,-69,41.25);
  expect(clipped.length).toBeLessThan(path.length);
  expect(clipped.every(([x,y])=>sampleSwell(g,x,y)!==null)).toBe(true);
 });
 it('rejects unavailable coverage and produces finite deterministic animation',()=>{
  const g:SwellGrid={shape:[8,8],lon0:-70,lat0:40,resolution:.25,cells:Array.from({length:64},()=>[2,10,90,1000])};
  const p=buildPackets(g);expect(p.length).toBeGreaterThan(0);
  const a=packetCrests(p,3,0),b=packetCrests(p,3,0);expect(a).toEqual(b);
  expect(a.every(c=>c.path.flat().every(Number.isFinite)&&c.color[3]>=0&&c.color[3]<=255)).toBe(true);
 });
});
