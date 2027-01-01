import { common } from "./shade.mjs";

// Two grayscale maps, one R8 texture. Each level has its own extent
// so the model's native spacing is preserved even on the smaller hills.
export function forestLayout(m, max = 4096) {
  const local = m.coreBox ? Math.min(2048, Math.max(768, Math.ceil(m.detail.span / 2.8 / 64) * 64)) : 512;
  const region = Math.max(
    0,
    Math.min(1536, max - local, Math.ceil((640 * 1024 * m.frame[2] * m.range.span) / m.detail.span)),
  );
  const width = Math.max(local, region),
    height = local + region;
  return {
    local,
    region,
    width,
    height,
    near: [local / width, local / height],
    far: [region / width, region / height],
  };
}

// The chart and Alpine Ride must put the same clumps of trees in the
// same survey coordinates. Only the visible radius varies with the lens.
export const treeSpacing = 2.86;
export const planting = `
const float spacing = ${treeSpacing};
const float standSpacing = 7.93;
vec3 hash(vec2 p){
 vec3 q=fract(vec3(p.xyx)*vec3(.1631,.1327,.1487));
 q+=dot(q,q.yzx+31.32);
 return fract((q.xxy+q.yzz)*q.zyx);
}
vec2 treeRoot(vec2 cell,vec3 rng,float pitch){
 vec2 drift=vec2(sin(cell.y*.437+cell.x*.227),sin(cell.x*.358-cell.y*.197));
 return (cell+.5+1.49*(rng.xy-.5)+drift*.68)*pitch;
}
// Close trees have two crossing branch planes plus pitched crown tiers.
// This geometry is rooted in survey space, independent of the camera.
bool growBranches(int id,float az,float width,float top,float decid,
  inout vec3 point,out vec2 p,out float sky,out float shine,out float layer,out bool crown){
  layer=1.;
  crown=false;
  if(id<12){
   int corner=id%6;
   p=vec2(corner==1||corner>=4?1.:0.,corner==2||corner==3||corner==5?1.:0.);
   float a=az+float(id/6)*1.5707963;
   vec2 across=vec2(cos(a),sin(a));
   point.xy+=across*(p.x-.5)*width;
   point.z+=top*(p.y*1.06-.025);
   shine=(p.x-.5)*dot(across,sun.xy);
   sky=p.y;
  }else{
   // Three evergreen crown tiers. Bare hardwoods have one rounded crown.
   int row=(id-12)/12;
   if(decid>.5&&row!=1)return false;
   float t=float(row);
   float theta=float((id%12)/3+max(id%3-1,0))*1.5707963+az+t*1.87;
   vec2 rim=1.365*vec2(cos(theta),sin(theta))*step(.5,float(id%3));
   p=rim*.5+.5;
   point.xy+=rim*width*.5*(decid>.5?1.:.98-.24*t);
   sky=decid>.5?.88-.24*length(rim):.48+.173*t-(.214-.042*t)*length(rim);
   point.z+=top*sky;
   layer=.90+.049*t;
   shine=dot(rim,sun.xy)*.36;
   crown=true;
  }
  return true;
}
`;

