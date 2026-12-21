import { describe, expect, it } from "vitest";
import { declutter } from "@/components/map/labelDeclutter";
import { WebMercatorViewport } from "@deck.gl/core";
import type { Device } from "@luma.gl/core";
import { SnowGpu } from "@/components/map/snowGpu";
import { SNOW_GRID_N } from "@/components/map/snowShader";
import mountains from "@/public/data/mountains.json";
import bathymetry from "@/data/bathymetry.json";
import { coast, mountainPlaces } from "@/components/feed/model";
import { parseMountains } from "@/lib/mountains";
import { groupCams, type Webcam } from "@/lib/webcams";
import type { SnowFrame, SnowPoints } from "@/lib/snow";
import type { Bathymetry } from "@/lib/forecastInputs";
import { dragLayout, initialViews, readViews, rememberView, setStartingView, startingView } from "@/lib/mapViews";
import { byValue, cameraFor, guides, inCategory, indexCameras, matchesQuery, nearbyPlaces, regionalPlace } from "@/lib/mapDiscovery";
import { fitsRegion, BOUNDS, REGION, PITCH_REGION, zoomFloor } from "@/components/map/regionalCamera";
import { buildSnowChips, placeSummitLabels, regionalSummits, snowLabelSize, snowChipTooltip } from "@/components/map/snowChips";
import { echoTop, offset, seafloor, sectionSegments, trailChoices, trailSection, type Pixels, type RunPath } from "@/components/map/sections";
import { depthLift, seafloorMesh } from "@/components/map/seafloorMesh";
import { FLOOR_TILE_ZOOM, readTerrain, sampleTerrain } from "@/components/map/terrainSample";
import { coverage, matchingScan, mountainAmounts } from "@/components/map/explorerReadings";

const hills = mountainPlaces(parseMountains(mountains));
const rye = coast.find(p=>p.id==="rye-rocks-nh")!;
const raw = bathymetry as unknown as Bathymetry;
const hill = (id:string) => hills.find(p=>p.id===id)!;

