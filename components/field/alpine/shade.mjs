import { layers } from "../layers";
import { atmosphere, film, material, powderLight } from "../optics.mjs";
import { side, joinStart } from "./mesh.mjs";

// Use the same breakpoints as the field chart. The aspect ramp wraps back to north.
function palette(key) {
  const { colors, stops } = layers[key];
  const rgb = (c) =>
    "vec3(" + [0, 2, 4].map((i) => (parseInt(c.slice(i, i + 2), 16) / 255).toFixed(5)).join(",") + ")";
  const ramp = key === "aspect" ? [...colors, colors[0]] : colors;
  return (
    "vec3 " +
    key +
    "Palette(float q){vec3 c=" +
    rgb(colors[0]) +
    ";" +
    ramp
      .slice(1)
      .map(
        (c, i) =>
          "c=mix(c," +
          rgb(c) +
          ",clamp((q-" +
          stops[i] +
          ".0)/" +
          ((stops[i + 1] ?? 4) - stops[i]) +
          ".0,0.,1.));",
      )
      .join("") +
    "return c;}"
  );
}

// All surveys share east, north, up metres. The default vertical scale is 1:1.
export const common = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
uniform vec2 spans;
uniform vec2 sizes;
uniform sampler2D fine;
uniform sampler2D coreGrid;
uniform vec3 coreBox;
uniform float coreSize;
uniform sampler2D farGrid;
uniform sampler2D ridgeGrid;
uniform vec3 ridgeBox;
uniform float ridgeSize;
uniform vec3 eye;
uniform vec3 rightV;
uniform vec3 upV;
uniform vec3 dir;
uniform vec2 fit;
uniform float principal;
uniform vec3 sun;
uniform float warmth;
uniform int style;
vec2 chart(vec2 xy,float s){return xy*vec2(1.,-1.)/s+.5;}
float rangeOf(vec2 p){return max(abs(p.x),abs(p.y));}
float val(sampler2D map, vec2 p){return dot(textureLod(map,p,0.).rg,vec2(8160.,31.875))-128.;}
float blend(vec2 xy){return smoothstep(.422,.495,rangeOf(xy)/spans.x);}
float tileWeight(vec2 p){
 if(ridgeBox.z<=0.)return 0.;
 return 1.-smoothstep(.393,.492,rangeOf(p-ridgeBox.xy)/ridgeBox.z);
}
float weightCore(vec2 p){
 if(coreBox.z<=0.)return 0.;
 return 1.-smoothstep(.393,.492,rangeOf(p-coreBox.xy)/coreBox.z);
}
float ground(vec2 p){
 float k=blend(p);
 float local=0.;
 if(k<1.){
  float w=weightCore(p);
  if(w<1.)local=val(fine,chart(p,spans.x));
  if(w>0.)local=mix(local,val(coreGrid,chart(p-coreBox.xy,coreBox.z)),w);
  if(k<=0.)return local;
 }
 float a=tileWeight(p);
 float land=a<1.?val(farGrid,chart(p,spans.y)):0.;
 if(a>0.)land=mix(land,val(ridgeGrid,chart(p-ridgeBox.xy,ridgeBox.z)),a);
 if(k>=1.)return land;
 return mix(local,land,k);
}
float noise(vec2 p){
 vec3 q=fract(vec3(p.xyx)*.1031);q+=dot(q,q.yzx+33.33);
 return fract((q.x+q.y)*q.z);
}
vec3 horizon(vec3 view){
 float sunward=pow(max(0.,dot(normalize(view),sun)),5.);
 if(style==2)return vec3(.24,.352,.435)+sunward*.086;
 if(style==0)return mix(vec3(.637,.777,.888),vec3(1.,.796,.603),warmth*(.54+.42*sunward));
 return mix(vec3(.788,.858,.895),vec3(1.,.829,.638),warmth*(.29+.61*sunward));
}
`;
export const screen = `#version 300 es
precision highp float;
out vec2 uv;
void main(){
 vec2 t=vec2((gl_VertexID<<1)&2,gl_VertexID&2);
 uv=t; gl_Position=vec4(t*2.-1.,0.,1.);
}`;
export const sky =
  common +
  film +
  atmosphere +
  `
uniform sampler2D winterMaterial;
in vec2 uv;
out vec4 color;
void main(){
 vec2 xy=uv*2.-1.;
 vec3 v=normalize(dir+rightV*xy.x/fit.x+upV*(xy.y-principal)/fit.y);
 float scatter=pow(max(0.,dot(v,sun)),18.);
 vec3 skyColor=style==2?vec3(.031,.084,.126):mix(vec3(.177,.393,.598),vec3(.182,.337,.528),warmth);
 vec3 result=mix(horizon(v),skyColor,smoothstep(-.038,.29,v.z));
 if(style!=2) result+=mix(vec3(.19,.16,.10),vec3(.32,.20,.13),warmth)*scatter;
 if(style==0 && v.z>.003){
   // A high, sparse cirrus veil registered to the view direction. It
   // never represents real-time cloud cover or masks the skyline.
   vec2 skyUv=mat2(.931,-.365,.365,.931)*v.xy/(v.z+.085)*vec2(.028,.107);
   float high=texture(winterMaterial,skyUv).r;
   float feathery=texture(winterMaterial,skyUv*2.05+high*.021).r;
   float skyOpacity=smoothstep(.35,.8,high*.72+feathery*.28);
   skyOpacity*=smoothstep(.003,.176,v.z)*(.125+.16*scatter);
   result=mix(result,mix(vec3(.977,.989,1.),vec3(1.,.895,.81),warmth),skyOpacity);
   float radiansFromSun=length(v-sun);
   float radius=.00467;
   float corona=.29*exp(-16.*radiansFromSun)+.15*exp(-110.*radiansFromSun);
   result+=vec3(1.,.916,.751)*corona;
   result=mix(result,vec3(1.,1.,.979),1.-smoothstep(radius-.00062,radius+.00062,radiansFromSun));
 }
 if(style==0){
  float air=airAmount(12500.*max(v.z,0.),eye.z,.32);
  result=printLight(mix(result,airLight(result,dot(v,sun),warmth),air),.4);
 }
 color=vec4(result+(noise(gl_FragCoord.xy)-.5)*.006,1.);
}`;
// Traced only on scene and light changes. Sample uphill towards the light
// over the combined surfaces, covering the near woods and the next ridge.
export const shadow =
  common +
  `
