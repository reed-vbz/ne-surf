import { common } from "../shade.mjs";
import { project, header, type Kit, type Uniforms } from "./gl";

// Three snow-laden spruces. Branches grow in successive whorls with smaller,
// brighter sprays toward the crown. Generate the atlas once per game session.
function firs() {
  const img = document.createElement("canvas");
  img.width = 1536;
  img.height = 1024;
  const c = img.getContext("2d")!;
  let n = 32;
  function rnd() {
    n = (Math.imul(n, 1664525) + 1013904223) >>> 0;
    return n / 4294967296;
  }
  c.lineCap = "round";
  c.lineJoin = "round";
  for (let tree = 0; tree < 3; tree++) {
    c.save();
    c.translate(tree * 512 + 256, 6);
    c.strokeStyle = "#373840";
    c.lineWidth = 15;
    c.beginPath();
    c.moveTo(0, 1000);
    c.lineTo(2, 606);
    c.lineTo(-1, 162);
    c.stroke();
    // Draw from back to front, with a dark lower whorl visible below each snow cap.
    for (let i = 0; i < 208; i++) {
      const f = 1 - (i + rnd()) / 208;
      const y = 9 + f * (tree === 2 ? 837 : 790),
        theta = i * 2.4 + rnd() * 0.7;
      const len = (0.17 + 0.83 * f ** 0.72) * (120 + 118 * rnd()) * (tree === 1 ? 0.8 : 1);
      const x = len * Math.sin(theta);
      const down = (0.29 + rnd() * 0.28) * len;
      const pale = 0.37 + 0.57 * rnd(),
        frost = (tree === 1 ? 0.38 : 0.69) + rnd() * 0.13;
      const side = 0.54 + 0.39 * Math.sin(theta) + 0.11 * Math.cos(theta);
      const stroke = (
        ink: string,
        size: number,
        dx: number,
        dy: number,
        mid: number,
        ex: number,
        ey: number,
      ) => {
        c.strokeStyle = ink;
        c.lineWidth = size;
        c.beginPath();
        c.moveTo(dx, dy);
        c.quadraticCurveTo((dx + ex) / 2, mid, ex, ey);
        c.stroke();
      };
      stroke("#233947", 3 + len * 0.055, 0, y, y + down, x, y + down);
      const count = Math.ceil(len / 6);
      for (let j = 1; j <= count; j++) {
        const k = j / count,
          at = x * k + 18 * (rnd() - 0.5),
          b = y + down * k * (1.7 - 0.7 * k);
        const width = (1.1 - k * 0.73) * (0.24 + rnd()) * (len * 0.32 + 12),
          tip = width * (0.28 + rnd() * 0.6),
          nx = at + width * (rnd() - 0.5);
        stroke(rnd() < 0.6 ? "#193644" : "#244757", width * 0.38 + 1, at, b - 7, b + tip * 0.6, nx, b + tip);
        if (rnd() < frost) {
          const light = Math.round(103 + 66 * pale + 64 * side + 21 * rnd());
          stroke(
            "rgb(" + (light - 25) + "," + (light - 6) + "," + (light + 10) + ")",
            width * 0.37 + 1,
            at,
            b - 9,
            b - 9,
            nx,
            b + tip * 0.22,
          );
          stroke("rgba(250,253,255," + side * 0.76 + ")", width * 0.22 + 1, at, b - 12, b - 15, nx, b - 4);
        }
      }
    }
    c.restore();
  }
  return img;
}

