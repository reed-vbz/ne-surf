import { common, screen, terrainVertex } from "../shade.mjs";
import { type Course, type Survey, type XYZ } from "./course";
import { header, cameraUniforms, type Kit, type Uniforms, type View } from "./gl";
import { grove } from "./woodland";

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
 outputColor=vec4(c,1.);
}
`;

// Red is the current run. Green keeps other pistes and lift cuts visible.
// The separate mask is a simulation material and never modifies the atlas.
export const masks = `
uniform sampler2D lanesRide;
uniform vec3 laneBox;
vec2 piste(vec2 pos){
 vec2 uv=(pos-laneBox.xy)/laneBox.z*vec2(1.,-1.);
 return texture(lanesRide,uv+.5).rg*(1.-smoothstep(.47,.498,max(abs(uv.x),abs(uv.y))));
}
`;

const snowFragment =
  common +
  air +
  masks +
  `
in vec3 world;
in vec4 farData;
in float distanceZ;
uniform vec3 rider;
uniform sampler2D lanes;
uniform vec3 pathBox;
uniform vec2 ahead;
uniform sampler2D tree;
uniform sampler2D woods;
uniform vec2 woodNear;
uniform sampler2D canopy;
uniform float canopySize;
out vec4 outputColor;
void main(){
 vec2 p=world.xy;
 float d=distanceZ;
 vec2 relative=p-rider.xy;
 vec3 v=normalize(world-eye);
 vec3 n=normalize(cross(dFdx(world),dFdy(world)));
 if(n.z<0.)n=-n;
 vec2 local=chart(p,spans.x);
 float nearWorld=1.-smoothstep(.414,.486,rangeOf(p)/spans.x);
 vec3 valley=mix(texture(woods,chart(p,spans.y)).rgb,texture(tree,local).rgb,nearWorld);
 float forestMix=smoothstep(.17,.56,1.-valley.g)*.87;
 if(canopySize>.5&&nearWorld>.02){
   float trees=texture(canopy,local*woodNear).r;
   forestMix=mix(forestMix,smoothstep(.085,.54,trees),nearWorld*.78);
 }
 vec2 lane=piste(p);
 float r=grain(p*.00069), detail=grain(p*.0038);
 vec2 area=chart(p-pathBox.xy,pathBox.z);
 vec4 plot=texture(lanes,area);
 float facility=1.-smoothstep(.485,.50,rangeOf(area-.5));
 float road=(1.-plot.a)*facility;
 float cover=max(max(lane.r,lane.g),facility*plot.b);
 float clearing=smoothstep(.14,.82,cover+.22*(detail-.5));
 float wild=forestMix*(1.-clearing);
 float sunlit=clamp(dot(sun,n),0.,1.);
 vec3 snow=mix(vec3(.506,.617,.774),vec3(.966,.961,.933),smoothstep(-.18,.92,sunlit));
 vec3 fir=mix(vec3(.086,.182,.253),vec3(.412,.583,.68),.14+.52*sunlit+.27*r);
 float rough=.32*(detail-.5)+.18*(r-.5);
 float rocky=(1.-smoothstep(.14,.48,n.z));
 vec3 land=mix(snow,fir,clamp(wild*1.13+rocky*.76,0.,1.));
 land*=1.+rough*(.18+wild)+.32*(sunlit-.52)*wild;
 // At close range the tree crowns are geometry. Expose the snow between them.
 float near=1.-smoothstep(36.,155.,d);
 vec3 c=mix(land,snow*mix(.785,1.,clearing),near);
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
   float shimmer=pow(max(0.,dot(reflect(v,n),sun)),9.);
   float rib=grain(vec2(p.x*.013,p.y*.0043))-.5;
   float track=smoothstep(.17,.95,lane.r)*near;
   c+=vec3(.016,.031,.049)*track;
   c+=near*((.047*fine+rough*.20+.045*rib)+ridge*lane.r);
   c+=track*vec3(.022,.026,.038)*(lint-.54);
   c+=vec3(.82,.89,1.)*shimmer*near*(.1+.055*fine);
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
 float aerial=1.-exp(-(.000085+flurry*.0032+amber*.000067)*max(d-43.,0.));
 vec3 haze=glow(v);
 haze=mix(haze,vec3(.584,.493,.593),amber*.52);
 c=mix(c,haze,clamp(aerial*.94+.05*farData.z,0.,.98));
 outputColor=vec4(c,1.);
}
`;

export function winter(kit: Kit, survey: Survey) {
  const sky = kit.program(screen, skyFragment);
  const terrain = kit.program(terrainVertex(true), snowFragment);
  const upload = kit.texture(17);
  const snow = kit.texture(19, true);
  const noise = new ImageData(256, 256);
  let seed = 7789;
  for (let i = 0; i < noise.data.length; i += 4) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    noise.data[i] = seed >>> 24;
    noise.data[i + 3] = 255;
  }
  snow(noise);
  const forest = grove(kit);
  let laneBox: XYZ = [0, 0, 1];
  const texture = document.createElement("canvas");
  const brush = texture.getContext("2d", { alpha: false })!;
  function route(c: Course) {
    const xs = c.points.map((q) => q.x),
      ys = c.points.map((q) => q.y);
    const u = Math.min(...xs),
      v = Math.min(...ys),
      w = Math.max(...xs),
      h = Math.max(...ys);
    const span = Math.max(650, w - u + 510, h - v + 510);
    const size = span > 1450 ? 2048 : 1024;
    const scale = size / span;
    laneBox = [(u + w) / 2, (v + h) / 2, span];
    texture.width = texture.height = size;
    brush.translate(size / 2, size / 2);
    brush.scale(scale, -scale);
    brush.translate(-laneBox[0], -laneBox[1]);
    brush.lineJoin = brush.lineCap = "round";
    brush.strokeStyle = "#00ff00";
    brush.lineWidth = 14;
    function stroke(line: number[]) {
      brush.beginPath();
      brush.moveTo(line[0], line[1]);
      for (let j = 2; j < line.length; j += 2) brush.lineTo(line[j], line[j + 1]);
      brush.stroke();
    }
    for (const [, , line] of survey.runs) stroke(line);
    for (const [, line] of survey.lifts) stroke(line);
    const active = c.points.flatMap((q) => [q.x, q.y]);
    for (const [extra, color] of [
      [5, "#380000"],
      [3, "#8c0000"],
      [2, "#bf0000"],
      [1, "#ff0000"],
    ] as const) {
      brush.strokeStyle = color;
      brush.lineWidth = (c.width + extra) * 2;
      stroke(active);
    }
    upload(texture);
    texture.width = texture.height = 1;
  }
  function draw(
    view: View,
    params: Uniforms,
    paint: (v: View, u: Uniforms, render: (u: Uniforms) => void) => void,
    low: boolean,
  ) {
    const g = kit.g;
    Object.assign(params, { laneBox, lanesRide: 17, powder: 19 });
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
    forest(params, low);
  }
  return { route, draw };
}
