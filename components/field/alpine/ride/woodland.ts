import { planting, treeSpacing } from "../grove.mjs";
import { common } from "../shade.mjs";
import { project, header, type Kit, type Uniforms } from "./gl";

// Small fallback for Data Saver, offline starts and the first few frames
// of a direct link. Once streamed, both the game and map share one atlas.
function firs() {
  const img = document.createElement("canvas");
  img.width = 768;
  img.height = 512;
  const c = img.getContext("2d")!;
  c.scale(0.5, 0.5);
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

// Atlas height is encoded in fifths of a metre with a -6 m water sentinel.
// Use the aerial image only while a survey is missing. A measured clearing
// or a bare summit always wins, regardless of the colour of the photograph.
export const landCover = `
uniform sampler2D canopy,tree,woods,lanes;
uniform vec2 woodNear,woodFar;
uniform float canopySize,forestShift;
uniform vec3 pathBox;
uniform vec4 practiceLine,practiceNext;
uniform vec4 stationExit[5];
float opticalHeight(vec3 rgb,float correction){
 float l=dot(rgb,vec3(.26,.62,.12));
 float pond=(1.-smoothstep(.095,.18,l))*smoothstep(-.01,.03,rgb.b-rgb.r);
 return 13.*(1.-smoothstep(.315,.55,l-correction))*(1.-pond);
}
float canopyMeters(vec2 p,float lod){
 vec2 uv=chart(p,spans.x);
 float k=blend(p);
 float h=0.;
 if(k<1.) {
   h=canopySize>0.?textureLod(canopy,uv*woodNear,lod).r*51.-6.:
     opticalHeight(textureLod(tree,uv,lod).rgb,forestShift);
 }
 if(k>0.){
   vec2 farUV=chart(p,spans.y);
   vec2 at=vec2(0.,woodNear.y)+farUV*woodFar;
   float other=woodFar.y>0.?textureLod(canopy,at,max(0.,lod-2.)).r*51.-6.:
     opticalHeight(textureLod(woods,farUV,max(0.,lod-2.)).rgb,.024);
   h=mix(h,other,k);
 }
 return h;
}
float runout(vec2 p,vec4 line){
 vec2 axis=line.zw;
 float length2=dot(axis,axis);
 if(length2<=0.)return 0.;
 vec2 rel=p-line.xy;
 float gap=length(rel-axis*clamp(dot(rel,axis)/length2,0.,1.));
 return 1.-smoothstep(2.4,4.5,gap);
}
// Reuse Alpine's trail cuts, roads and building footprints. Red is the
// centerline, green is a lift, blue distinguishes glades from groomers
// and true mapped polygons. Practice and simulated links share a cut.
vec4 parcelAt(vec2 p){
 vec2 uv=chart(p-pathBox.xy,pathBox.z);
 vec4 parcel=vec4(0.,0.,0.,1.);
 if(rangeOf(uv-.5)<.5)parcel=textureLod(lanes,uv,0.);
 parcel.b=max(parcel.b,max(runout(p,practiceLine),runout(p,practiceNext)));
 // Bound this small game-only clearing to the arrival area. Use the
 // same mask for the snow surface, the trees and their cast shadows.
 vec4 pad=stationExit[0];
 vec2 local=p-pad.xy;
 if(dot(local,local)<3600.){
   float snow=1.-smoothstep(pad.z,pad.z+1.5,length(local));
   for(int i=1;i<5;i++){
     vec4 segment=stationExit[i];
     vec2 q=p-segment.xy;
     float t=clamp(dot(q,segment.zw)/max(.001,dot(segment.zw,segment.zw)),0.,1.);
     snow=max(snow,1.-smoothstep(pad.w,pad.w+1.5,length(q-segment.zw*t)));
   }
   parcel.b=max(parcel.b,snow);
 }
 return parcel;
}
`;

const trees =
  common +
  project +
  planting +
  landCover +
  `
uniform int count,pass,gateCount;
uniform vec2 slalom[6];
uniform float atlas,reach,volumeRadius,jumpHeight;
uniform vec3 rider;
out vec2 tex,extent;
out vec4 tint,sight;
flat out vec4 cover;
void main(){
 gl_Position=vec4(2.,2.,2.,1.);
 bool shadow=pass==0,stand=pass==2,volume=pass==3;
 int i=gl_InstanceID;
 float pitch=stand?standSpacing:spacing;
 float radius=(float(count)*.5-2.)*pitch;
 vec2 center=eye.xy+dir.xy*radius*(volume?0.:shadow?.12:.55);
 vec2 cell=floor(center/pitch)+vec2(i%count-count/2,i/count-count/2);
 vec3 rng=hash(cell);
 vec2 p=treeRoot(cell,rng,pitch);
 vec2 v=p-eye.xy;
 float dist=length(v),edge=length(p-center)/radius;
 float forward=dot(dir.xy,v);
 // Conservative cone test before the first texture lookup. Use the same
 // grid at every quality level, trading only the far edge for frame time.
 if(edge>=1. || (stand&&dist<reach*.41) || (forward< -36.&&dir.z>-.62))return;
 if(abs(dot(v,rightV.xy))*fit.x>max(0.,forward)+dist*abs(dir.z)+32.*(1.+fit.x))return;
 float measured=canopyMeters(p,0.);
 // Short krummholz breaks into patches, without translucent saplings.
 if(measured<1.18+1.55*rng.y)return;
 vec4 line=parcelAt(p);
 if(line.r>.31||line.g>.45||line.b>.78||line.a<.719)return;
 // Leave room for the slalom gates only in the timed event.
 for(int j=0;j<6;j++){
   if(j>=gateCount)break;
   if(distance(p,slalom[j])<4.65)return;
 }
 float top=clamp(measured*(.69+.52*rng.z),1.15,32.);
 float z=ground(p);
 vec3 world=vec3(p,z);
 float depth=dot(world-eye,dir);
 float margin=top+(stand?11.:3.);
 if(depth< -margin||abs(dot(v,rightV.xy))*fit.x>depth+margin*fit.x*1.7
    ||abs(dot(world-eye,upV)*fit.y+principal*depth)>depth+margin*fit.y*1.7)return;
 float fade=1.-smoothstep(.68,1.,edge);
 if(volumeRadius>0. && (pass==1 || volume)){
   float closeUp=1.-smoothstep(volumeRadius*.55,volumeRadius,length(world-eye));
   fade=volume?closeUp:fade*(1.-closeUp);
 }
 if(stand)fade*=smoothstep(.41,.86,dist/reach);
 // Only dissolve branches actually between the eye and the skier.
 // This also keeps the overhead view from mowing a strip through glades.
 vec3 chase=rider+vec3(0.,0.,.91+jumpHeight)-eye;
 float t=clamp(dot(v,chase.xy)/max(.001,dot(chase.xy,chase.xy)),0.,1.);
 float gap=length(v-chase.xy*t);
 float above=eye.z+chase.z*t-z-top;
 float see=max(smoothstep(-1.,.8,above),smoothstep(.85,1.78+.05*top,gap));
 fade*=see;
 // An eye inside a large crown can reveal its construction edge-on.
 // Dissolve that specimen as the camera enters it, retaining the trees
 // behind it, their shadows, and the aerial footprint on the ground.
 if(!shadow && !stand){
   float shell=clamp(top*.33,.8,5.8);
   float outside=smoothstep(shell+.82,shell+3.2,dist);
   fade*=max(outside,smoothstep(.73*top,top+1.,eye.z-z));
 }
 if(fade<.035)return;
 vec3 seeds=hash(cell+61.24);
 float evergreen=smoothstep(420.,1050.,z);
 float kind=seeds.x>.53+.45*evergreen?4.+floor(seeds.y*2.):floor(seeds.y*4.);
 float width=top*(.696+.20*rng.x+.06*step(4.,kind)+.32*(1.-smoothstep(2.,6.,top)));
 float x=float(gl_VertexID%2);
 float y=float(gl_VertexID/2)/(shadow?3.:1.);
 float side=x-.5;
 bool crown=false;
 float sky=y,shine=side*dot(rightV,sun),layer=1.;
 if(volume){
   vec2 uv;
   if(!growBranches(gl_VertexID,seeds.z*6.283185,width,top,step(4.,kind),world,uv,sky,shine,layer,crown))return;
   if(crown){
     // The atlas contains the snow on top of the whorls. Under the
     // canopy, see the individual side branches instead of a solid cone.
     float peak=kind>=4.?.88:.48+.173*float((gl_VertexID-12)/12);
     fade*=smoothstep(-.04,.21,(eye.z-z)/top-peak);
     if(fade<.035)return;
   }else{
     float angle=seeds.z*6.283185+float(gl_VertexID/6)*1.5707963;
     float facing=abs(dot(v,vec2(-sin(angle),cos(angle))))/max(.01,dist);
     fade*=smoothstep(.06,.34,facing);
   }
   side=uv.x-.5;
   y=uv.y;
 }else if(shadow){
   vec2 axis=normalize(sun.xy);
   float slope=sun.z/length(sun.xy)+(ground(p-axis*5.)-z)*.2;
   if(slope<.025)return;
   vec2 q=p+vec2(axis.y,-axis.x)*width*side-axis*top*y*clamp(1./slope,.25,2.3);
   world=vec3(q,ground(q)+.049);
   fade*=smoothstep(.025,.17,slope);
 }else{
   float overhead=smoothstep(.51,.99,-dir.z);
   if(stand){
     width=clamp(top*(1.41+.27*rng.y),4.8,19.);
     top*=1.13;
     world.z+=side*width*clamp((ground(p+rightV.xy*5.)-z)*.2,-.82,.82)-top*.065;
     fade*=.94-.65*overhead;
   }
   vec3 vertical=mix(vec3(0.,0.,1.),upV,overhead);
   world+=rightV*side*width;
   world.z+=top*.49;
   world+=vertical*(y-.5)*mix(top*1.05,width,overhead);
   crown=!stand&&overhead>.65;
 }
 // An overhanging bough can mask the helmet even with its trunk well
 // outside the chase line. Interpolate the vector, not the distance,
 // so a single broad triangle cannot cut across the protected space.
 sight=vec4(8.);
 if(!shadow && !stand && depth<42.){
   vec3 branch=world-eye;
   float len=max(.001,length(chase));
   float along=dot(branch,chase)/len;
   sight=vec4(branch-chase*(along/len),along-len);
 }
 gl_Position=project(world);
 extent=vec2(side,y-.5);
 float u=.5+side*.984, vTex=.5+(y-.5)*.976;
 if(atlas>.5)tex=vec2((kind+u)/6.,(stand?4.-vTex:crown?2.+vTex:(1.-vTex)*2.)/4.);
 else tex=vec2((floor(3.*seeds.y)+u)/3.,1.-vTex);
 float light=clamp(.24+.5*sky+.69*shine+.18*(rng.y-.5),0.,1.);
 tint=vec4(mix(vec3(.53,.655,.84),vec3(1.04,1.,.936),light)*layer,y);
 cover=vec4(fade,max(0.,depth),clamp(.26+.48*evergreen+.47*seeds.x,0.,1.),step(4.,kind));
}
`;
const leaves =
  header +
  `
in vec2 tex,extent;
in vec4 tint,sight;
flat in vec4 cover;
uniform sampler2D fir;
uniform float amber,flurry,atlas;
uniform int pass;
out vec4 frag;
void main(){
 vec4 ink=texture(fir,tex,pass==0?.68:0.);
 if(ink.a<.10||max(abs(extent.x),abs(extent.y))>.499)discard;
 if(pass==0){
   frag=vec4(.123,.233,.39,ink.a*cover.x*(.319-.151*tint.w)*(1.-.72*flurry));
   return;
 }
 float a=smoothstep(.10,.64,ink.a)*cover.x;
 if(pass!=2 && cover.y<42.){
   // Keep full trees behind the rider. Only cut pixels intruding between
   // the lens and the body, including the drop-in, jumps and wide turns.
   float end=max(sight.w,0.);
   float d2=dot(sight.xyz,sight.xyz)+end*end;
   a*=smoothstep(1.42,4.84,d2)*(1.-smoothstep(.43,.78,gl_FragCoord.w));
 }
 if(a<.065)discard;
 vec3 wood=ink.rgb;
 if(atlas>.5){
   float paper=clamp(ink.r/max(ink.a,.025),0.,1.);
   vec3 bark=mix(vec3(.036,.098,.106),vec3(.126,.13,.144),cover.w);
   vec3 spruce=bark+vec3(.18,.305,.29)*paper;
   wood=mix(spruce,vec3(.946,.966,.996),smoothstep(.21,.825,paper)*cover.z);
 }
 wood=wood*tint.rgb+vec3(.024,.041,.067);
 float fog=smoothstep(45.,825.,cover.y);
 wood=mix(wood,wood*vec3(1.085,.903,.91)+vec3(.036,.01,.038),amber);
 wood=mix(wood,vec3(.735,.814,.902),flurry*smoothstep(17.,248.,cover.y)*.61);
 if(pass==2){
   wood=mix(wood,vec3(.19,.295,.382),.21);
   a*=smoothstep(.01,.32,tint.w);
 }
 if(a<.065)discard;
 frag=vec4(mix(wood,mix(vec3(.52,.674,.8),vec3(.602,.51,.608),amber),fog*.37),a);
}
`;
export function grove(kit: Kit, branches: () => WebGLTexture | null) {
  const g = kit.g,
    draw = kit.program(trees, leaves);
  let bound: WebGLTexture | null = null;
  if (!branches()) kit.texture(18)(firs());
  const compact = matchMedia("(pointer: coarse)").matches;
  return (params: Uniforms, low: boolean, flyover: boolean) => {
    const atlas = branches();
    if (atlas && atlas !== bound) {
      g.activeTexture(g.TEXTURE0 + 18);
      g.bindTexture(g.TEXTURE_2D, atlas);
      bound = atlas;
    }
    const near = low ? 84 : compact ? 108 : 132;
    const far = low ? 78 : compact ? 102 : 126;
    // Use full branches within a few board lengths. On slower GPUs
    // keep every trunk and just switch to the cheaper crown silhouette.
    const volume = atlas && !low && !flyover ? (compact ? 20 : 24) : 0;
    const uniforms = {
      ...params,
      atlas: +!!atlas,
      fir: 18,
      reach: (near * 0.5 - 2) * treeSpacing,
      volumeRadius: volume ? (volume * 0.5 - 2) * treeSpacing : 0,
    };
    g.enable(g.BLEND);
    g.blendFunc(g.SRC_ALPHA, g.ONE_MINUS_SRC_ALPHA);
    g.depthMask(false);
    const shadows = low ? 26 : compact ? 36 : 44;
    draw({ ...uniforms, pass: 0, count: shadows });
    g.drawArraysInstanced(g.TRIANGLE_STRIP, 0, 8, shadows ** 2);
    g.depthMask(true);
    draw({ ...uniforms, pass: 1, count: near });
    g.drawArraysInstanced(g.TRIANGLE_STRIP, 0, 4, near ** 2);
    if (atlas) {
      draw({ ...uniforms, pass: 2, count: far });
      g.drawArraysInstanced(g.TRIANGLE_STRIP, 0, 4, far ** 2);
    }
    // Paint the nearest, partially faded crowns over the forest behind
    // them so translucent twigs do not leave empty holes in the treeline.
    if (volume) {
      draw({ ...uniforms, pass: 3, count: volume });
      g.drawArraysInstanced(g.TRIANGLES, 0, 48, volume ** 2);
    }
    g.disable(g.BLEND);
  };
}
