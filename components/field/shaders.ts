import { atmosphere, film, material, powderLight } from "./optics.mjs";

// Regional Mercator and local metre-space passes share an elevation sampler and isoline antialiasing.
export const screenVertex = `#version 300 es
 precision highp float;
 out vec2 uv;
 void main(){
  vec2 p=vec2(float((gl_VertexID<<1)&2),float(gl_VertexID&2));
  gl_Position=vec4(p*2.-1.,0,1);
  uv=vec2(p.x,1.-p.y);
 }`;
export const shared = `precision highp float;
 precision highp sampler2D;
 in vec2 uv;
 out vec4 frag;
 uniform sampler2D dem;
 uniform vec2 pixel;
 uniform bool lines;
 uniform int channel;
 uniform vec3 palette[6];
 uniform float breaks[6];
 float edge(float v,float size){
   float q=abs(fract(v+0.5)-0.5);
   float w=max(.00001,fwidth(v));
   return (1.-smoothstep(0.,w*size,q))*(1.-smoothstep(.42,.95,w));
 }
 vec3 ramp(float v){
  vec3 color=palette[0];
  for(int i=1;i<6;i++){
   float b=breaks[i];
   float feather=(b-breaks[i-1])*.12;
   float k=channel==9 || channel==10 ? smoothstep(breaks[i-1],b,v) : smoothstep(b-feather,b+feather,v);
   color=mix(color,palette[i],k);
  }
  return color;
 }
 float heightAt(vec2 p){return texture(dem,p).r;}
 float grain(vec2 p){
  vec3 q=fract(vec3(p.xyx)*.0931);q+=dot(q,q.yzx+33.33);
  return fract((q.x+q.y)*q.z)-.5;
 }
 `;