in vec2 uv;
uniform float reach;
uniform vec2 shadowOrigin;
out vec4 color;
void main(){
 vec2 here=(uv-.5)*reach*vec2(1.,-1.)+shadowOrigin;
 float h=ground(here);
 vec2 axis=normalize(sun.xy);
 float angle=sun.z/length(sun.xy);
 float block=-1.;
 float d=max(10.,reach/980.);
 for(int i=0;i<29;i++){
  vec2 p=here+axis*d;
  if(rangeOf(p)>spans.y*.499||d>12500.)break;
  block=max(block,(ground(p)-h-2.0)/d);
  d=d*1.244+1.;
 }
 color=vec4(smoothstep(angle-.04,angle+.064,block),0.,0.,1.);
}`;
// Local scene shadows follow both the selected light and the underlying
// DEM. A second, short correction handles a bank or dip below a support.
export const objectLight =
  common +
  `
uniform sampler2D shadeNear;
uniform bool casting;
uniform bool onPiste;
out vec4 pigment;
void projectModel(vec3 p,vec3 material){
 float beam=1.-textureLod(shadeNear,chart(p.xy,spans.x),0.).r;
 if (casting){
   float h=p.z-ground(p.xy);
   float slope=(ground(p.xy-sun.xy*8.)-p.z+h)/8.;
   float angle=sun.z+slope;
   float len=clamp(h/max(angle,.11),0.,65.);
   vec2 foot=p.xy-sun.xy*len;
   // One more terrain sample corrects for grade changes along the ray.
   float correction=(p.z-ground(foot)-len*sun.z)/max(.18,angle);
   foot=p.xy-sun.xy*clamp(len+clamp(correction,-11.,11.),0.,65.);
   p=vec3(foot,ground(foot)+.126);
   pigment=vec4(.038,.134,.242,.185*beam*smoothstep(.037,.18,angle));
 }else{
   pigment=vec4(material,1.);
 }
 vec3 delta=p-eye;
 float d=dot(delta,dir);
 gl_Position=vec4(dot(delta,rightV)*fit.x,dot(delta,upV)*fit.y+principal*d,onPiste?1.000009*d-1.10:1.00012*d-14.,d);
}
`;
export const modelColor = `#version 300 es
precision highp float;
in vec4 pigment;
out vec4 color;
void main(){color=pigment;}`;

// A moving eye is low enough to see individual terrain triangles. Recover
// the slope from survey neighbours at a fixed ground spacing per vertex.
// No extra per-pixel height fetches and no change to the simulation's DEM.
const rideNormal = `
 if(horizonMix<1.){
   float localStep=mix(spans.x/sizes.x,coreBox.z/coreSize,weightCore(xy));
   float remoteStep=mix(spans.y/sizes.y,ridgeBox.z/ridgeSize,tileWeight(xy));
   vec2 r=vec2(max(2.45,mix(localStep,remoteStep,blend(xy))*.88),0.);
   vec2 grad=vec2(ground(xy+r)-ground(xy-r),ground(xy+r.yx)-ground(xy-r.yx))/(2.*r.x);
   farData.xy=mix(grad,farData.xy,horizonMix);
 }
`;

export function terrainVertex(ride = false) {
  return common +
  `
layout(location=0) in vec3 block;
uniform float meshReach;
uniform float meshFloor;
uniform float stableFloor;
uniform float meshLast;
out vec3 world;
out float distanceZ;
uniform sampler2D outerGrid;
uniform float outerSpan;
uniform vec2 outerOffset;
out vec4 farData;
float distant(vec2 uv){
 return textureLod(outerGrid,uv,0.).r*2040.;
}
// Every patch is aligned to the same metre grid. Only the odd vertices
// need to join the next coarser grid. The blend is evaluated at the world
// vertex, so adjacent patches agree exactly, even while crossing a seam.
void main(){
 ivec2 ij=ivec2(gl_VertexID % ${side + 1},gl_VertexID / ${side + 1});
 vec2 xy=block.xy+vec2(ij)*block.z;
 vec2 deltaXY=xy-eye.xy;
 float radius=meshReach*block.z;
 float distanceSq=min(dot(deltaXY,deltaXY)+meshFloor*meshFloor,dot(xy,xy)+stableFloor*stableFloor);
 float merge=block.z>=meshLast?0.:smoothstep(${joinStart ** 2},4.,distanceSq/(radius*radius));
 xy-=vec2(ij & ivec2(1))*block.z*merge;
 float bound=rangeOf(xy)/spans.y;
 float horizonMix=outerSpan>0.?smoothstep(.397,.485,bound):0.;
 float elevation=horizonMix>=1.?0.:ground(xy);
 farData=vec4(0.);
 if(horizonMix>0.){
    vec2 chartUV=chart(xy,outerSpan)+outerOffset;
    float z=distant(chartUV);
    vec2 stepQ=vec2(1./float(textureSize(outerGrid,0).x),0.);
    vec2 grad=vec2(distant(chartUV+stepQ)-distant(chartUV-stepQ),
      distant(chartUV-stepQ.yx)-distant(chartUV+stepQ.yx))/(2.*outerSpan*stepQ.x);
    // Additional relief is visual only. Account for the drop of the
    // globe relative to the camera at long range. Preserve local Z.
    vec2 delta=xy-eye.xy;
    float drop=dot(delta,delta)/12742000.;
    elevation=mix(elevation,z-drop,horizonMix);
    farData=vec4(grad,horizonMix,z);
 }
${ride ? rideNormal : ""}
 world=vec3(xy,elevation);
 vec3 v=world-eye;
 float z=dot(v,dir);
 distanceZ=z;
 gl_Position=vec4(dot(v,rightV)*fit.x,dot(v,upV)*fit.y+principal*z,${ride ? "1.000009*z-1.10" : "1.00012*z-14."},z);
}`;
}
export const relief = terrainVertex();
// A planar reflection in the *surface* of each mapped lake. Trace the
// reflected eye ray against the elevation maps in survey metres. The soft
// intersection cone gets wider with distance. No full reflected scene.
export const lakes = `
uniform float opticalDetail;
vec3 lakeLight(vec3 surface,vec3 incident,vec3 sky,float sunlit){
 vec3 ray=reflect(incident,vec3(0.,0.,1.));
 float grazing=clamp(ray.z,0.,1.);
 float visibility=1.;
 vec3 mirror=vec3(0.);
 if(opticalDetail>0. && grazing<.72){
  float span=33.;
  for(int i=0;i<8;i++){
   vec3 hit=surface+ray*span;
   if(rangeOf(hit.xy)>.49*spans.y || visibility<.025)break;
   float rise=ground(hit.xy)-hit.z;
   float block=smoothstep(0.,2.1+span*.038,rise);
   vec3 bank=mix(vec3(.077,.135,.172),vec3(.42,.52,.6),smoothstep(640.,1500.,hit.z));
   mirror+=bank*visibility*block;
   visibility*=1.-block;
   span*=2.04;
  }
 }
 float f=.024+.94*fifth(1.-grazing);
 vec3 body=vec3(.039,.153,.217)+sunlit*vec3(.072,.104,.132);
 vec3 gloss=directLight(vec3(0.),vec3(0.,0.,1.),-incident,sun,.27,0.,.021);
 return mix(body,mirror+sky*visibility,.13+.75*f)+sunlit*min(gloss,.29);
}
`;
export const paint =
  common +
  material +
  film +
  atmosphere +
  powderLight +
  lakes +
  `
