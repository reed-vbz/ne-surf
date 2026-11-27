/** Reconstruct scalar model values before applying the palette. Positive cubic
 * weights cannot invent extrema. Heights blend variance; missing cells have zero
 * weight. The separate vector land layer provides the cartographic shoreline. */
import { BitmapLayer } from "@deck.gl/layers";
import { HEIGHT_STOPS, WIND_STOPS } from "@/lib/ocean";

type Extra = { wind?: boolean };
const block=`layout(std140) uniform oceanUniforms { float wind; } ocean;`;
const oceanUniforms={name:"ocean",vs:block,fs:block,uniformTypes:{wind:"f32"}} as const;
const rgb=(c:number[])=>`vec3(${c.map(x=>(x/255).toFixed(7)).join(",")})`;
const palette=(name:string,stops:typeof HEIGHT_STOPS)=>`vec3 ${name}(float x) {\n${stops.slice(1).map(([v,c],i)=>`if (x <= ${v.toFixed(1)}) return mix(${rgb(stops[i][1])},${rgb(c)},clamp((x-${stops[i][0].toFixed(1)})/${(v-stops[i][0]).toFixed(1)},0.0,1.0));`).join("\n")}\nreturn ${rgb(stops.at(-1)![1])};\n}`;
const FS=`#version 300 es
precision highp float;
uniform sampler2D bitmapTexture;
in vec2 vTexCoord;
in vec2 vTexPos;
out vec4 fragColor;
const float PI=3.1415926536;
vec2 lnglat(vec2 xy){xy/=512.0/PI/2.0;return degrees(vec2(xy.x-PI,atan(exp(xy.y-PI))*2.0-PI*.5));}
vec2 uvFrom(vec2 p){return vec2((p.x-bitmap.bounds[0])/(bitmap.bounds[2]-bitmap.bounds[0]),(p.y-bitmap.bounds[3])/(bitmap.bounds[1]-bitmap.bounds[3]));}
vec4 weights(float x){float x2=x*x,x3=x2*x;return vec4(1.0-3.0*x+3.0*x2-x3,4.0-6.0*x2+3.0*x3,1.0+3.0*x+3.0*x2-3.0*x3,x3)/6.0;}
${palette("heightColor",HEIGHT_STOPS)}
${palette("windColor",WIND_STOPS)}
void main(){
 vec2 uv=vTexCoord;if(bitmap.coordinateConversion<-.5)uv=uvFrom(lnglat(vTexPos));
 ivec2 size=textureSize(bitmapTexture,0);vec2 p=uv*vec2(size)-.5;ivec2 p0=ivec2(floor(p));vec2 f=fract(p);
 vec4 wx=weights(f.x),wy=weights(f.y);float sum=0.0,coverage=0.0;
 for(int j=-1;j<=2;j++)for(int i=-1;i<=2;i++){
   ivec2 q=p0+ivec2(i,j);q.x=(q.x%size.x+size.x)%size.x;q.y=clamp(q.y,0,size.y-1);
   vec4 s=texelFetch(bitmapTexture,q,0);float w=wx[i+1]*wy[j+1]*step(.5,s.b);
   float value=(round(s.r*255.0)*256.0+round(s.g*255.0))*.01;
   sum+=w*(ocean.wind>.5?value:value*value);coverage+=w;
 }
 if(coverage<.001)discard;
 float value=sum/coverage;if(ocean.wind<.5)value=sqrt(max(0.0,value));
 vec3 color=ocean.wind>.5?windColor(value):heightColor(value);
 float alpha=smoothstep(.01,.3,coverage)*layer.opacity;
 fragColor=vec4(color,alpha);geometry.uv=uv;DECKGL_FILTER_COLOR(fragColor,geometry);
}`;
export default class SmoothOceanLayer extends BitmapLayer<Extra> {
  static layerName="SmoothOceanLayer";
  static defaultProps={...BitmapLayer.defaultProps,wind:false};
  getShaders(){const s=super.getShaders();return {...s,fs:FS,modules:[...s.modules,oceanUniforms]};}
  draw(opts:Parameters<BitmapLayer["draw"]>[0]){
    const st=this.state as {model?:{shaderInputs:{setProps:(p:Record<string,unknown>)=>void}}};
    st.model?.shaderInputs.setProps({ocean:{wind:this.props.wind?1:0}});super.draw(opts);
  }
}