export const regional =
  `#version 300 es
 ` +
  shared +
  film +
  `
 uniform vec4 bounds;
 uniform vec4 geoRect;
 uniform float cut;
 uniform bool details;
 uniform vec4 detailRect;
 uniform sampler2D detail;
 uniform sampler2D lightField;
 uniform bool hasLight;
 vec2 gradient(vec2 q,vec2 tap) {
  return vec2(texture(detail,q+vec2(tap.x,0)).r-texture(detail,q-vec2(tap.x,0)).r,
              texture(detail,q+vec2(0,tap.y)).r-texture(detail,q-vec2(0,tap.y)).r);
 }
 uniform vec4 viewport;
 uniform sampler2D levels;
 uniform float opacity;
 // A masked grid node is not a dry cell or a flat sea. Use the
 // contribution of covered neighbours only and ease out at the boundary.
 float fieldAt(vec2 p,vec2 size,out float support){
  vec2 cell=clamp(p*(size-1.),vec2(0.),size-1.);
  ivec2 lo=ivec2(floor(cell)),hi=min(lo+1,ivec2(size)-1);
  vec4 v=vec4(texelFetch(levels,lo,0).r, texelFetch(levels,ivec2(hi.x,lo.y),0).r,
              texelFetch(levels,ivec2(lo.x,hi.y),0).r, texelFetch(levels,hi,0).r);
  vec2 k=fract(cell);
  vec4 w=vec4(1.-k.x,k.x,1.-k.x,k.x)*vec4(1.-k.y,1.-k.y,k.y,k.y)*step(vec4(-9999.),v);
  support=dot(w,vec4(1.));
  return support>.00001 ? dot(w,v)/support : -10000.;
 }
 vec2 difference(vec2 p,vec2 tap){
  return vec2(heightAt(p+vec2(tap.x,0))-heightAt(p-vec2(tap.x,0)),
              heightAt(p+vec2(0,tap.y))-heightAt(p-vec2(0,tap.y)));
 }
 void main(){
  vec2 geo=viewport.xy+(uv-.5)*viewport.zw;
  vec2 p=(geo-bounds.xy)/(bounds.zw-bounds.xy);
  float lat=degrees(atan(sinh(-radians(geo.y))));
  vec2 sampleAt=(vec2(geo.x,lat)-geoRect.xy)/geoRect.zw;
  vec2 size=vec2(textureSize(levels,0));
  vec2 weather=(sampleAt*(size-1.)+.5)/size;
  vec2 q=(geo-detailRect.xy)/detailRect.zw;
  bool zoom=details && min(q.x,q.y)>0. && max(q.x,q.y)<1.;
  vec2 stepSize=1./vec2(textureSize(detail,0));
  float h=zoom?texture(detail,q).r:heightAt(p);
  vec2 fine=zoom?gradient(q,stepSize):difference(p,pixel);
  vec2 broad=zoom?gradient(q,stepSize*3.6):difference(p,pixel*3.6);
  float metres=111320.*cos(radians(lat))*(zoom?stepSize.x*detailRect.z:pixel.x*(bounds.z-bounds.x));
  // Shade in geographic space. The light field is prefiltered at regional
  // scales. Close views take all their gradients from the local survey.
  vec2 slope=(fine+.24*broad)/max(48.,metres*.72);
  float directional=dot(normalize(vec3(-slope,1)),normalize(vec3(-.72,-.55,.44)));
  float nearLight=clamp((directional-.44)*1.53,-.95,.82);
  float regionalLight=hasLight?(texture(lightField,p).r-.502)*2.06:nearLight;
  float shade=mix(nearLight,regionalLight,zoom?0.:.78);
  float height=sqrt(clamp(h/1520.,0.,1.));
  float sea=1.-smoothstep(-.6,.6,h);
  float line=edge(h/(metres<85.?50.:200.),.78);
  float indexLine=edge(h/(metres<85.?200.:500.),1.);
  float shelf=1.-smoothstep(0.,370.,-h);
  vec3 ocean=mix(vec3(.017,.045,.079),vec3(.048,.121,.175),shelf);
  ocean+=vec3(.020,.057,.076)*(1.-smoothstep(0.,75.,-h))+.039*shade;
  vec3 base=mix(vec3(.068,.100,.134),vec3(.267,.382,.467),height*height);
  base+=vec3(.14,.175,.19)*shade+vec3(.058,.046,.033)*max(0.,shade);
  base=mix(base,vec3(.68,.81,.87),smoothstep(930.,2050.,h)*.37);
  // Light the chart substrate only. Keep every model lookup, palette
  // breakpoint, place marker and contour in its own display colours.
  vec3 substrate=mix(base,ocean,sea);
  float ridge=clamp(length(broad-3.6*fine)/max(metres*6.,1.),0.,1.);
  substrate+=vec3(.025,.033,.039)*ridge*shade;
  vec3 color=printLight(substrate,.24);
  float support=1.;
  float f;
  if(channel==0||channel==1||channel==4||channel==9||channel==10) f=fieldAt(sampleAt,size,support);
  else f=texture(levels,weather).r;
  bool inside=all(greaterThanEqual(sampleAt,vec2(0))) && all(lessThanEqual(sampleAt,vec2(1)));
  if(channel==2) f=texelFetch(levels,clamp(ivec2(weather*size),ivec2(0),ivec2(size)-1),0).r;
  if(channel==8){ f=max(0.,-h);inside=true; }
  bool water=channel>=8 && channel<=10;
  float floorValue=channel<=1?.0001:channel==2?.5:0.;
  float mag=shade*mix(.38,.095,sea);
  float contour=0.;
  for(int i=1;i<6;i++){
    float d=abs(breaks[i]-f)/max(.000001,fwidth(f));
    contour=max(contour,1.-smoothstep(0.,1.1,d));
  }
  if(inside && f>=max(floorValue,cut)){
   vec3 c=ramp(f);
   float a=opacity*smoothstep(.04,.96,support);
   if(channel<=1)a*=(smoothstep(0.,.15*breaks[1],f)*.56+.44)*(1.-sea);
   if(channel==2)c=palette[clamp(int(f)-1,0,3)];
   if(water)a*=sea;
   else if(channel==4)a*=1.-sea;
   else a*=1.-sea*.40;
   // Keep shelf relief subtle under offshore values.
   color=mix(color,c*(.95+mag+height*.06),a);
   if(lines&&channel!=2)color=mix(color,vec3(.89,.96,1.),.36*contour*a);
  }
  float depthLine=edge(h/(metres<160.?10.:50.),.8);
  float shelfEdge=edge(h/200.,.98);
  if(lines){
    color+=smoothstep(12.,240.,h)*(.033*line+.061*indexLine);
    color+=sea*smoothstep(2.,22.,-h)*(.042*depthLine+.050*shelfEdge)*(water?1.:.57);
  }
  float coast=1.-smoothstep(0.,.83,abs(h)/max(fwidth(h),0.001));
  color=mix(color,vec3(.63,.82,.91),coast*(zoom?.83:.52));
  color*=1.-.18*dot(uv-.5,uv-.5);
  frag=vec4(color,1.);
 }`;

export const meshVertex = `#version 300 es
 precision highp float;
 precision highp sampler2D;
 layout(location=0) in vec2 point;
 uniform sampler2D dem;
 uniform vec2 center;
 uniform vec2 fit;
 uniform vec4 angles;
 uniform vec3 relief;
 uniform bool plane;
 uniform float altitude;
 out vec2 uv;
 out float depth;
 out float z;
 void main(){
  uv=point;
  float h=plane?altitude:texture(dem,point).r;
  z=h;
  vec2 xy=point-center;
  float x=dot(xy,angles.xy);
  float y=dot(xy,vec2(-angles.y,angles.x));
  float e=(h-relief.x)*relief.y;
  float sy=y*angles.z-e*angles.w;
  depth=y*angles.w+e*angles.z;
  gl_Position=vec4(fit*vec2(x,-sy),-.62*depth,1.-depth*relief.z);
 }`;