const trees =
  common +
  project +
  `
uniform vec3 laneBox;
uniform sampler2D lanesRide;
uniform sampler2D lanes;
uniform vec3 pathBox;
uniform sampler2D canopy;
uniform float canopySize;
uniform vec2 woodNear;
uniform float count;
uniform float shadow;
uniform vec3 rider;
out vec3 tex;
out vec3 tint;
void main(){
 float id=float(gl_InstanceID);
 vec2 cell=floor(eye.xy/4.7)+vec2(mod(id,count),floor(id/count))-floor(count*.5);
 float seed=noise(cell*2.81);
 vec2 p=(cell+vec2(seed,noise(cell+4.1)))*4.7;
 vec2 v=p-eye.xy;
 float dist=length(v),z=dot(dir.xy,v);
 gl_Position=vec4(2.,2.,2.,1.);
 if(dist>count*2.33 || z< -5. || (abs(dot(v,rightV.xy))*fit.x>1.8*z+26.))return;
 vec2 uv=chart(p-laneBox.xy,laneBox.z);
 vec2 clear=textureLod(lanesRide,uv,0.).rg;
 if(max(clear.x,clear.y)>.055 || length(p-rider.xy)<4.)return;
 vec2 area=chart(p-pathBox.xy,pathBox.z);
 if(rangeOf(area-.5)<.498){
    vec4 parcel=textureLod(lanes,area,0.);
    if(parcel.a<.82||parcel.b>.55)return;
 }
 vec2 local=chart(p,spans.x);
 float h=9.+seed*11.;
 if(canopySize>0.&&rangeOf(local-.5)<.48){
   float measured=textureLod(canopy,local*woodNear,0.).r*51.-6.;
   if(measured<2.2&&seed<.78)return;
   h=clamp(measured*.84+seed*3.,2.6,21.);
 }
 h*=smoothstep(0.,.21,1.-dist/(count*2.33));
 float alt=ground(p);
 if(alt>1260.)h*=1.-smoothstep(1260.,1470.,alt);
 if(h<.25)return;
 float kind=floor(noise(cell*1.55+.5)*3.);
 float side=float(gl_VertexID%2)-.5;
 float y=float(gl_VertexID/2)/(shadow>0.?7.:1.);
 float dx=side*h*(.44+.13*noise(cell+5.6));
 vec3 world;
 if(shadow>0.){
    // Drape each strip of the projected tree over the local slope.
    vec2 q=p+normalize(vec2(sun.y,-sun.x))*dx-sun.xy*h*y/max(.38,sun.z);
    world=vec3(q,ground(q)+.066);
 }else{
    world=vec3(p+rightV.xy*dx,alt-.06+h*y);
 }
 gl_Position=project(world);
 tex=vec3((kind+.5+side*.989)/3.,1.-y,dist);
 tint=mix(vec3(.46,.598,.774),vec3(1.,.99,.933),clamp(y*.71+.36*seed+.13+side*.33,0.,1.));
}
`;
const leaves =
  header +
  `
in vec3 tex;
in vec3 tint;
uniform sampler2D fir;
uniform float amber,flurry;
uniform float shadow;
out vec4 frag;
void main(){
 vec4 c=texture(fir,tex.xy);
 if(c.a<.32)discard;
 if(shadow>0.){
   frag=vec4(.162,.306,.498,c.a*.265*(1.-.68*flurry));
 }else{
   vec3 wood=c.rgb*tint;
   float fog=smoothstep(35.,242.,tex.z);
   wood=mix(wood,wood*vec3(1.085,.903,.91)+vec3(.036,.01,.038),amber);
   wood=mix(wood,vec3(.735,.814,.902),flurry*smoothstep(17.,182.,tex.z)*.53);
   frag=vec4(mix(wood,mix(vec3(.52,.674,.8),vec3(.602,.51,.608),amber),fog*.42),smoothstep(.30,.57,c.a));
 }
}
`;
export function grove(kit: Kit) {
  const g = kit.g,
    draw = kit.program(trees, leaves);
  kit.texture(18)(firs());
  return (params: Uniforms, low: boolean) => {
    g.enable(g.BLEND);
    g.blendFunc(g.SRC_ALPHA, g.ONE_MINUS_SRC_ALPHA);
    g.depthMask(false);
    let count = low ? 24 : 36;
    draw({ ...params, shadow: 1, fir: 18, count });
    g.drawArraysInstanced(g.TRIANGLE_STRIP, 0, 16, count ** 2);
    g.depthMask(true);
    count = low ? 54 : 84;
    draw({ ...params, shadow: 0, fir: 18, count });
    g.drawArraysInstanced(g.TRIANGLE_STRIP, 0, 4, count ** 2);
    g.disable(g.BLEND);
  };
}
