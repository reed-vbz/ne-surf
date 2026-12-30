import { layers } from "../layers";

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
const common = `#version 300 es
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
uniform bool transient;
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
 if(k<.999){
  float w=weightCore(p);
  if(w<1.)local=val(fine,chart(p,spans.x));
  if(w>0.)local=mix(local,val(coreGrid,chart(p-coreBox.xy,coreBox.z)),w);
  if(k<.001)return local;
 }
 float land=val(farGrid,chart(p,spans.y));
 float a=tileWeight(p);
 if(a>0.)land=mix(land,val(ridgeGrid,chart(p-ridgeBox.xy,ridgeBox.z)),a);
 if(k>.999)return land;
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
  `
in vec2 uv;
out vec4 color;
void main(){
 vec2 xy=uv*2.-1.;
 vec3 v=normalize(dir+rightV*xy.x/fit.x+upV*(xy.y-principal)/fit.y);
 float scatter=pow(max(0.,dot(v,sun)),18.);
 vec3 skyColor=style==2?vec3(.031,.084,.126):mix(vec3(.177,.393,.598),vec3(.182,.337,.528),warmth);
 vec3 result=mix(horizon(v),skyColor,smoothstep(-.038,.29,v.z));
 if(style!=2) result+=mix(vec3(.19,.16,.10),vec3(.32,.20,.13),warmth)*scatter;
 color=vec4(result+(noise(gl_FragCoord.xy)-.5)*.009,1.);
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
export const relief =
  common +
  `
uniform float cells;
uniform vec3 gridOrigin;
out vec3 world;
out float distanceZ;
// One continuous grid concentrated around the resort. Its outer rings
// widen smoothly to the neighbouring mountains, with no edge skirts.
vec2 warp(vec2 p){
 float split=.655;
 vec2 t=max(vec2(0.),(abs(p)-split)/(1.-split));
 float edge=.5*gridOrigin.z/split;
 return gridOrigin.xy+p*edge+(sign(p)*(.5*spans.y-edge)-gridOrigin.xy)*t*t;
}
void main(){
 vec2 uv=vec2(float(gl_VertexID >> 1),float(gl_InstanceID+(gl_VertexID&1)))/cells;
 vec2 xy=warp(uv*2.-1.);
 world=vec3(xy,ground(xy));
 vec3 v=world-eye;
 float z=dot(v,dir);
 distanceZ=z;
 gl_Position=vec4(dot(v,rightV)*fit.x,dot(v,upV)*fit.y+principal*z,1.00012*z-14.,z);
}`;
export const paint =
  common +
  `
in vec3 world;
in float distanceZ;
out vec4 color;
uniform sampler2D tree;
uniform sampler2D woods;
uniform sampler2D photoDetail;
uniform sampler2D winterMaterial;
uniform vec3 photoBox;
uniform sampler2D ridgeImage;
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
uniform sampler2D prevRidge;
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
 if(k<.999){
  vec2 p=(a-.5)*vec2(1.,-1.)*spans.x;
  float w=weightCore(p);
  if(w<.999)grade=deriv(fine,a,q,spans.x);
  if(w>.001)grade=mix(grade,deriv(coreGrid,chart(p-coreBox.xy,coreBox.z),max(1./coreSize,stepM/coreBox.z),coreBox.z),w);
  if(k<.001)return grade;
 }
 vec2 base=deriv(farGrid,b,r,spans.y);
 if(weight>.001)base=mix(base,deriv(ridgeGrid,patchUv,max(1./ridgeSize,stepM/ridgeBox.z),ridgeBox.z),weight);
 if(k>.999)return base;
 return mix(grade,base,k);
}
void main(){
 vec2 pos=world.xy;
 vec2 local=chart(pos,spans.x),farUv=chart(pos,spans.y);
 float k=blend(pos);
 float patchMix=tileWeight(pos);
 vec2 patchUv=chart(pos-ridgeBox.xy,max(ridgeBox.z,1.));
 float h=ground(pos);
 float lod=min(100.,.75*max(length(dFdx(pos)),length(dFdy(pos))));
 float space=clamp(mix(spans.x/sizes.x,coreBox.z/coreSize,weightCore(pos)*(1.-k))*1.1,1.,18.);
 vec2 fineSlope=gradient(local,farUv,max(lod,space),k,patchMix,patchUv);
 vec2 terrain=transient?fineSlope:gradient(local,farUv,max(lod*1.4,space*4.1),k,patchMix,patchUv);
 vec2 slope=mix(fineSlope,terrain,.28);
 vec3 n=normalize(vec3(-slope,1.));
 float exposure=dot(n,sun);
 vec2 toward=normalize(sun.xy);
 float crests=.0;
 float landform=.0;
 if(!transient){
  vec2 big=gradient(local,farUv,max(71.,space*10.),k,patchMix,patchUv);
  crests=clamp(dot(big-fineSlope,toward),-.36,.36);
  // Local sky exposure. Gullies sit in softer shade than convex shoulders,
  // even where the light comes straight from behind the observer.
  float radius=clamp(max(space*6.,terrainDistance*.018),16.,144.);
  vec2 delta=vec2(radius,0.);
  float neighbors=ground(pos+delta)+ground(pos-delta)+ground(pos+delta.yx)+ground(pos-delta.yx);
  landform=clamp((4.*h-neighbors)/radius,-.64,.56);
 }
 float outer=mix(texture(shadeFar,farUv).r,texture(ridgeShade,patchUv).r,patchMix);
 float shade=mix(texture(shadeNear,local).r,outer,k);
 if(shadowMix<1.){
  float old=mix(texture(wasFar,farUv).r,texture(prevRidge,patchUv).r,patchMix);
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
 vec3 outerAvg=transient?outerTex:texture(woods,farUv,2.).rgb;
 if(ridgeBox.z>0.){
  outerTex=mix(outerTex,texture(ridgeImage,patchUv).rgb,patchMix);
  if(!transient)outerAvg=mix(outerAvg,texture(ridgeImage,patchUv,2.).rgb,patchMix);
 }
 vec3 tex=mix(texture(tree,local).rgb,outerTex,k);
 vec3 avg=transient?tex:mix(texture(tree,local,2.6).rgb,outerAvg,k);
 if(photoBox.z>0.&&k<1.){
  vec2 relative=(pos-photoBox.xy)/photoBox.z;
  float amt=(1.-k)*(1.-smoothstep(.379,.498,rangeOf(relative)));
  vec2 dUV=relative*vec2(1.,-1.)+.5;
  vec3 hi=texture(photoDetail,dUV).rgb;
  tex=mix(tex,hi,amt);
  avg=mix(avg,transient?hi:texture(photoDetail,dUV,2.6).rgb,amt);
 }
 float lum=dot(tex,vec3(.26,.62,.12));
 float avgLum=dot(avg,vec3(.26,.62,.12));
 float micro=clamp(lum-avgLum,-.25,.25);
 float water=(1.-smoothstep(.104,.21,avgLum))*(1.-smoothstep(.015,.09,length(terrain)))*smoothstep(-.014,.028,tex.b-tex.r);
 vec3 tint=mix(vec3(1.,.982,.933),vec3(1.,.70,.437),warmth);
 vec3 v=normalize(world-eye);
 vec3 c;
 if(style==0){
  // A lighting study, not a snow-depth product. Bright clearings, exposed
  // ridge faces and reflective lakes retain the aerial image's position.
  // Average a few real texels even at maximum magnification, where
  // a mip bias alone samples the same source pixel as the foreground.
  float closeView=(1.-smoothstep(190.,710.,terrainDistance))*(1.-k);
  if(terrainDistance<710.&&!transient){
    vec3 canopy=textureLod(tree,local,1.72).rgb;
    if(photoBox.z>0.){
      vec2 rel=(pos-photoBox.xy)/photoBox.z;
      canopy=mix(canopy,textureLod(photoDetail,rel*vec2(1.,-1.)+.5,2.1).rgb,
        1.-smoothstep(.379,.498,rangeOf(rel)));
    }
    avgLum=mix(avgLum,dot(canopy,vec3(.26,.62,.12)),closeView);
    micro=clamp(lum-avgLum,-.25,.25);
  }
  float correction=mix(forestShift,.024,k);
  float open=smoothstep(.342,.533,mix(lum,avgLum,.17+.27*detail)-correction);
  // The winter print uses light-reactive stippling anchored in metres.
  // Vary the material with the archived image and keep it off open water.
  float brush=0.,frostEdge=0.,grain=0.;
  if(terrainDistance<710.){
    mat2 spin=mat2(.864,.503,-.503,.864);
    vec4 coarser=texture(winterMaterial,pos/46.)-.5;
    vec4 finer=texture(winterMaterial,spin*pos/14.7)-.5;
    float strength=closeView*(1.-water)*(1.-smoothstep(230.,1180.,distanceZ));
    float lightSide=-dot(coarser.gb,toward)-dot(finer.gb,spin*toward)*.78;
    brush=(coarser.r+finer.r*.69)*strength;
    frostEdge=lightSide*strength;
    grain=(finer.a+.49*coarser.a)*strength;
    float salt=.118*brush+.023*grain;
    open=mix(open,smoothstep(.354,.538,mix(lum,avgLum,.58)-correction+salt),strength*.86);
  }
  float rock=1.-smoothstep(.022,.139,tex.g-tex.b);
  float alpine=smoothstep(1080.,1390.,h);
  float snow=clamp(max(open,.12+.76*alpine)+rock*.113,.0,1.);
  float frost=level*.27+smoothstep(650.,1320.,h)*.45;
  // Shadowed evergreens are deeper and cooler than the wind-exposed crests.
  float trees=clamp(.26+micro*2.2+(avgLum-.218-correction)*1.49,.0,1.);
  vec3 bark=mix(vec3(.03,.104,.159),vec3(.242,.376,.454),trees);
  bark+=frost*vec3(.368,.386,.396)*(.46+.91*trees);
  vec3 ice=mix(vec3(.697,.812,.88),vec3(.857,.919,.963),level);
  ice+=vec3(.14,.119,.08)*micro;
  vec3 surface=mix(bark,ice,snow);
  float hemis=clamp(.69+.36*exposure+.24*crests,.34,.99);
  vec3 cool=surface*vec3(.47,.71,.932)*hemis+vec3(.008,.031,.06);
  vec3 direct=mix(vec3(.405,.51,.578)+trees*.15,vec3(1.025,1.031,1.04)+micro*.44,snow);
  vec3 sunlight=mix(vec3(1.,.977,.946),vec3(1.03,.879,.75),warmth);
  vec3 lit=surface*vec3(.626,.69,.74)+direct*sunlight*(.081+.39*facingLight);
  c=mix(cool,lit,sunlit);
  c+=vec3(.236,.253,.257)*crests+vec3(.107,.137,.114)*micro;
  c+=vec3(.176,.067,.017)*warmth*sunlit*level*level;
  float cover=1.-snow;
  float etching=brush*(.032+.178*cover)+frostEdge*(.052+.204*cover)+grain*(.047+.065*cover);
  c+=vec3(.94,.986,1.)*etching*(.79+.21*sunlit);
  c=mix(c,vec3(.039,.174,.255)+vec3(.09,.11,.128)*sunlit,water);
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
 vec2 pisteUV=chart(pos-pathBox.xy,pathBox.z);
 vec3 glyph=texture(lanes,pisteUV).rgb*(1.-step(.5,rangeOf(pisteUV-.5)));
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
  c=mix(c,piste,alpha*(edge*.34+run*.54));
  c=mix(c,vec3(.015,.069,.111),cable*.45);
  c=mix(c,vec3(1.,.679,.294),cable*.82);
 }else{
  c=mix(c,vec3(.016,.047,.074),edge*alpha*.59);
  c=mix(c,style==2?vec3(.885,.974,1.):vec3(.944,.977,.934),run*alpha*(style==2?.88:.76));
  c=mix(c,vec3(1.,.662,.292),cable*.96);
 }
 // Valley haze follows measured distance and height. Fade to sky well
 // before the edge of the regional survey, in every camera orientation.
 float farDist=max(0.,distanceZ-terrainDistance*.84);
 float fog=1.-exp(-farDist/spans.y*(2.48+2.2*(1.-alt)));
 if(style==0){
  float valley=1.-smoothstep(240.,850.,h);
  float lowAir=smoothstep(spans.y*.049,spans.y*.262,farDist);
  c=mix(c,vec3(.425,.612,.745),valley*.39*lowAir);
  c=mix(c,c*vec3(.684,.82,.936),smoothstep(.037,.146,farDist/spans.y)*.55);
 }
 fog=max(fog,smoothstep(.405,.495,rangeOf(pos)/spans.y));
 vec3 fogColor=horizon(v);
 c=mix(c,fogColor,min(1.,fog));
 c+=vec3(noise(gl_FragCoord.xy)-.5)*.008;
 color=vec4(c,1.);
}`;
// At close range the resort-wide trail texture would turn into wide, soft
// brush strokes. Drape mapped centerlines over the same mesh in screen pixels.
// A pair of endpoints is shared across the four corners of each line segment.
export const pathVertex =
  common +
  `
layout(location=0) in vec4 ends;
layout(location=1) in float lift;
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
 float enabled=mix(showPath.x*(1.-showPath.z*.86),showPath.y,lift);
 float fade=1.-smoothstep(240.,990.,terrainDistance);
 gl_Position=vec4(-2.,-2.,0.,1.);
 if(enabled==0.||min(distance(ends.xy,eye.xy),distance(ends.zw,eye.xy))>terrainDistance*3.6+98.)return;
 vec3 a=projectPoint(ends.xy),b=projectPoint(ends.zw);
 float depth=min(a.z,b.z);
 if(depth<7.||depth>terrainDistance*3.5+35.)return;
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
out vec4 color;
void main(){
 vec2 p=coord*gl_FragCoord.w;
 float r=length(vec2(p.x-clamp(p.x,0.,lengthPx),p.y));
 vec3 tint=mix(vec3(.945,.979,1.),vec3(1.,.658,.293),pen.x);
 // Keep the bright centerline through the overlapping caps of adjacent segments.
 float center=1.-smoothstep(.32,1.02,abs(p.y));
 float opacity=(1.-smoothstep(pen.z-.89,pen.z,r))*(.52+.33*center)*pen.y;
 color=vec4(mix(vec3(.035,.097,.139),tint,center),opacity);
}`;