export const skyFrag = `#version 300 es
 precision highp float;
 in vec2 uv;
 out vec4 frag;
 void main(){
  float beam=exp(-length((uv-vec2(.42,.26))*vec2(2.,3.)));
  vec3 sky=vec3(.019,.044,.065)+beam*vec3(.115,.217,.295);
  sky+=vec3(.016,.034,.05)*smoothstep(0.,.48,uv.y);
  frag=vec4(sky,1.);
 }`;
export const meshFrag =
  `#version 300 es
 ` +
  shared +
  film +
  atmosphere +
  material +
  powderLight +
  `
 in float depth;
 in float z;
 uniform sampler2D paths;
 uniform bool coast;
 uniform bool moving;
 uniform float exaggeration;
 uniform float spacing;
 uniform float span;
 uniform vec3 anchors;
 uniform vec3 snow;
 uniform bool plane;
 uniform bool intersection;
 uniform bool showRuns;
 uniform bool showLifts;
 uniform bool section;
 uniform float altitude;
 uniform float opacity;
 uniform float cut;
 uniform vec3 light;
 uniform vec3 waterColor;
 uniform vec2 center;
 uniform vec4 angles;
 uniform vec3 relief;
 // Intersect the actual seabed-to-camera ray with sea level. Trace the
 // mirror ray in the same vertically scaled space as the shoreline.
 // No per-frame texture, offscreen map or invented wave observations.
 vec3 oceanSurface(vec3 seabed,vec3 view,float seaHeight){
  float elevation=max(.001,view.z);
  vec2 hit=uv+view.xy*(seaHeight/elevation);
  if(elevation<=.01 || max(abs(hit.x-.5),abs(hit.y-.5))>.5)return seabed;
  vec3 ray=reflect(-view,vec3(0.,0.,1.));
  float cover=0.;
  if(elevation<.78){
   float dist=.003;
   for(int i=0;i<6;i++){
    vec2 q=hit+dist*ray.xy;
    if(max(abs(q.x-.5),abs(q.y-.5))>.5)break;
    float ridge=textureLod(dem,q,0.).r*relief.y-ray.z*dist;
    cover=max(cover,smoothstep(.0,.0008+dist*.057,ridge));
    dist*=2.3;
   }
  }
  vec3 sky=mix(vec3(.272,.5,.624),vec3(.045,.095,.155),smoothstep(.02,.86,ray.z));
  vec3 reflection=mix(sky,vec3(.047,.101,.143),cover);
  float fresnel=.021+.96*fifth(1.-min(elevation,1.));
  vec3 key=directLight(vec3(0.),vec3(0.,0.,1.),view,normalize(light),.36,0.,.021);
  return mix(seabed,reflection,min(.18,fresnel))+(1.-cover)*min(key,.044);
 }
 float rampHeight(float a,float b,float x){return clamp((x-a)/max(1.,b-a),0.,1.);}
 vec2 slopeAt(vec2 p,float stepPixels){
  vec2 dx=vec2(pixel.x,0)*stepPixels;
  vec2 dy=vec2(0,pixel.y)*stepPixels;
  return vec2(heightAt(p+dx)-heightAt(p-dx),heightAt(p+dy)-heightAt(p-dy))/(2.*spacing*stepPixels);
 }
 void main(){
  float h=heightAt(uv);
  float d=distance(uv,vec2(.5));
  vec2 m=(uv-.5)*span;
  float grid=max(edge(m.x/250.,.8),edge(m.y/250.,.8));
  if(plane){
   float fade=1.-smoothstep(.29,.48,d);
   float edgeRing=1.-smoothstep(1.,4.,abs(length(m)-span*.39));
   frag=vec4(waterColor,fade*(.092+grid*.24+edgeRing*.3));return;
  }
  // Keep the full slope calculation on both analytical layers. For
  // illumination alone one intermediate gradient is enough while orbiting.
  vec2 slope=moving && channel!=6 && channel!=7
    ? slopeAt(uv,2.)
    : slopeAt(uv,1.)*.44+slopeAt(uv,2.3)*.34+slopeAt(uv,5.)*.22;
  float grade=degrees(atan(length(slope)));
  vec3 norm=normalize(vec3(-slope*(coast?clamp(exaggeration,4.,26.):2.10),1.));
  float intensity=dot(norm,light);
  vec3 toEye=normalize(vec3(center-uv+vec2(-angles.y,angles.x)*angles.w/relief.z,
                     angles.z/relief.z-(z-relief.x)*relief.y));
  float ao=0.;
  // Restore the full ambient shadow pass as soon as the camera settles.
  if(!moving)for(int i=1;i<5;i++){
   vec2 offset=float(i*i)*pixel*2.0;
   float z0=(heightAt(uv+offset)+heightAt(uv-offset)+heightAt(uv+vec2(offset.x,-offset.y))+heightAt(uv+vec2(-offset.x,offset.y)))*.25;
   ao+=clamp((z0-h)/(spacing*float(i*i)*4.),0.,1.)*.24;
  }
  float total=mix(snow.z,snow.y,rampHeight(anchors.z,anchors.y,h));
  total=mix(total,snow.x,rampHeight(anchors.y,anchors.x,h));
  float upper=coast?0.:smoothstep(anchors.z-80.,anchors.x,h);
  vec3 fresh=ramp(total);
  float ice=.49*upper+.33*smoothstep(.7,1.,intensity);
  vec3 rock=mix(vec3(.103,.157,.190),vec3(.46,.56,.61),upper);
  rock=printLight(rock,.27);
  if(!coast && channel!=6 && channel!=7)
    rock+=upper*snowScatter(intensity,dot(norm,toEye),.2,max(0.,-dot(toEye,light)));
  vec3 surface=mix(rock,mix(fresh,vec3(.79,.923,1.),ice),opacity*step(max(.025,cut),total)*(.46+upper*.41));
  if(coast){
    float amt=max(0.,-h);
    rock=vec3(.041,.126,.185)+vec3(.04,.105,.093)*exp(-amt*.055);
    surface=mix(rock,ramp(amt),opacity*step(cut,amt));
  }
  if(channel==6){
   float dir=(atan(-slope.x,slope.y)+6.2831853)/1.5707963;
   int k=int(floor(dir))%4;
   surface=mix(rock,mix(palette[k],palette[(k+1)%4],fract(dir)),opacity*smoothstep(1.,8.,grade));
  }else if(channel==7)surface=mix(rock,ramp(grade),opacity*step(cut,grade));
  float shade=.30+.66*max(.0,intensity)+.16*intensity;
  vec3 c=surface*shade*(1.-ao*.86)+vec3(.014,.038,.063);
  c+=smoothstep(.82,1.,intensity)*vec3(.08,.105,.126)*upper;
  float minor=edge(h/(coast?2.:25.),.75);
  float major=edge(h/(coast?10.:100.),1.0);
  if(coast){
    float shore=1.-smoothstep(0.,.65,abs(h+.4)/max(fwidth(h),.01));
    if(h<-.25 && channel!=6 && channel!=7)c=oceanSurface(c,toEye,-z*relief.y);
    vec3 bank=directLight(vec3(.074,.147,.185),norm,toEye,normalize(light),.81,0.,.034);
    c=mix(c,vec3(.066,.115,.139)+min(bank,.105),smoothstep(-.6,-.05,h));
    c=mix(c,vec3(.79,.945,.99),.85*shore);
  }
  if(lines){
   vec3 ink=mix(vec3(.60,.82,.94),vec3(.015,.040,.074),smoothstep(.22,.58,c.g));
   c=mix(c,ink,minor*.22+major*.34);
  }
  if(section)c=mix(c,vec3(.01,.025,.052),.3*smoothstep(20.,110.,abs(h-altitude)));
  if(intersection){
   float s=max(.55,fwidth(h));
   float ring=1.-smoothstep(0.,1.6,abs(h-altitude)/s);
   c=mix(c,waterColor,.99*ring);
   c+=waterColor*.17*(1.-smoothstep(1.,9.,abs(h-altitude)/s));
  }
  vec4 path=showRuns||showLifts?texture(paths,uv):vec4(0);
  if(showRuns)c=mix(c,vec3(.01,.075,.12),path.r*.88);
  if(showRuns)c=mix(c,vec3(.77,.947,1.),path.g*.98);
  if(showLifts)c=mix(c,vec3(.986,.846,.58),path.b);
  if(showLifts)c+=vec3(.08,.075,.050)*path.b;
  float haze=smoothstep(0.,.58,-depth);
  float rim=smoothstep(.39,.50,max(abs(uv.x-.5),abs(uv.y-.5)));
  c=mix(c,airLight(vec3(.135,.238,.303),-dot(toEye,light),0.),haze*.60);
  c=mix(c,vec3(.026,.063,.097),rim*.86);
  c+=grain(gl_FragCoord.xy)*.015;
  frag=vec4(c,1.);
 }`;