// Anchored to the same east/north grid at every zoom. Canopy heights drive
// presence and scale, not an invented treeline. Within a few dozen metres,
// add two planes of branches and three pitched whorls around each trunk.
// More distant crowns collapse to one view-facing cutout, then to the
// shaded, geographically registered forest in the ground shader.
export const treeVertex =
  common +
  planting +
  `
uniform sampler2D canopy;
uniform sampler2D lanes;
uniform sampler2D shadeNear;
uniform vec2 woodNear;
uniform vec3 pathBox;
uniform vec3 grove;
uniform vec2 centerXY;
uniform int pass;
uniform float reach;
uniform float density;
out vec2 uv;
out vec2 extent;
out vec3 illumination;
flat out vec3 tree;
void main(){
 gl_Position=vec4(-2.,-2.,0.,1.);
 int i=gl_InstanceID;
 int side=int(grove.z);
 bool stand=pass==3;
 float pitch=stand?standSpacing:spacing;
 vec2 cell=floor(grove.xy/pitch)+vec2(i%side-side/2,i/side-side/2);
 vec3 rng=hash(cell);
 // Break up the underlying sampling grid in both directions. A second
 // much broader, stable displacement gives stand boundaries irregular
 // spacing without swimming through the underlying crown map.
 vec2 root=treeRoot(cell,rng,pitch);
 float d=length(root-centerXY);
 float radius=reach*spacing*.5;
 float edge=length(root-grove.xy)/(.49*grove.z*pitch);
 if((stand?(edge>1.||d<radius*.49):(d>radius))||rangeOf(root)>spans.x*.489)return;
 vec2 at=chart(root,spans.x);
 // Reject whole branch clusters before the canopy and trail reads.
 // The ground test below still uses full slant distance.
 if(pass==2&&distance(root,eye.xy)>129.)return;
 float measured=textureLod(canopy,at*woodNear,0.).r*51.-6.;
 if(measured<1.18)return;
 vec2 lane=chart(root-pathBox.xy,pathBox.z);
 vec4 line=vec4(0.,0.,0.,1.);
 if(rangeOf(lane-.5)<.5)line=textureLod(lanes,lane,0.);
 // Respect the ski centerline, mapped polygons and lift line.
 if(line.r>.31 || line.g>.45 || line.b>.78 || line.a<.719)return;
 float z=ground(root);
 vec3 local=vec3(root,z)-eye;
 float depth=dot(local,dir);
 float distanceM=length(local);
 float top=clamp(measured*(.69+.52*rng.z),1.15,32.);
 float margin=top+(stand?10.:3.);
 if(depth < -margin || (abs(dot(local,rightV))*fit.x > depth+margin*fit.x*1.7)
    || abs(dot(local,upV)*fit.y+principal*depth) > depth+margin*fit.y*1.7)return;
 vec3 seeds=hash(cell+61.24);
 float fade=1.-smoothstep(radius*.54,radius*.992,d);
 if(stand)fade=smoothstep(radius*.49,radius*.936,d)*(1.-smoothstep(.624,1.,edge));
 fade*=density;
 fade*=smoothstep(mix(2.4,1.17,smoothstep(730.,1120.,z)),mix(4.8,2.53,smoothstep(730.,1120.,z)),measured)*smoothstep(top*.62+6.,top+19.,distanceM);
 fade*=1.-smoothstep(.413,.489,rangeOf(root)/spans.x);
 if(fade<.02)return;
 float q=1.-smoothstep(66.,129.,distanceM);
 if(pass==2 && q<.006)return;
 float evergreen=smoothstep(420.,1050.,z);
 float kind=seeds.x>.53+.45*evergreen?4.+floor(seeds.y*2.):floor(seeds.y*4.);
 float decid=step(4.,kind);
 float width=top*(.696+.20*rng.x+.06*decid+.32*(1.-smoothstep(2.,6.,top)));
 top*=.74+.26*fade;
 float az=seeds.z*6.283185;
 float layer=1.;
 float sky=1.;
 float shine=.0;
 vec3 point=vec3(root,z);
 vec2 p=vec2(gl_VertexID>>1,gl_VertexID&1);
 bool crown=false;
 float visible=fade;
 float cloud=textureLod(shadeNear,at,0.).r;
 if(pass==0){
  // Cast the side silhouette down-sun, shortening it on uphill ground.
  if(cloud>.96)return;
  vec2 axis=normalize(sun.xy);
  float tilt=(ground(root-axis*7.)-z)/7.;
  float slope=sun.z/length(sun.xy)+tilt;
  if(slope<.02)return;
  float len=top*clamp(1./slope,.22,3.35);
  p=vec2(gl_VertexID&1,float(gl_VertexID>>1)*.5);
  vec2 foot=root-axis*len*p.y+vec2(-axis.y,axis.x)*(p.x-.5)*width;
  point=vec3(foot,ground(foot)+.025);
  visible*=smoothstep(.015,.14,slope)*(1.-cloud)*(1.-smoothstep(270.,820.,distanceM));
 }else if(pass==1||stand){
  // One distant crown. The high view approaches its upper outline.
  float overhead=smoothstep(.50,.99,-dir.z);
  if(stand){
    // A small, prefiltered treeline per cell. Follow the cross-slope
    // grade so neither end of a group hangs above a bank.
    width=clamp(top*(1.41+.27*rng.y),4.8,19.);
    top*=1.16;
    visible*=(1.-overhead*.95)*smoothstep(1.5,6.,top)*.86;
    float rim=(p.x-.5)*width;
    float grade=(ground(root+rightV.xy*5.)-z)/5.;
    point.z+=rim*clamp(grade,-.85,.85)-top*.059;
  }
  vec3 up=mix(vec3(0.,0.,1.),upV,overhead);
  point+=rightV*(p.x-.5)*width;
  point.z+=top*.5;
  point+=up*(p.y-.5)*mix(top*1.06,width,overhead);
  crown=!stand&&overhead>.65;
  visible*=1.-.89*q;
  if(visible<.01)return;
  shine=(p.x-.5)*dot(rightV,sun);
  sky=p.y;
 }else{
  visible*=q;
  if(!growBranches(gl_VertexID,az,width,top,decid,point,p,sky,shine,layer,crown))return;
 }
 extent=p-.5;
 uv=vec2((kind+p.x)/6.,(stand?4.-p.y:crown?2.+p.y:(1.-p.y)*2.)/4.);
 tree=vec3(visible,layer,decid);
 // Keep near trunks grounded, break up repeated silhouettes with
 // individual snow loads and let the upper boughs catch grazing light.
 float ambient=(.54+.46*sky)*(.91+.16*seeds.x);
 float frost=clamp(.12+.88*evergreen+.46*(seeds.y-.5),0.,1.);
 illumination=vec3(ambient,(1.-cloud)*clamp(.36+shine*1.74+sky*.53,.02,1.),frost);
 vec3 v=point-eye;
 float a=dot(v,dir);
 gl_Position=vec4(dot(v,rightV)*fit.x,dot(v,upV)*fit.y+principal*a,1.00012*a-14.,a);
 // The shadow strip is coarser than the terrain mesh. Bias depth only,
 // keeping the shadow attached to the snow through small terrain folds.
 if(pass==0) gl_Position.z-=14.*clamp((.32+.07*top)/max(a,8.),.0,.12);
}`;