describe("map defaults and scope",()=>{
  it("keeps starting views and last views separate by forecast",()=>{
    const setup = setStartingView(initialViews(),"snow",{layout:"profile",tilted:true});
    expect(rememberView(setup,"snow",{layout:"focus",tilted:false})).toBe(setup);
    const saved = rememberView({...setup,remember:true},"snow",{layout:"focus",tilted:false});
    const restored = readViews(JSON.stringify(saved));
    expect(startingView(restored,"snow")).toEqual({layout:"focus",tilted:false});
    expect(startingView(restored,"weather")).toEqual({layout:"expand",tilted:false});
    expect(startingView(setStartingView(restored,"snow",{layout:"expand"}),"snow")).toEqual({layout:"expand",tilted:true});
    expect(setup.defaults.snow.layout).toBe("profile");
  });
  it("discards broken preferences and unknown modes",()=>{
    expect(readViews("{")).toEqual(initialViews());
    expect(readViews(JSON.stringify({defaults:{weather:{layout:"global",tilted:true}},remember:1}))).toEqual(initialViews());
  });
  it("distinguishes short taps, deliberate flicks and pulls",()=>{
    expect(dragLayout("expand",5,1)).toBe("expand");
    expect(dragLayout("expand",25,.7)).toBe("focus");
    expect(dragLayout("focus",-48,-.2)).toBe("expand");
    expect(dragLayout("expand",-55,0)).toBe("profile");
    expect(dragLayout("profile",65,.5)).toBe("focus");
  });
  it("preserves the Northeast viewport and original pitched limits",()=>{
    expect(BOUNDS).toEqual([[-74.5,40],[-63.5,45.5]]);
    expect(REGION).toEqual([[-77.9,35.1],[-55.1,49.85]]);
    expect(PITCH_REGION).toEqual([[-76.7,36],[-56.3,48.55]]);
    expect(zoomFloor("snow",false,5,375,455)).toBe(0);
    expect(zoomFloor("surf",false,5,375,455)).toBe(5);
    expect(zoomFloor("weather",true,5,375,455)).toBeGreaterThan(5);
    expect(zoomFloor("snow",true,5,1540,845)).toBeGreaterThan(zoomFloor("snow",true,5,375,455));
    expect(regionalPlace({...rye,lon:-113})).toBe(false);
  });
  it("keeps outlying reports honest without losing the flat map or widening 3D",()=>{
    expect(coast.every(p=>fitsRegion(p,true))).toBe(true);
    expect(fitsRegion(hill("cannon-mountain-nh"),true)).toBe(true);
    expect(fitsRegion(hill("tussey-mountain-pa"),true)).toBe(false);
    expect(regionalPlace(hill("tussey-mountain-pa"))).toBe(true);
    expect(regionalPlace(hill("mont-chalco-qc"))).toBe(false);
  });
  it("checks elevated lake and town labels against summit text, screen edges and controls",()=>{
    const camera = {width:375,height:410,project:(lon:number,lat:number,z=0): [number,number]=>[lon,lat-z*.05]};
    const candidate = {key:"town",lon:140,lat:175,w:82,h:16,priority:9,minZoom:7};
    const labels = [
      candidate,
      {...candidate,key:"lake",lat:168,elevation:1000},
      {...candidate,key:"zoom controls",lon:295,lat:210},
      {...candidate,key:"clipped",lon:356},
      {...candidate,key:"attribution",lat:391},
    ];
    const names=declutter(labels,12,4,[[103,104,225,130],[321,66,375,266]],camera);
    expect([...names]).toEqual(["town"]);
  });
  it("keeps regional targets at real summits, including an uncurated selection",()=>{
    const catalog = parseMountains(mountains);
    const selected = hill("mcintyre-ski-area-nh").mountain!;
    const summary = regionalSummits(catalog,selected.id,4.52);
    expect(summary[0].id).toBe(selected.id);
    expect(summary.length).toBeGreaterThan(4);
    expect(summary.length).toBeLessThan(catalog.filter(m=>m.curated).length);
    for (const m of summary) expect(catalog.find(x=>x.id===m.id)).toBe(m);
    expect(regionalSummits(catalog,selected.id,6).length).toBeGreaterThan(summary.length);
  });
  it("places summit labels on the projected mountain at any heading without covering controls",()=>{
    const mt = hill("cannon-mountain-nh").mountain!;
    const other = {...mt, name:"Nearby mountain", id:"nearby"};
    const t = Date.UTC(2026,11,21,3);
    const totals = {cum:[[0,45],[0,31],[0,29]]};
    const points = {origin:new Date(t).toISOString(),hours:[0,1],scale:.1,points:{[mt.id]:totals, nearby:totals}} as unknown as SnowPoints;
    const input = { mountains:[other,mt], points, t:t+3600000, zoom:12, dark:true, style:"poi" as const, selected:mt.id };
    const chips = buildSnowChips({...input,unit:"ft"});
    expect(chips[1].text).toMatch(/4\.5 in$/);
    expect(buildSnowChips({...input,unit:"m"})[1].text).toMatch(/11\.4 cm$/);
    const [longitude,latitude] = mt.summit;
    for (const bearing of [0,39,90,145,210,270]) {
      const lift=1.52, elevation=mt.summit_m+30;
      const vp=new WebMercatorViewport({width:300,height:390,longitude,latitude,zoom:12,
        pitch:52,bearing,position:[0,0,mt.summit_m*lift]});
      const [x,y]=vp.project([longitude,latitude,elevation*lift]);
      const placed = placeSummitLabels(chips,[{lon:longitude,lat:latitude,elevation,r:8}],vp,lift,[[0,0,300,y-14]]);
      expect(placed.map(c=>c.id)).toEqual([mt.id]);
      const [a,b,z] = placed[0].position;
      const [u,v]=vp.project([a,b,z*lift]);
      expect(u).toBeCloseTo(x,0);
      expect(v-y).toBeCloseTo(15+snowLabelSize(placed[0])[1]/2,0);
    }
  });
  it("labels terrain independently of snowfall and leaves missing amounts unknown",()=>{
    const mt=hill("cannon-mountain-nh").mountain!;
    const input = { mountains:[mt], points:null, t:NaN, zoom:11, dark:true, selected:mt.id };
    const [label] = buildSnowChips({ ...input, labelsOnly:true });
    expect(label).toMatchObject({kind:"name",inches:null,id:mt.id});
    expect(snowChipTooltip(label,0)).not.toMatch(/snow|\bin\b|NaN/);
    expect(buildSnowChips(input)).toEqual([]);
  });
});

