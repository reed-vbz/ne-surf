import {describe,it,expect} from 'vitest';
import {continuousSwell} from './continuousSwell';
import {phaseSpeed} from './refraction';
import type {SwellGrid} from './swellChart';
const grid=(direction:number):SwellGrid=>({shape:[12,12],lon0:-70,lat0:40,resolution:.25,cells:Array.from({length:144},()=>[2,10,direction,1000])});
describe('continuous forecast contours',()=>{
 it('preserves northward uniform dispersion speed and connected phase',()=>{
  const f=continuousSwell(grid(180));
  const dt=110540*.25/phaseSpeed(1000,10);
  for(let j=1;j<12;j++)for(let i=0;i<12;i++)expect(f.travelTime[j*12+i]-f.travelTime[(j-1)*12+i]).toBeCloseTo(dt,5);
 });
 it('reverses NOAA FROM direction for east-origin swell',()=>{
  const f=continuousSwell(grid(90));
  for(let j=0;j<12;j++)for(let i=1;i<12;i++)expect(f.travelTime[j*12+i]).toBeLessThan(f.travelTime[j*12+i-1]);
 });
 it('retains missing cells, even between disconnected wet components',()=>{
  const g=grid(180);g.cells.fill(null,60,72);const f=continuousSwell(g);
  for(let i=0;i<12;i++)expect(f.rgba[((11-5)*12+i)*4+3]).toBe(0);
  expect([...f.travelTime].every(Number.isFinite)).toBe(true);
 });
 it('handles an unavailable frame without manufacturing water',()=>{
  const g=grid(0);g.cells.fill(null);const f=continuousSwell(g);
  expect([...f.rgba].every(v=>v===0)).toBe(true);expect(Number.isFinite(f.tScale)).toBe(true);
 });
});