export const treeFragment = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D boughs;
uniform float warmth;
uniform int pass;
in vec2 uv;
in vec2 extent;
in vec3 illumination;
flat in vec3 tree;
out vec4 color;
void main(){
 // Broaden the penumbra towards the end of each shadow using the
 // existing silhouette mipmaps. The branches themselves stay sharp.
 vec4 ink=texture(boughs,uv,pass==0 ? .52+.85*extent.y : 0.);
 if(max(abs(extent.x),abs(extent.y))>.492)discard;
 if(pass==0){
  float edge=1.-smoothstep(.395,.491,max(abs(extent.x),abs(extent.y)));
  color=vec4(.048,.137,.231,(.374-.16*(extent.y+.5))*tree.x*ink.a*edge);
  return;
 }
 float visible=ink.a*tree.x;
 if(visible<.09)discard;
 // The atlas uses premultiplied mipmaps so snow highlights survive
 // between the fine branches even when a tree covers only a few pixels.
 float paper=clamp(ink.r/max(ink.a,.025),0.,1.);
 float rime=.41+.57*illumination.z;
 vec3 bark=mix(vec3(.014,.061,.059),vec3(.121,.122,.123),tree.z);
 vec3 spruce=bark+vec3(.185,.31,.301)*paper;
 float snow=smoothstep(.188,.811,paper);
 vec3 base=mix(spruce,vec3(.951,.964,.994),rime*snow);
 vec3 diffuse=mix(vec3(.61,.76,.91),vec3(.50,.68,.91),warmth);
 vec3 light=mix(vec3(1.,.976,.927),vec3(1.17,.89,.60),warmth);
 vec3 c=base*(diffuse*.8*illumination.x+light*.71*illumination.y);
 float rim=smoothstep(.69,.99,illumination.y)*(.45+.55*paper)*illumination.x;
 c+=vec3(.024,.043,.067)+illumination.y*vec3(.055,.097,.093)+rim*light*.111;
 // Cool skylight reflected by the snow picks out shaded branches.
 c+=vec3(.084,.114,.14)*(.26+.74*paper)*(.4+.60*illumination.x)*(1.-.84*illumination.y);
 if(pass==3){
   c=mix(c,vec3(.164,.271,.385),.22);
   // Blend the foot of a distant stand into the dark forest floor.
   visible*=1.-smoothstep(.19,.49,-extent.y);
 }
 color=vec4(c*tree.y,smoothstep(.09,.78,visible));
}`;