describe("regional discovery",()=>{
  it("limits backcountry to the explicit area guides and avoids treating Tuckerman as a resort",()=>{
    for (const id of Object.keys(guides)) {
      expect(regionalPlace(hill(id))).toBe(true);
      expect(inCategory(hill(id),"Backcountry")).toBe(true);
      expect(guides[id]?.url.startsWith("https://")).toBe(true);
    }
    expect(inCategory(hill("tuckerman-ravine-nh"),"Ski areas")).toBe(false);
    expect(inCategory(hill("cannon-mountain-nh"),"Ski areas")).toBe(true);
    expect(inCategory(rye,"Backcountry")).toBe(false);
    expect(matchesQuery(hill("mount-greylock-ma"),"thunderbolt")).toBe(true);
    expect(matchesQuery(rye,"Rye New Hampshire")).toBe(true);
  });
  it("compares only neighboring breaks in distance order and preserves valid zeroes",()=>{
    const picks = nearbyPlaces([...coast,...hills],rye,"surf",5);
    expect(picks[0].p.name).toMatch(/Jenness/);
    expect(picks.every(({p,km},i)=>!!p.spot && p.id!==rye.id && (!i || km>=picks[i-1].km))).toBe(true);
    expect(inCategory(rye,"Offshore")).toBe(false);
    expect([null,0,9,2].sort(byValue)).toEqual([9,2,0,null]);
  });
  it("distinguishes nearby cameras and omits known offline sources",()=>{
    const cam:Webcam = {id:"a",name:"A",lat:rye.lat,lon:rye.lon,provider:"Owner",town:"Rye",state:"NH",
      page:"https://example.org/",kind:"youtube",embed:"1",free:true,views:"",surf:true};
    const playable = indexCameras(groupCams([cam],[]));
    expect(cameraFor(playable,rye)?.nearby).toBe(true);
    expect(cameraFor(playable,{...rye,lat:40})).toBeNull();
    expect(cameraFor(playable,hill("cannon-mountain-nh"))).toBeNull();
    expect(cameraFor(indexCameras(groupCams([{...cam,status:"offline"}],[])),rye)).toBeNull();
  });
});

