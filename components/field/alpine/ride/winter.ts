import { common, screen, terrainVertex, lakes } from "../shade.mjs";
import { atmosphere, film, material, powderLight } from "../../optics.mjs";
import type { Downhill } from "./physics";
import { header, cameraUniforms, type Kit, type Uniforms, type View } from "./gl";
import { grove, landCover } from "./woodland";

const air = `
uniform sampler2D powder;
uniform float amber,flurry;
float grain(vec2 p){return texture(powder,p).r;}
vec3 glow(vec3 ray){
 float h=max(0.,ray.z),warm=pow(max(0.,dot(ray,sun)),5.);
 vec3 edge=mix(vec3(.71,.835,.923),vec3(1.,.88,.76),warm);
 vec3 day=mix(edge,vec3(.128,.327,.558),1.-exp(-3.7*h));
 vec3 gold=mix(vec3(.97,.639,.539),vec3(1.,.831,.568),warm);
 vec3 twilight=mix(gold,vec3(.465,.429,.633),smoothstep(.0,.51,h));
 twilight=mix(twilight,vec3(.121,.235,.412),smoothstep(.16,.92,h));
 vec3 cloud=mix(vec3(.814,.86,.908),vec3(.34,.423,.541),smoothstep(.02,.84,h));
 return mix(mix(day,twilight,amber),cloud,flurry);
}
`;

const skyFragment =
  header +
  cameraUniforms +
  film +
  atmosphere +
  air +
  `
in vec2 uv;
out vec4 outputColor;
void main(){
 vec2 u=(uv*2.-1.-vec2(0,principal))/fit;
 vec3 v=normalize(dir+u.x*rightV+u.y*upV);
 vec3 c=glow(v);
 vec2 p=(v.xy/max(.05,v.z+.07))*vec2(.009,.031);
 float wisps=.57*grain(p)+.27*grain(p*1.86)+.16*grain(p*4.65);
 vec3 cloud=mix(vec3(.988,.975,.965),vec3(1.,.716,.563),amber);
 c=mix(c,cloud,(.51+flurry*.4)*smoothstep(.42-.18*flurry,.88,wisps)*smoothstep(.015,.21,v.z));
 float s=max(0.,dot(v,sun));
 c=mix(c,vec3(1.,.755,.464),.45*pow(s,17.)*amber);
 c+=vec3(1.,.786,.522)*(.113*pow(s,18.)+.19*pow(s,285.)+.32*pow(s,2300.))*(1.-flurry);
 c+=smoothstep(.99977,.99987,s)*(1.-flurry);
 float scatter=airAmount(11500.*max(0.,v.z),eye.z,.29+.33*amber);
 c=mix(c,airLight(c,s,amber),scatter*(1.-flurry));
 outputColor=vec4(printLight(c,.56),1.);
}
`;

