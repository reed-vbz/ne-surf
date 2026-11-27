import {describe,it,expect} from 'vitest';
import {phaseOriginOffset} from './coastalPhase';
describe('coastal phase coupling',()=>{
 it('aligns arbitrary origins without scaling travel-time gradients',()=>{
   const offset=phaseOriginOffset([[1200,200],[1400,400],[1800,800]])!;
   expect(offset).toBe(1000);
   expect((800+offset)-(400+offset)).toBe(400);
 });
 it('does not use land or unavailable samples as boundary observations',()=>{
   expect(phaseOriginOffset([[0,400],[1300,0],[NaN,200],[1200,200]])).toBe(1000);
   expect(phaseOriginOffset([[0,0],[NaN,100]])).toBeNull();
 });
 it('minimizes the mean overlap origin error',()=>{
   const pairs=[[1200,200],[1800,600],[1800,1000]] as const;
   const offset=phaseOriginOffset(pairs)!;
   expect(pairs.reduce((sum,[a,b])=>sum+a-b-offset,0)).toBeCloseTo(0);
 });
});