describe("terrain and offshore geometry",()=>{
  it("uses the published normal and depths at every mapped break",()=>{
    expect(coast.length).toBeGreaterThan(20);
    for (const p of coast) {
      const data=raw.spots[p.id], line=seafloor(p,data);
      expect(line,p.id).not.toBeNull();
      const last=line!.samples.at(-1)!;
      expect(last.distance).toBe(data.profile!.at(-1)![0]);
      expect(last.position).toEqual(offset(p.lon,p.lat,data.facing_used??p.spot!.facing_deg,last.distance+(data.shore_offset_m??0)));
      // Negative chart depths are exposed shore, not measured water depth.
      expect(line!.samples.map(s=>s.z)).toEqual(data.profile!.map(([,depth])=>depth == null ? null : -depth));
    }
    expect(seafloor(rye)).toBeNull();
  });
  it("does not draw across missing samples",()=>{
    const line = seafloor(rye,raw.spots[rye.id])!;
    const samples = [90,320,null,180,120].map((z,i)=>({...line.samples[i],z}));
    expect(sectionSegments({...line,samples}).map(part=>part.map(p=>p[2]))).toEqual([[90,320],[180,120]]);
    const water = {...line,samples:samples.map(p=>({...p,z:p.z===null ? null : -p.z}))};
    expect(sectionSegments(water,true).map(part=>part.map(p=>p[2]))).toEqual([[-90,-320],[-180,-120]]);
    expect(sectionSegments(water).map(part=>part.map(p=>p[2]))).toEqual([[0,0],[0,0]]);
  });
  it("preserves independent trail sections and plots downhill by measured distance",()=>{
    const run:RunPath={name:"A",grade:"easy",path:[[-71,44,300],[-71,44.001,310],[-71,44.01,400]]};
    const second:RunPath={...run,path:[[-71.6,44,800],[-71.6,44.01,600]]};
    const choices=trailChoices([run,second,{...run,name:""}]);
    expect(choices.map(v=>v.title)).toEqual(["A · 1","A · 2"]);
    const line=trailSection(choices[0].run)!;
    expect(line.samples[0].z).toBe(400);
    expect(line.samples.at(-1)?.z).toBeCloseTo(300);
    expect(line.samples.at(-1)?.distance).toBeCloseTo(1112,0);
    expect(line.samples[48].z).toBeCloseTo(350);
    expect(run.path[0][2]).toBe(300);
    expect(trailSection({...run,path:[run.path[0],run.path[0]]})).toBeNull();
  });
  it("shares seafloor topology with exact Mercator tile edges and leaves overhead geometry flat",()=>{
    const a=seafloorMesh([-73,40,-72,41],4), b=seafloorMesh([-72,40,-71,41],4);
    expect(a.vertexCount).toBe(96);
    expect(a.indices).toBe(b.indices);
    expect(Math.max(...a.indices)).toBe(24);
    expect(a.positions[1]).toBeCloseTo(41);
    expect(a.positions.at(-2)).toBeCloseTo(40);
    for(let row=0;row<=4;row++) expect(a.positions.slice(15*row+12,15*row+15)).toEqual(b.positions.slice(15*row,15*row+3));
    expect(depthLift(9,0)).toBe(0);
    expect(depthLift(9,44)).toBe(5);
    expect(depthLift(15,44)).toBeLessThan(1);
  });
});


function terrain(elevation: (x:number,y:number) => number): Pixels {
  const width=256, height=256, data=new Uint8ClampedArray(width*height*4);
  for (let j=0;j<height;j++) for (let i=0;i<width;i++) {
    const value=elevation(i,j), k=4*(j*width+i);
    if (!Number.isFinite(value)) continue;
    data[k]=Math.floor(value / 256)+128;
    data[k+1]=Math.floor(value)%256;
    data[k+2]=Math.round((value%1)*256);
    data[k+3]=255;
  }
  return {width,height,data};
}