const snowFragment =
  common +
  film +
  material +
  powderLight +
  atmosphere +
  lakes +
  air +
  landCover +
  `
in vec3 world;
in vec4 farData;
in float distanceZ;
uniform vec3 rider;
uniform vec2 ahead;
uniform sampler2D winterMaterial;
out vec4 outputColor;
void main(){
 vec2 p=world.xy;
 float d=distanceZ;
 vec2 relative=p-rider.xy;
 vec3 v=normalize(world-eye);
 vec3 n=normalize(vec3(-farData.xy,1.));
 // Stay registered with the crowns, including over the treeline,
 // parking areas, water and actual islands between the mapped runs.
 float footprint=max(length(dFdx(p)),length(dFdy(p)));
 float lod=clamp(log2(max(.1,footprint*canopySize/spans.x)),0.,6.);
 float heightM=canopyMeters(p,lod);
 float dwarf=smoothstep(780.,1240.,world.z);
 float forestMix=smoothstep(mix(1.42,.58,dwarf),mix(4.42,2.99,dwarf),heightM);
 float r=grain(p*.00069), detail=grain(p*.0038);
 vec4 plot=parcelAt(p);
 float road=1.-plot.a;
 vec2 lane=vec2(max(plot.r,plot.b),plot.g);
 float cover=max(lane.r,lane.g);
 float clearing=max(smoothstep(.55,.92,plot.b),max(plot.r*.75,plot.g));
 float wild=forestMix*(1.-clearing);
 vec4 brush=texture(winterMaterial,p/112.)-.5;
 vec2 toward=normalize(sun.xy);
 float canopyLight=clamp(-dot(brush.gb,toward)*.75+brush.r*.64,-.48,.48);
 float sunlit=clamp(dot(sun,n),0.,1.);
 vec3 snow=mix(vec3(.506,.617,.774),vec3(.966,.961,.933),smoothstep(-.18,.92,sunlit));
 vec3 fir=mix(vec3(.064,.135,.201),vec3(.469,.605,.69),clamp(.13+.42*sunlit+.18*r+canopyLight,0.,1.));
 float rough=.32*(detail-.5)+.18*(r-.5);
 float rocky=(1.-smoothstep(.14,.48,n.z));
 vec3 land=mix(snow,fir,clamp(wild*1.13+rocky*.76,0.,1.));
 land*=1.+rough*(.18+wild)+.32*(sunlit-.52)*wild;
 // Show real snow between nearby trunks, continuous canopy beyond
 // the geometry budget, and a soft floor shadow beneath the crowns.
 float near=1.-smoothstep(36.,155.,d);
 float floorMix=1.-smoothstep(16.,96.,d);
 vec3 under=snow*mix(1.,.684+.19*canopyLight,wild);
 vec3 c=mix(land,under,floorMix);
 float pond=1.-smoothstep(-4.6,-1.39,heightM);
 if(pond>.015)c=mix(c,lakeLight(world,v,glow(reflect(v,vec3(0.,0.,1.))),sunlit),pond);
 float lint=grain(p*.011);
 c=mix(c,vec3(.35,.412,.499)*(.82+.21*sunlit+.25*lint),
    .78*road*(1.-lane.r)*(1.-smoothstep(1350.,2800.,d)));
 if(d<220.){
   // Fine corduroy and the soft banks both live in survey space.
   // Etch the snow in fixed map metres. Camera and skier rotations
   // never drag the grooves along with them.
   float stripe=dot(p,vec2(.86,-.51))*52.+sin(p.x*.102)*1.7;
   float fine=grain(p*.066)-.5;
   float ridge=sin(stripe)*.021*(1.-smoothstep(.4,3.,fwidth(stripe)));
   float edge=smoothstep(.14,.45,cover)*(1.-smoothstep(.45,.94,cover));
   float behind=pow(max(0.,dot(v,sun)),4.);
   vec3 scatter=snowScatter(dot(n,sun),dot(-v,n),.18+.21*edge+.084*fine,behind);
   vec3 sparkle=directLight(vec3(0.),n,-v,sun,.45-.14*fine,0.,.032);
   float rib=grain(vec2(p.x*.013,p.y*.0043))-.5;
   float track=smoothstep(.17,.95,lane.r)*near;
   c+=vec3(.016,.031,.049)*track;
   c+=near*((.047*fine+rough*.20+.045*rib)+ridge*lane.r);
   c+=track*vec3(.022,.026,.038)*(lint-.54);
   c+=near*(1.-pond)*(1.-road)*(mix(.87,.29,sunlit)*scatter+min(sparkle,.126)*(1.-flurry));
   c-=vec3(.12,.085,.036)*near*edge;
   float grainSlope=dot(p,vec2(.6,-.8));
   c+=near*.021*sin(grainSlope*.56+r*2.)*smoothstep(0.,1.,1.-cover);
   c-=vec3(.22,.16,.115)*(1.-smoothstep(.07,1.08,length(relative)));
   vec2 printDir=vec2(dot(relative,vec2(ahead.y,-ahead.x)),dot(relative,ahead));
   c-=vec3(.07,.062,.045)*exp(-dot(printDir*vec2(3.,1.25),printDir*vec2(3.,1.25)));
 }
 vec3 sunset=mix(c*vec3(.714,.782,.987)+vec3(.033,.007,.024),c*vec3(1.18,.936,.817),smoothstep(.012,.49,sunlit));
 c=mix(c,sunset,amber);
 c=mix(c,c*vec3(.776,.83,.88)+vec3(.059,.064,.09),flurry);
 float aerial=airAmount(world.z-eye.z,eye.z,(.000082+flurry*.0029+amber*.000052)*max(d-30.,0.));
 vec3 haze=glow(v);
 haze=mix(airLight(haze,dot(v,sun),amber),haze,flurry);
 haze=mix(haze,vec3(.584,.493,.593),amber*.46);
 c=mix(c,haze,clamp(aerial*.94+.05*farData.z,0.,.98));
 outputColor=vec4(printLight(c,.42),1.);
}
`;

