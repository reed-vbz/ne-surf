import { clamp, type Sample } from "./course";
import { header, cameraUniforms, project, type Kit, type Uniforms } from "./gl";
import type { Downhill } from "./physics";

// One origin every 1/36 s, independent of refresh rate. Keep the last
// 440 ms in survey space. Particles already emitted stay behind on turns.
const groups = 16;
const period = 1 / 36;

const vertex =
  header +
  cameraUniforms +
  project +
  `
uniform vec4 origin[${groups}], velocity[${groups}], spray[${groups}];
uniform float clock,shutter,frameTime;
uniform mat4 previousClip;
uniform vec2 viewport;
out vec2 coord;
flat out vec3 streak;
float hash(float x){return fract(sin(x*13.271+2.)*13251.85);}
void main(){
 int slot=gl_InstanceID % ${groups};
 vec4 start=origin[slot],v=velocity[slot],state=spray[slot];
 float id=float(gl_InstanceID)+state.w;
 float rnd=hash(id+.43);
 float age=clock-start.w-rnd*.027;
 float life=.12+.28*hash(id+23.);
 if(state.y<.035 || age<0. || age>=life){
  gl_Position=vec4(2.,2.,2.,1.);
  streak=vec3(0.);coord=vec2(0.);return;
 }
 float dust=hash(id+37.);
 float edge=sign(hash(id+131.)*2.-1.-state.x*.75);
 vec3 right=vec3(v.y,-v.x,0.);
 vec3 along=vec3(v.xy*cos(v.z),-sin(v.z));
 vec3 normal=cross(right,along);
 vec3 seed=start.xyz+right*edge*state.z+normal*.066-along*(.15+rnd*.48);
 vec3 launch=right*(edge*(.32+1.84*dust)-state.x*.81)*state.y+
             normal*(.56+2.19*hash(id+13.))*sqrt(state.y)+along*(v.w*.41);
 // Metric ballistic flight with a small, constant deceleration down-track.
 vec3 halfAccel=vec3(0.,0.,-4.905)-along*.94;
 vec4 p=project(seed+age*(launch+age*halfAccel));
 float t=max(0.,age-frameTime);
 vec4 prior=previousClip*vec4(seed+t*(launch+t*halfAccel),1.);
 vec2 delta=.5*viewport*(prior.xy/max(.57,prior.w)-p.xy/max(.57,p.w))*shutter;
 float speed=length(delta);
 vec2 axis=speed>.001 ? delta/speed : vec2(1.,0.);
 // Integrate each crystal along its own projected velocity over a short
 // exposure. Restrict the footprint and conserve opacity as it spreads.
 float r=clamp((.55+1.77*dust)*6./max(1.,p.w),.53,3.);
 float extent=min(speed,4.5)*.5;
 vec2 corner=vec2(gl_VertexID&1,gl_VertexID>>1)*2.-1.;
 coord=corner*vec2(r+extent,r);
 vec2 offset=axis*(coord.x+extent)+vec2(-axis.y,axis.x)*coord.y;
 gl_Position=p;
 gl_Position.xy+=offset*(2.*p.w)/viewport;
 float opacity=state.y*(1.-age/life)*smoothstep(.0,.02,age);
 streak=vec3(extent,r,opacity*r/(r+.55*extent));
}
`;
const fragment =
  header +
  `
in vec2 coord;
flat in vec3 streak;
uniform float amber;
out vec4 color;
void main(){
 vec2 d=vec2(max(abs(coord.x)-streak.x,0.),coord.y)/streak.y;
 float density=1.-smoothstep(.015,1.,dot(d,d));
 color=vec4(mix(vec3(.945,.977,1.),vec3(1.,.89,.81),amber),density*streak.z);
}
`;

export function sprayEmitter() {
  const origin = new Float32Array(groups * 4),
    velocity = new Float32Array(groups * 4),
    spray = new Float32Array(groups * 4);
  let next = 0,
    last = -1,
    until = -1,
    sequence = 0;
  const batch = { origin, velocity, spray };
  return (time: number, p: Sample, r: Downhill, heading: number, continuity: boolean) => {
    if (!continuity || time - last > 0.5 || time < last) {
      spray.fill(0);
      until = last = -1;
    }
    const power = clamp((0.235 + Math.abs(r.edge) * 0.89 + r.brake * 0.76 + r.load) * r.speed * 0.105, 0, 1);
    if (r.phase === "riding" && r.jump < 0.15 && power > 0.04 && time >= last + period) {
      const k = 4 * next;
      origin[k] = p.x;
      origin[k + 1] = p.y;
      origin[k + 2] = p.z;
      origin[k + 3] = time;
      velocity[k] = Math.sin(heading);
      velocity[k + 1] = Math.cos(heading);
      velocity[k + 2] = p.slope;
      velocity[k + 3] = r.speed;
      spray[k] = r.edge;
      spray[k + 1] = power;
      spray[k + 2] = r.sport === "board" ? 0.118 : 0.164;
      spray[k + 3] = sequence++ % 977;
      next = (next + 1) % groups;
      last = time - last > period * 2 ? time : last + period;
      until = time + 0.43;
    }
    return time < until ? batch : undefined;
  };
}

export function drift(kit: Kit) {
  const g = kit.g,
    draw = kit.program(vertex, fragment),
    sample = sprayEmitter();
  return (u: Uniforms, r: Downhill, p: Sample, heading: number, continuity: boolean, low: boolean) => {
    const batch = sample(Number(u.clock), p, r, heading, continuity);
    if (!batch || u.helmet) return;
    g.enable(g.BLEND);
    g.depthMask(false);
    g.blendFunc(g.SRC_ALPHA, g.ONE_MINUS_SRC_ALPHA);
    draw({ ...u, ...batch });
    g.drawArraysInstanced(g.TRIANGLE_STRIP, 0, 4, groups * (low ? 10 : 26));
    g.depthMask(true);
    g.disable(g.BLEND);
  };
}