describe("measurements and forecast bounds",()=>{
  it("computes true slope and downhill aspect in local metres independently of camera tilt",()=>{
    const tile=terrain(x=>100+x*10+.25);
    const sample=readTerrain(tile,0.5,0.5,[-71,44]);
    const metresPerPixel=40075016.686*Math.cos(44*Math.PI/180)/(4096*256);
    expect(sample?.metres).toBeCloseTo(1375.25);
    expect(sample?.slope).toBeCloseTo(Math.atan(10/metresPerPixel)*180/Math.PI);
    expect(sample?.aspect).toBeCloseTo(270);
    expect(readTerrain(tile,0,.5,[-71,44])?.slope).toBeNull();
    expect(readTerrain(terrain(()=>NaN),.5,.5,[-71,44])).toBeNull();
  });
  it("reads packed offshore depths on the same zoom as the mesh and rejects land and gaps",async()=>{
    const pixel=(rgba:number[])=>({data:new Uint8ClampedArray(rgba),width:1,height:1});
    const depths = pixel([1,44,25,255]);
    const zooms:number[]=[];
    const load=async(z:number)=>{zooms.push(z);return depths;};
    expect(await sampleTerrain([-71,43],null,load,true)).toMatchObject({metres:-75,slope:null,aspect:null});
    const hit=await sampleTerrain([-71,43],{top:0,bottom:-6500,high:[-71.004,43],low:[-71.002,43]},load,true);
    expect(hit?.metres).toBe(-75);
    expect(hit?.point[0]).toBeCloseTo(-71.004+(.002*75/6500),6);
    expect(zooms).toEqual([FLOOR_TILE_ZOOM,FLOOR_TILE_ZOOM]);
    for (const rgba of [[1,2,50,0],[0,0,255,255],[70,0,0,255]]) {
      expect(await sampleTerrain([-71,43],null,async()=>pixel(rgba),true)).toBeNull();
    }
  });
  it("returns the first visible slope and reuses one tile during the ray search",async()=>{
    let fetched=0;
    const image=terrain(()=>625);
    const hit=await sampleTerrain([-71,44],{top:1250,high:[-71.004,44],low:[-71.002,44]},async()=>{ fetched++; return image; });
    expect(hit?.point[0]).toBeCloseTo(-71.003,5);
    expect(hit?.metres).toBeCloseTo(625);
    expect(fetched).toBe(1);
    expect(await sampleTerrain([NaN,44],null,async()=>image)).toBeNull();
  });
  it("never matches a storm volume to the wrong sweep or fills a transparent pixel",()=>{
    const scans=[{t:960000},{t:1080000},{t:1200000}];
    expect(matchingScan(scans,1080000)).toBe(1);
    expect(matchingScan(scans,1080001)).toBe(-1);
    expect(matchingScan(scans,NaN)).toBe(-1);
    const h={data:new Uint8ClampedArray([2,50,0,255]),width:1,height:1};
    const c={...h,data:h.data.slice()};
    expect(echoTop(h,c,0,0)).toBe(5220);
    c.data[3]=0;
    expect(echoTop(h,c,0,0)).toBeNull();
    expect(echoTop(h,h,-1,.4)).toBeNull();
    expect(coverage([-73,42,-70,45],[-74,40,-69,47])).toBe("Partial coverage");
    expect(coverage([-73,42,-70,45],[-76,40,-75,47])).toBe("Outside forecast area");
  });
  it("does not extrapolate snow totals beyond the published run",()=>{
    const t=Date.UTC(2026,11,21,3), origin=new Date(t).toISOString();
    const points={origin,hours:[0,1,2],scale:.1,points:{test:{cum:[[0,8,20],[0,5,10],[0,0,5]]}}} as unknown as SnowPoints;
    expect(mountainAmounts(points,"test",t)).toEqual([0,0,0]);
    expect(mountainAmounts(points,"test",t+2*3600000)).toEqual([2,1,.5]);
    expect(mountainAmounts(points,"test",t-1)).toBeNull();
    expect(mountainAmounts(points,"test",t+2*3600000+1)).toBeNull();
    expect(mountainAmounts(points,"unknown",t)).toBeNull();
  });
});

describe("snow graphics lifecycle",()=>{
  it("waits for the new canvas instead of consuming new bitmaps on a retired device",()=>{
    const queue:Array<()=>void> = [];
    const gpu = new SnowGpu({schedule:cb=>queue.push(cb)});
    const device = () => ({ limits:{maxTextureDimension2D:4096} } as Device);
    const frame = (id:string) => {
      const image = () => ({ close() {} } as ImageBitmap);
      const step = {id,layers:[image(),image()]};
      return {
        index:{ grid:SNOW_GRID_N } as SnowFrame["index"],
        geometry:{id:"geometry",layers:[image()]},a:step,b:step,key:id,t:0,mix:0,
        lift:null,ground:null,look:"ramp",show:"new",showLine:false,showLift:false,playing:false,paintOn:true
      } satisfies SnowFrame;
    };
    const first=frame("first"), next=frame("next");
    gpu.attachDevice(device());
    gpu.setFrame(first);
    expect(queue).toHaveLength(1);
    gpu.detachDevice();
    expect(first.geometry.layers[0]).toBeNull();
    expect(gpu.isSupported()).toBeNull();
    gpu.setFrame(next);
    expect(queue).toHaveLength(1);
    gpu.attachDevice(device());
    expect(queue).toHaveLength(2);
    queue.shift()!(); // delayed callback from the previous map
    expect(next.geometry.layers[0]).not.toBeNull();
    expect(gpu.uploads).toBe(0);
    gpu.detachDevice();
    expect(next.geometry.layers[0]).toBeNull();
  });
});