in vec3 world;
in float distanceZ;
in vec4 farData;
uniform float outerSpan;
out vec4 color;
uniform sampler2D tree;
uniform sampler2D woods;
uniform sampler2D photoDetail;
uniform sampler2D winterMaterial;
uniform vec3 photoBox;
uniform sampler2D ridgeImage;
uniform float ridgeCanopy;
uniform int field;
uniform float alpha;
uniform float threshold;
uniform float plane;
uniform bool freezing;
uniform vec3 snowfall;
uniform vec3 stations;
${palette("grade")}
${palette("snow")}
${palette("aspect")}
float fractionAt(float a,float b,float v){return clamp((v-a)/max(1.,b-a),0.,1.);}
uniform sampler2D ridgeShade;
uniform sampler2D canopy;
uniform float canopySize;
uniform float groveRadius;
uniform vec2 woodNear;
uniform vec2 woodFar;
uniform sampler2D lanes;
uniform sampler2D shadeNear;
uniform sampler2D shadeFar;
uniform sampler2D wasNear;
uniform sampler2D wasFar;
uniform vec2 heights;
uniform vec3 showPath;
uniform vec3 pathBox;
uniform float forestShift;
uniform float focus;
uniform float shadowMix;
uniform float lineSpacing;
uniform float terrainDistance;
uniform float focalPixels;
uniform float modeContours;
uniform float sea;
float contour(float f,float thickness){
 float k=max(.0001,fwidth(f));
 float d=abs(fract(f+.5)-.5)/k;
 return (1.-smoothstep(.00,thickness,d))*(1.-smoothstep(.28,.76,k));
}
vec2 deriv(sampler2D atlas,vec2 uv,float delta,float s){
 vec2 x=vec2(delta,0.),y=x.yx;
 return vec2(val(atlas,uv+x)-val(atlas,uv-x),val(atlas,uv-y)-val(atlas,uv+y))/(2.*s*delta);
}
vec2 gradient(vec2 a,vec2 b,float stepM,float k,float weight,vec2 patchUv){
 float q=max(1./sizes.x,stepM/spans.x);
 float r=max(1./sizes.y,stepM/spans.y);
 vec2 grade=vec2(0.);
 if(k<1.){
  vec2 p=(a-.5)*vec2(1.,-1.)*spans.x;
  float w=weightCore(p);
  if(w<1.)grade=deriv(fine,a,q,spans.x);
  if(w>0.)grade=mix(grade,deriv(coreGrid,chart(p-coreBox.xy,coreBox.z),max(1./coreSize,stepM/coreBox.z),coreBox.z),w);
  if(k<=0.)return grade;
 }
 vec2 base=weight<1.?deriv(farGrid,b,r,spans.y):vec2(0.);
 if(weight>0.)base=mix(base,deriv(ridgeGrid,patchUv,max(1./ridgeSize,stepM/ridgeBox.z),ridgeBox.z),weight);
 if(k>=1.)return base;
 return mix(grade,base,k);
}
void main(){
 vec2 pos=world.xy;
 vec3 v=normalize(world-eye);
 vec3 distantColor=vec3(0.);
 if(farData.z>.0){
  float d=length(pos-eye.xy);
  vec3 n=normalize(vec3(-farData.xy,1.));
  float key=clamp(dot(sun,n)-.54*sun.z,-.49,.65);
  float high=smoothstep(840.,1550.,farData.w);
  vec3 base=style==2?vec3(.095,.178,.25):vec3(.101,.204,.296);
  base+=key*vec3(.38,.396,.391)+high*vec3(.102,.122,.155);
  base=mix(base,vec3(.146,.293,.493),.35);
  float air=1.-exp(-d/(style==0?77500.:63500.));
  if(style==0){
   // Use the surveyed rock faces in the skyline rather than a uniform
   // mountain tint. Soften only where successive ranges overlap in air.
   base+=vec3(.171,.183,.202)*key+vec3(.14,.142,.144)*high*max(0.,key);
   base=mix(base,vec3(.405,.582,.802),.14*(1.-high));
  }
  float fade=max(air,smoothstep(.383,.498,rangeOf(pos)/max(outerSpan,1.)));
  distantColor=mix(base,horizon(v),fade);
  if(style==0){
   distantColor=printLight(mix(base,airLight(horizon(v),dot(v,sun),warmth),fade),.28);
  }
  distantColor+=(noise(gl_FragCoord.xy)-.5)*.006;
  if(farData.z>=.9999){
   color=vec4(distantColor,1.);
   return;
  }
 }
 vec2 local=chart(pos,spans.x),farUv=chart(pos,spans.y);
 float k=blend(pos);
 float patchMix=tileWeight(pos);
 vec2 patchUv=chart(pos-ridgeBox.xy,max(ridgeBox.z,1.));
 float h=ground(pos);
 // Choose a physical footprint, independent of the backing-buffer scale.
 // Derivatives of world.xy are unbounded right on a skyline. A change of
 // one pixel there must not smear the entire face or change its lighting.
 float rangeM=length(world-eye);
 float lod=clamp(rangeM/focalPixels,.1,70.);
 float space=clamp(mix(spans.x/sizes.x,coreBox.z/coreSize,weightCore(pos)*(1.-k))*1.1,1.,18.);
 float sampleM=mix(space,mix(spans.y/sizes.y,ridgeBox.z/ridgeSize,patchMix),k);
 vec2 fineSlope=gradient(local,farUv,max(lod,space),k,patchMix,patchUv);
 vec2 terrain=gradient(local,farUv,max(lod*1.4,space*4.1),k,patchMix,patchUv);
 vec2 slope=mix(fineSlope,terrain,.28);
 vec3 n=normalize(vec3(-slope,1.));
 float exposure=dot(n,sun);
 vec2 toward=normalize(sun.xy);
 // Opposing shoulders, gullies and highlights are tied to the same
 // samples in every frame, including while dragging and on release.
 float radius=clamp(max(sampleM*4.,lod*8.),24.,222.);
 vec2 big=gradient(local,farUv,max(71.,radius*1.3),k,patchMix,patchUv);
 float crests=clamp(dot(big-fineSlope,toward),-.36,.36);
 vec2 delta=vec2(radius,0.);
 float neighbors=ground(pos+delta)+ground(pos-delta)+ground(pos+delta.yx)+ground(pos-delta.yx);
 float landform=clamp((4.*h-neighbors)/radius,-.64,.56);
 float outer=mix(texture(shadeFar,farUv).r,texture(ridgeShade,patchUv).r,patchMix);
 float shade=mix(texture(shadeNear,local).r,outer,k);
 if(shadowMix<1.){
  float old=mix(texture(wasFar,farUv).r,texture(ridgeShade,patchUv).r,patchMix);
  shade=mix(mix(texture(wasNear,local).r,old,k),shade,shadowMix);
 }
 float sunlit=(1.-shade)*smoothstep(-.055,.13,exposure);
 float level=clamp((h-heights.x)/max(80.,heights.y-heights.x),.0,1.);
 float alt=clamp((h-200.)/1350.,.0,1.);
 float facingLight=clamp(exposure*.89+.08+crests*.38,.0,1.);
 // At trail scale use the interpolated mesh elevation. It avoids contour
 // shimmer from the low bits of filtered RG8 samples on mobile GPUs.
 float isoline=mix(world.z,h,smoothstep(220.,750.,terrainDistance))/lineSpacing;
 float detail=1.-smoothstep(120.,920.,terrainDistance);
 float fineEdge=contour(isoline,1.05+detail*.32),major=contour(isoline/5.,1.49+detail*.42);
 float ridge=contour(isoline/10.,1.45);
 // Registered archival imagery. A single optical zoom patch can sharpen
 // the selected ski area without touching the survey or the snow forecast.
 vec3 outerTex=texture(woods,farUv).rgb;
 vec3 outerAvg=texture(woods,farUv,2.).rgb;
 if(ridgeBox.z>0.&&ridgeCanopy==0.){
  outerTex=mix(outerTex,texture(ridgeImage,patchUv).rgb,patchMix);
  outerAvg=mix(outerAvg,texture(ridgeImage,patchUv,2.).rgb,patchMix);
 }
 vec3 tex=mix(texture(tree,local).rgb,outerTex,k);
 vec3 avg=mix(texture(tree,local,2.6).rgb,outerAvg,k);
 if(photoBox.z>0.&&k<1.){
  vec2 relative=(pos-photoBox.xy)/photoBox.z;
  float amt=(1.-k)*(1.-smoothstep(.379,.498,rangeOf(relative)));
  vec2 dUV=relative*vec2(1.,-1.)+.5;
  vec3 hi=texture(photoDetail,dUV).rgb;
  tex=mix(tex,hi,amt);
  avg=mix(avg,texture(photoDetail,dUV,2.6).rgb,amt);
 }
 float lum=dot(tex,vec3(.26,.62,.12));
 float avgLum=dot(avg,vec3(.26,.62,.12));
 float micro=clamp(lum-avgLum,-.25,.25);
 float water=(1.-smoothstep(.104,.21,avgLum))*(1.-smoothstep(.015,.09,length(terrain)))*smoothstep(-.014,.028,tex.b-tex.r);
 vec3 tint=mix(vec3(1.,.982,.933),vec3(1.,.70,.437),warmth);
 vec2 pisteUV=chart(pos-pathBox.xy,pathBox.z);
 vec4 skiMap=texture(lanes,pisteUV);
 vec3 glyph=skiMap.rgb*(1.-step(.5,rangeOf(pisteUV-.5)));
 vec3 c;
 if(style==0){
  // The winter materials are an illustration. The registered vegetation
  // field, archive imagery and trail geometry determine where they occur.
  float correction=mix(forestShift,.024,k);
  float opticalOpen=smoothstep(.327,.55,mix(lum,avgLum,.46)-correction);
  float measured=canopySize>0.?1.-k:0.;
  vec2 standUv=local*woodNear;
  float heightM=texture(canopy,standUv).r*51.-6.;
  // The high ridges support very short, patchy woodland. Keep its
  // measured extent instead of imposing a uniform elevation cut-off.
  float dwarf=smoothstep(780.,1240.,h);
  float crown=smoothstep(mix(1.42,.58,dwarf),mix(4.42,2.99,dwarf),heightM);
  vec2 outerUv=vec2(0.,woodNear.y)+farUv*woodFar;
  float regional=texture(canopy,outerUv).r*51.-6.;
  // Same constrained GPU slot as a visited peak. On home ground this is
  // a registered canopy field, not a photograph. Hold its sampling radius
  // in world metres so a buffer resize doesn't melt the lee face.
  float basin=ridgeCanopy*patchMix;
  float patchLod=max(0.,log2(max(.01,lod*ridgeSize/max(1.,ridgeBox.z))));
  if(basin>0.)regional=mix(regional,textureLod(ridgeImage,patchUv,patchLod).r*51.-6.,basin);
  float spread=min(7.,max(2.5,spans.x/max(1.,canopySize)));
  vec2 ray=toward*vec2(1.,-1.)*spread/spans.x*woodNear;
  float source=texture(canopy,standUv+ray).r*51.-6.;
  float below=texture(canopy,standUv-ray).r*51.-6.;
  float relief=clamp((below-source)/(spread*1.65),-1.,1.)*measured;
  float occlusion=measured*smoothstep(1.4,7.6,source-heightM-spread*sun.z);
  float peak=smoothstep(1160.,1520.,h);
  float wild=mix(1.-opticalOpen,0.,peak);
  if(woodFar.y>0.||basin>0.){
    float distanceCover=smoothstep(mix(1.3,.5,dwarf),mix(5.1,3.,dwarf),regional);
    // Where the regional canopy has coarse blocks of stunted trees,
    // soften only the high transition using its own wider footprint.
    // Retain dense stands, waterways and the surveyed piste boundaries.
    float highEdge=dwarf*(1.-smoothstep(3.,10.,regional))*(1.-basin);
    float standM=textureLod(canopy,outerUv,1.85).r*51.-6.;
    float edge=smoothstep(.65,5.7,standM);
    float coverBase=mix(1.-opticalOpen,0.,smoothstep(1100.,1510.,h));
    float weight=woodFar.y>0.?1.:basin;
    wild=mix(wild,mix(distanceCover,mix(edge,coverBase,.58),highEdge*.9),.94*weight);
  }
  // Apparent crown displacement as the individual branches recede.
  // Sample the sight line instead of raising the bare-earth survey.
  float stand=smoothstep(112.,340.,distanceZ)*measured;
  vec2 offset=vec2(-v.x,v.y)/spans.x/max(.47,-v.z);
  vec2 sampleAt=local+offset*clamp(heightM*.81,4.,16.);
  float crownM=texture(canopy,sampleAt*woodNear).r*51.-6.;
  // Restore small clearings where the low-contrast canopy edge and
  // fine aerial photograph agree. Never cut through measured tall trees.
  float edgeTrees=smoothstep(.58,4.1,heightM)*(1.-smoothstep(6.,10.,heightM));
  crown=clamp(crown-edgeTrees*clamp(micro*1.39+.18*opticalOpen,-.19,.37),0.,1.);
  float forest=mix(wild,crown,measured);
  forest=mix(forest,max(crown*.91,smoothstep(2.7,7.,crownM)),stand*.79);
  // A footprint can contain a tree island. The interior rings are
  // preserved in the mask. A mapped glade never receives the cut tint.
  float clearing=smoothstep(.69,.91,glyph.b);
  float guidance=smoothstep(.14,.35,glyph.b)*smoothstep(.11,.74,glyph.r);
  forest*=1.-max(clearing*.86,guidance*.53*(1.-smoothstep(6.,14.,heightM)));
  float pond=1.-smoothstep(-4.6,-1.39,heightM);
  float lake=mix(water,1.-smoothstep(-4.6,-1.39,regional),woodFar.y>0.?1.:basin);
  water=mix(lake,pond,measured)*(1.-clamp(glyph.b*3.,0.,1.));
  mat2 spin=mat2(.864,.503,-.503,.864);
  vec4 brush=texture(winterMaterial,pos/112.)-.5;
  vec4 fringe=texture(winterMaterial,spin*pos/37.)-.5;
  float small=1.-smoothstep(1360.,9800.,rangeM);
  float face=-dot(brush.gb,toward)-.76*dot(fringe.gb,spin*toward);
  float needles=(brush.r*.75+fringe.r*.52+face*.67)*small;
  float grain=(brush.r*.26+fringe.r*.58+fringe.a*.21)*small;
  float tint=clamp(.52+micro*1.89+(avgLum-correction-.32)*.64+.33*needles,.07,1.);
  float ice=smoothstep(540.,1400.,h)*.66+level*.076;
  // Larger stands stay dark while the upper forest catches rime.
  float mature=woodFar.y>0.||basin>0.?smoothstep(4.,19.,regional):.5;
  if(k>0.&&(woodFar.y>0.||basin>0.)) {
    // Compare neighboring measured crowns in the direction of the sun.
    // A broad cast picks out timbered spurs at middle distance. Leave the
    // silhouettes and all slope/height data on the elevation grid alone.
    vec2 offset=vec2(toward.x,-toward.y)*woodFar*54./spans.y;
    float first=textureLod(canopy,outerUv+offset,0.).r;
    float last=textureLod(canopy,outerUv-offset,0.).r;
    if(basin>0.){
     vec2 edge=toward*vec2(1.,-1.)*1.36/ridgeSize;
     first=mix(first,textureLod(ridgeImage,patchUv+edge,patchLod).r,basin);
     last=mix(last,textureLod(ridgeImage,patchUv-edge,patchLod).r,basin);
    }
    float variation=clamp((last-first)*3.5+(.5*(first+last)*51.-6.-regional)*.031,-.68,.68);
    relief+=k*variation*(woodFar.y>0.?1.:basin);
  }
  tint=clamp(tint+(.5-mature)*.40*k,.03,1.);
  // Keep sunlit ridges cool on their lee flank. Lower elevations catch
  // reflected sky light while the crest receives warm direct light.
  vec3 blue=vec3(.512,.662,.827)*(.81+.35*exposure+.144*crests);
  vec3 snowSun=mix(vec3(.872,.934,.988),vec3(.997,.898,.798),warmth);
  snowSun+=vec3(.141,.166,.182)*(facingLight-.52);
  vec3 piste=mix(blue,snowSun,sunlit);
  float facingEye=max(0.,dot(n,-v));
  float lightBehind=pow(max(0.,dot(v,sun)),3.)*(1.-shade);
  piste+=snowScatter(exposure,facingEye,.31+.13*grain,lightBehind)*(.85-.48*sunlit);
  piste+=vec3(.056,.043,.018)*(1.-sunlit)*smoothstep(-.6,.08,exposure);
  piste+=crests*.20+.069*micro+(.019*grain+.023*needles);
  // Catch grazing light on the snow. World-space grain stays in place
  // as the viewer turns. Keep photographed edges visible in the shade.
  if(terrainDistance<980.){
   float closeSnow=(1.-smoothstep(58.,330.,distanceZ))*(1.-smoothstep(610.,980.,terrainDistance));
   vec2 drift=pos*vec2(.017,.061)+.003*brush.r;
   vec4 driftMap=texture(winterMaterial,drift);
   vec3 flake=normalize(n+vec3((driftMap.gb-.5)*vec2(.028,.081),0.));
   vec3 glint=directLight(vec3(0.),flake,-v,sun,.36+.18*driftMap.r,0.,.033);
   piste+=closeSnow*((driftMap.r-.5)*.047+sunlit*(min(glint,.145)+.061*(driftMap.a-.35)-.058*dot(driftMap.gb-.5,toward)));
  }
  // Cool shade at measured tree lines. The snow texture is illustrative.
  // It never widens a glade or changes the height/forecast samplers.
  float margin=smoothstep(.38,3.4,max(source,below))*(1.-smoothstep(1.,4.4,heightM))*measured;
  piste-=margin*vec3(.084,.056,.031)*(.8+.2*sunlit);
  vec3 shadeWood=mix(vec3(.026,.071,.101),vec3(.154,.253,.336),tint);
  shadeWood+=vec3(.095,.124,.146)*ice;
  vec3 sunWood=mix(vec3(.104,.212,.232),vec3(.367,.49,.47),tint);
  sunWood+=ice*vec3(.163,.159,.177);
  sunWood*=mix(vec3(1.),vec3(1.16,.98,.837),warmth);
  vec3 timber=mix(shadeWood*(.94+.43*exposure),sunWood*(.73+.53*facingLight),sunlit);
  float groveShade=clamp((crownM-heightM)/4.,-1.,1.);
  float shape=(.12+.16*stand)*needles+.034*grain+.047*stand*groveShade;
  timber+=vec3(.88,.964,1.)*(.31*micro+.253*crests+.114*relief+shape);
  // Reflect sky in sheltered ravines, warm ridges facing the sun.
  float ridgeLight=clamp(exposure-sun.z*.73,-.45,.62);
  timber+=vec3(.132,.118,.09)*ridgeLight + (.022+.041*ice)*vec3(.67,.86,1.)*(1.-sunlit);
  // Beyond the last individually modelled branches the ground should
  // still read as lit canopy. Texture gradients suppress subpixel shimmer.
  vec2 topUv=pos/212.+spin*pos/1857.;
  vec2 rayUv=toward*.0118;
  float crownLod=max(0.,log2(1.13*lod/max(.48,abs(dot(n,v)))));
  float trees=textureLod(winterMaterial,topUv,crownLod).a;
  float obscured=textureLod(winterMaterial,topUv+rayUv,crownLod).a;
  float microShade=trees-obscured;
  float sunTip=trees-.303;
  float clarity=(1.-smoothstep(2.8,12.,lod))*smoothstep(126.,450.,rangeM);
  timber+=clarity*vec3(.94,.995,1.)*((.11+.112*sunlit)*sunTip+(.089+.064*sunlit)*microShade);
  timber*=1.-.18*stand;
  timber+=vec3(.041,.056,.07)*dwarf*(1.-smoothstep(2.,9.,heightM))*measured;
  float crag=smoothstep(.44,1.08,length(fineSlope)+micro*.89+.25*brush.r);
  float exposed=clamp(crag+.63*peak*(1.-opticalOpen),0.,1.)*(1.-max(guidance,clearing));
  vec3 stone=mix(vec3(.148,.237,.323),vec3(.546,.57,.598)+warmth*vec3(.115,.032,-.06),sunlit);
  stone+=vec3(.134*exposure+.195*crests+.73*micro+needles*.152+grain*.063);
  // Catch snow on the gentler shelves of the measured steep faces,
  // preserving the harder, darker wind-scoured outcrops around them.
  float shelf=1.-smoothstep(.48,.83,length(fineSlope)+.22*grain-.23*crests);
  stone=mix(stone*.904,piste,.39*shelf);
  // In the volume occupied by actual tree geometry, render shaded snow
  // on the ground between trunks. At larger scale the crown material takes
  // over again. Glades retain their canopy and are never widened into pistes.
  if(groveRadius>0.) {
    float under=(1.-smoothstep(groveRadius*.48,groveRadius*1.39,distanceZ))*measured;
    under*=1.-smoothstep(.39,.481,rangeOf(pos)/spans.x);
    vec3 groundSnow=piste*vec3(.58,.68,.794)+vec3(.048,.085,.108);
    groundSnow*=.84+.113*brush.r+.069*needles-.113*occlusion;
    timber=mix(timber,groundSnow,under*.92);
  }
  c=mix(mix(piste,stone,exposed),timber,forest);
  // Keep the relief legible beyond the individual tree models. Use the
  // measured slope, curvature and tree line for snow loading and the
  // existing tiling material for the finer, illustrative marks. Filtering
  // follows subject distance and incidence, never a screen-space grid.
  float hills=smoothstep(1260.,4900.,rangeM);
  if(hills>0.){
   float area=lod/max(.46,abs(dot(n,v)));
   vec2 knot=pos/453.+vec2(.00036,-.00069)*h;
   vec4 stands=textureLod(winterMaterial,knot,max(0.,log2(area*.39)))-.5;
   vec4 spurs=textureLod(winterMaterial,spin*pos/1103.+vec2(.0,h*.00086),
                         max(.0,log2(area*.18)))-.5;
   float speckle=stands.r*.71+spurs.r+.13*dot(spurs.gb,toward);
   float crest=clamp(landform*.74+crests*.68,-.35,.44);
   float crownIce=smoothstep(742.,1530.,h+174.*crest+130.*speckle);
   float fold=dot(fineSlope-big,normalize(slope+vec2(.001,.0)));
   float facet=smoothstep(-.09,.32,crest-.73*fold+.20*speckle);
   float rock=smoothstep(.38,.86,length(fineSlope)+.13*speckle);
   float rime=clamp((1.-forest)*.31+rock*.35+.52*crownIce,0.,1.);
   vec3 frost=mix(vec3(.542,.719,.906),vec3(.995,.941,.864),sunlit);
   frost+=.20*exposure+.16*crest+.12*speckle;
   vec3 flank=mix(c,frost,(.13+.36*facet)*rime);
   // Lift snow-loaded shoulders out of shadow and retain the dark
   // drainage cuts without distorting the surveyed silhouette.
   float roughness=.188*crest+.132*speckle+.15*(stands.a+.17)*forest;
   roughness+=k*(.072*relief+.055*clamp(-fold,-.4,.4));
   flank+=vec3(.82,.921,1.)*(roughness+.018);
   c=mix(c,flank,hills*(1.-max(clearing,guidance)));
  }
  c*=1.-(.055+.146*sunlit)*occlusion;
  // Restrict roads to mapped sections, yielding to ski paths. The
  // weather forecast cannot tell us whether a road is currently plowed.
  float road=(1.-skiMap.a)*(1.-smoothstep(.446,.498,rangeOf(pisteUV-.5)));
  road*=1.-smoothstep(.08,.45,max(glyph.r,glyph.b));
  vec3 roadbed=mix(vec3(.179,.269,.36),vec3(.449,.482,.493),sunlit)+.073*micro+.024*grain;
  c=mix(c,roadbed,.923*smoothstep(.11,.83,road));
  if(water>.015)c=mix(c,lakeLight(vec3(pos,h),v,horizon(v),sunlit),water);
 }else if(style==1){
  vec3 land=clamp((tex-.32)*1.24+.29,0.,1.);
  land*=vec3(.825,1.,.978);
  c=(land*.64+vec3(.007,.042,.058)+crests*.16)*(1.+.15*exposure);
  c+=(.23+facingLight*.55)*sunlit*tint*(land+.033);
  c=mix(c,vec3(.037,.157,.209)+tex*.4,water);
 }else{
  vec3 deep=vec3(.012,.052,.09);
  vec3 low=vec3(.067,.188,.226);
  vec3 high=vec3(.68,.841,.884);
  float r=clamp(.28*alt+.53*level+.19*exposure+.16*crests,.0,1.);
  vec3 top=mix(mix(deep,low,smoothstep(0.,.55,r)),high,smoothstep(.34,.99,r));
  c=top*(.48+.44*exposure+.46*sunlit)+vec3(.008,.019,.036)+crests*.21;
  c=mix(c,vec3(.014,.078,.123),water);
 }
 c+=vec3(.17,.18,.176)*landform;
 // Preserve north-facing drainage and trail cuts even in deep shade.
 vec3 fill=style==2?vec3(.052,.118,.158):vec3(.032,.062,.083);
 c+=detail*(1.-sunlit)*fill*(1.-smoothstep(.075,.40,c.g));
 if(style==2)c=max(c,vec3(.017,.051,.091));
 if(style==0)c=printLight(c,.36);
 // The snow estimate uses the three forecast stations for this resort only.
 // Do not extrapolate onto adjacent ridges, or turn missing values into zero.
 if(field==1&&min(min(snowfall.x,snowfall.y),snowfall.z)>=0.){
  float q=mix(snowfall.z,snowfall.y,fractionAt(stations.z,stations.y,h));
  q=mix(q,snowfall.x,fractionAt(stations.y,stations.x,h));
  float strength=alpha*(1.-smoothstep(.32,.47,rangeOf(local-.5)));
  if(q>=max(.025,threshold))c=mix(c,snowPalette(q)*(.67+.33*sunlit),.72*strength);
 }else if(field==2||field==3){
  float grade=degrees(atan(length(terrain)));
  if(field==2&&grade>=threshold)c=mix(c,gradePalette(grade)*(.75+.25*sunlit),.74*alpha);
  if(field==3&&grade>.1){
   float bearing=mod(atan(-terrain.x,-terrain.y)/1.57079633+4.,4.);
   c=mix(c,aspectPalette(bearing)*(.68+.32*sunlit),.72*alpha*smoothstep(1.,7.,grade));
  }
 }
 float ins=style==2?1.:modeContours;
 vec3 ink=mix(vec3(.52,.85,.925),vec3(.025,.113,.147),smoothstep(.2,.51,c.r));
 float lines=min(1.,fineEdge*(.27+detail*.20)+major*.45+ridge*.21);
 c=mix(c,ink,lines*ins*(style==2?.92:.49));
 if(style==2){
  float extent=abs(h-focus);
  float halo=1.-smoothstep(0.,32.,extent);
  c+=vec3(.011,.118,.126)*halo;
 }
 if(plane>=0.&&rangeOf(local-.5)<.46){
  float seam=abs(h-plane)/max(.45,fwidth(h));
  vec3 reference=freezing?vec3(.66,.79,1.):vec3(.23,.93,.95);
  c=mix(c,reference,.94*(1.-smoothstep(.25,1.8,seam)));
 }
 if(focus>0.&&rangeOf(pos)<spans.y*.435){
  float strip=abs(h-focus)/max(.18,fwidth(h));
  c=mix(c,vec3(1.,.63,.274),1.-smoothstep(.2,2.,strip));
  c+=vec3(.26,.103,.04)*(1.-smoothstep(.2,10.,strip));
 }
 float widthFade=1.-smoothstep(spans.x*.67,spans.x*1.85,distanceZ);
 // At run level show the photographed clearing under a fine route line.
 widthFade*=(.32+.68*smoothstep(.012,.17,distanceZ/spans.x))*(1.-.83*detail);
 float alpha=showPath.x*widthFade*(showPath.z>.5?.14:1.);
 float edge=clamp(glyph.b*1.16,0.,1.);
 float run=clamp(glyph.r*1.14,.0,1.);
 float cable=clamp(glyph.g*1.04,.0,1.)*showPath.y*widthFade;
 if(style==0){
  // Pistes reflect light in the same way as open snow. Only the
  // highlighted path is drawn as a high-contrast line.
  vec3 piste=mix(vec3(.536,.713,.852),vec3(.968,.968,.965),sunlit);
  piste+=.115*exposure+crests*.18;
  c=mix(c,piste,alpha*(edge*.13+run*.44));
  cable*=.21+.79*smoothstep(270.,870.,distanceZ);
  c=mix(c,vec3(.015,.069,.111),cable*.45);
  c=mix(c,vec3(1.,.679,.294),cable*.82);
 }else{
  c=mix(c,vec3(.016,.047,.074),edge*alpha*.59);
  c=mix(c,style==2?vec3(.885,.974,1.):vec3(.944,.977,.934),run*alpha*(style==2?.88:.76));
  c=mix(c,vec3(1.,.662,.292),cable*.96);
 }
 // Preserve the far survey's structure. Only the outermost edge of the
 // regional chart fades all the way into the sky.
 float farDist=max(0.,rangeM-terrainDistance*.84);
 float fog=1.-exp(-farDist/spans.y*(2.48+2.2*(1.-alt)));
 if(style==0){
  float q=farDist/spans.y;
  float valley=1.-smoothstep(170.,940.,h);
  float air=airAmount(world.z-eye.z,eye.z,q*(1.58+1.23*valley));
  c=mix(c,vec3(.215,.425,.681),.55*air);
  c*=mix(vec3(1.),vec3(.712,.865,1.05),smoothstep(.011,.27,q)*.81);
  fog=air*.48;
 }
 if(outerSpan<=0.)fog=max(fog,smoothstep(.405,.495,rangeOf(pos)/spans.y));
 vec3 fogColor=horizon(v);
 if(style==0)fogColor=airLight(fogColor,dot(v,sun),warmth);
 c=mix(c,fogColor,min(1.,fog));
 c+=vec3(noise(gl_FragCoord.xy)-.5)*.008;
 color=vec4(mix(c,distantColor,farData.z),1.);
}`;
// At close range the resort-wide trail texture would turn into wide, soft
// brush strokes. Drape mapped centerlines over the same mesh in screen pixels.
// A pair of endpoints is shared across the four corners of each line segment.
export const pathVertex =
  common +
  `