export function winter(kit: Kit, branches: () => WebGLTexture | null) {
  const sky = kit.program(screen, skyFragment);
  const terrain = kit.program(terrainVertex(true), snowFragment);
  const snow = kit.texture(19, true);
  const noise = new ImageData(256, 256);
  let seed = 7789;
  for (let i = 0; i < noise.data.length; i += 4) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    noise.data[i] = seed >>> 24;
    noise.data[i + 3] = 255;
  }
  snow(noise);
  const forest = grove(kit, branches);
  const slalom = new Float32Array(12);
  const practiceLine = new Float32Array(4);
  const practiceNext = new Float32Array(4);
  let exit: Float32Array;
  let prepared: Downhill["course"] | undefined;
  function draw(
    view: View,
    params: Uniforms,
    paint: (v: View, u: Uniforms, render: (u: Uniforms) => void) => void,
    low: boolean,
    run: Downhill,
  ) {
    const g = kit.g;
    // Reuse the geographic masks. No per-course drawing surface, copies
    // of the resort, or new texture uploads when switching trails.
    const { line, gates, descent } = run.course;
    if (prepared !== run.course) {
      // A trail cut can end short of a terminal. Register the landing and
      // exit to this course once. Turning the camera never moves the trees.
      prepared = run.course;
      exit = run.landing();
    }
    practiceLine.fill(0);
    practiceNext.fill(0);
    if (line.practice && !descent) {
      practiceLine[0] = line.start[0];
      practiceLine[1] = line.start[1];
      practiceLine[2] = line.end[0] - line.start[0];
      practiceLine[3] = line.end[1] - line.start[1];
    } else if (descent?.simulated) {
      // Keep game-only links skiable through gaps in the mapped clearing.
      // Draw both sides of a bend through the turn. Clearing only the first
      // link can leave an entire wall of trees across the next one.
      const { legs } = descent;
      let cut = practiceLine;
      for (let i = 0; i < legs.length; i++) {
        const leg = legs[i],
          end = legs[i + 1]?.at ?? line.length;
        if ((leg.line && !leg.line.practice) || run.s < leg.at - 160 || run.s > end + 24) continue;
        const a = run.course.sample(leg.at),
          b = run.course.sample(end);
        cut[0] = a.x;
        cut[1] = a.y;
        cut[2] = b.x - a.x;
        cut[3] = b.y - a.y;
        if (cut === practiceNext) break;
        cut = practiceNext;
      }
    }
    const from = Math.max(0, run.gate - 1);
    const gateCount = run.mode === "gates" && !run.flight ? Math.min(6, gates.length - from) : 0;
    for (let j = 0; j < gateCount; j++) {
      const { point } = gates[j + from];
      slalom[j * 2] = point.x;
      slalom[2 * j + 1] = point.y;
    }
    Object.assign(params, {
      stationExit: exit,
      practiceLine,
      practiceNext,
      gateCount,
      slalom,
      powder: 19,
      jumpHeight: run.jump,
      opticalDetail: low ? 0 : 1,
    });
    g.disable(g.DEPTH_TEST);
    g.disable(g.BLEND);
    g.disable(g.CULL_FACE);
    g.depthMask(true);
    g.clear(g.DEPTH_BUFFER_BIT);
    sky(params);
    g.drawArrays(g.TRIANGLES, 0, 3);
    g.enable(g.DEPTH_TEST);
    g.depthFunc(g.LEQUAL);
    paint(view, params, terrain);
    forest(params, low, !!run.flight);
  }
  return { draw };
}
