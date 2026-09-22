import {describe,it,expect} from 'vitest';
import {OCEAN_FIELDS,decodeOceanFrame,oceanCell,oceanSample,oceanColor,propagationVector,validOceanIndex,type OceanIndex} from '../ocean';
const cycle='2026-09-22T12:00:00Z';
const index:OceanIndex={version:1,model:'NOAA',grid:'global.0p25',cycle,generated_at:cycle,shape:[721,1440],lat0:-90,lon0:-180,resolution:.25,fields:OCEAN_FIELDS,scales:OCEAN_FIELDS.map(()=>100),missing:65535,steps:[{hour:6,valid_time:'2026-09-22T18:00:00Z',file:'2026092212/f006-123456abcdef.bin.gz',sha256:'a'.repeat(64),bytes:42}]};
describe('global ocean forecast integrity',()=>{
  it('accepts the global grid and rejects time/grid/field mismatches',()=>{
    expect(validOceanIndex(index)).toBe(true);
    expect(validOceanIndex({...index,resolution:1})).toBe(false);
    expect(validOceanIndex({...index,fields:['hs']})).toBe(false);
    expect(validOceanIndex({...index,steps:[{...index.steps[0],hour:12}]})).toBe(false);
    expect(validOceanIndex({...index,steps:[{...index.steps[0],file:'../f006.bin.gz'}]})).toBe(false);
  });
  it('wraps longitude across the dateline without north/south inversion',()=>{
    expect(oceanCell(index,-180,0)).toBe(360*1440);
    expect(oceanCell(index,180,0)).toBe(oceanCell(index,-180,0));
    expect(oceanCell(index,540,45)).toBe(oceanCell(index,-180,45));
    expect(oceanCell(index,-70,43)).toBe(532*1440+440);
    expect(oceanCell(index,0,91)).toBeNull();
  });
  it('reads little endian samples, keeps missing dry and fails mismatched cycles',()=>{
    const small={...index,shape:[2,2] as [number,number],lat0:0,lon0:0};
    const b=new ArrayBuffer(32+4*OCEAN_FIELDS.length*2),v=new DataView(b);
    [0x314f534e,1,2,2,Date.parse(cycle)/1000,Date.parse(index.steps[0].valid_time)/1000,6,OCEAN_FIELDS.length].forEach((n,i)=>v.setUint32(i*4,n,true));
    new Uint16Array(b,32).fill(65535);v.setUint16(32,321,true);
    const f=decodeOceanFrame(b,small,index.steps[0]);
    expect(oceanSample(f,0,0)?.hs).toBe(3.21);
    expect(oceanSample(f,.25,0)).toBeNull();
    v.setUint32(16,0,true);expect(()=>decodeOceanFrame(b,small,index.steps[0])).toThrow(/identity/);
    expect(()=>decodeOceanFrame(new ArrayBuffer(10),small,index.steps[0])).toThrow(/length/);
  });
  it('converts FROM directions to propagation, including 0/360',()=>{
    expect(propagationVector(90)[0]).toBeCloseTo(-1);
    expect(propagationVector(0)[1]).toBeCloseTo(-1);
    expect(propagationVector(270)[0]).toBeCloseTo(1);
    expect(propagationVector(360)[1]).toBeCloseTo(-1);
  });
  it('uses the same quantitative stops as the legend',()=>{
    expect(oceanColor(4)).toEqual([225,216,128]);
    expect(oceanColor(20,true)).toEqual([225,216,128]);
    expect(oceanColor(8)).toEqual([209,80,94]);
  });
});