layout(location=0) in vec4 ends;
layout(location=1) in float kind;
uniform vec2 viewport;
uniform vec3 showPath;
uniform float terrainDistance;
out vec2 coord;
flat out float lengthPx;
flat out vec3 pen;
vec3 projectPoint(vec2 at) {
 vec3 v=vec3(at,ground(at))-eye;
 float z=dot(v,dir);
 return vec3(vec2(dot(v,rightV)*fit.x,dot(v,upV)*fit.y)/max(7.,z)+vec2(0.,principal),z);
}
void main(){
 float lift=min(kind,1.);
 float enabled=mix(showPath.x*(1.-showPath.z*.86),showPath.y,lift);
 float fade=1.-smoothstep(240.,990.,terrainDistance);
 gl_Position=vec4(-2.,-2.,0.,1.);
 if(enabled==0.||min(distance(ends.xy,eye.xy),distance(ends.zw,eye.xy))>terrainDistance*3.6+98.)return;
 vec3 a=projectPoint(ends.xy),b=projectPoint(ends.zw);
 float depth=min(a.z,b.z);
 if(depth<7.||depth>terrainDistance*3.5+35.)return;
 // Replace only verified aerial lines with hardware at inspection scale.
 if(kind>1.5&&style==0){
   enabled*=smoothstep(560.,940.,max(depth,terrainDistance));
   if(enabled<.01)return;
 }
 vec2 delta=(b.xy-a.xy)*.5*viewport;
 lengthPx=length(delta);
 if(lengthPx<.015)return;
 vec2 along=delta/lengthPx;
 vec2 across=vec2(-along.y,along.x);
 float end=float(gl_VertexID>>1);
 vec3 here=mix(a,b,end);
 float radius=mix(2.1,1.8,lift);
 vec2 edge=(vec2(end,gl_VertexID&1)*2.-1.)*radius;
 vec2 pos=here.xy+2.*(along*edge.x+across*edge.y)/viewport;
 // Small depth bias leaves the line on the ground and hides it behind ridges.
 float z=here.z;
 gl_Position=vec4(pos*z,1.00012*z-14.-14.*min(.17,1.15/z),z);
 coord=(vec2(end*lengthPx,0.)+edge)*z;
 pen=vec3(lift,fade*enabled*(1.-smoothstep(terrainDistance*1.5,terrainDistance*3.5+35.,depth)),radius);
}`;
export const pathFragment = `#version 300 es
precision highp float;
in vec2 coord;
flat in float lengthPx;
flat in vec3 pen;
uniform int stroke;
out vec4 color;
void main(){
 vec2 p=coord*gl_FragCoord.w;
 float r=length(vec2(p.x-clamp(p.x,0.,lengthPx),p.y));
 vec3 tint=mix(vec3(.945,.979,1.),vec3(1.,.658,.293),pen.x);
 // Draw casings before the cores of every segment. At bends a rounded
 // end-cap can no longer punch a black tick through the next segment.
 float mask=stroke==0 ? 1.-smoothstep(pen.z-1.12,pen.z,r) : 1.-smoothstep(.29,1.02,r);
 vec3 ink=stroke==0?vec3(.019,.085,.143):tint;
 color=vec4(ink,mask*pen.y*(stroke==0?.55:.92));
}`;
