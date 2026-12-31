import { cameraUniforms, header, project, type Kit, type Uniforms, unit } from "./gl";
import type { Sample } from "./course";

// Artist-controlled game lighting. No connection to live forecasts.
export const scenes = ["Bluebird", "Sunset", "Snowfall"] as const;
export type Weather = (typeof scenes)[number];
export function lightFor(p: Sample, weather: Weather) {
  const dusk = weather === "Sunset",
    snow = weather === "Snowfall";
  const along = dusk ? 0.96 : -0.25,
    side = dusk ? 0.257 : 0.89;
  const sun = unit([p.dy * side + p.dx * along, -p.dx * side + p.dy * along, dusk ? 0.134 : 0.73]);
  return { sun, warmth: dusk ? 0.91 : 0.26, amber: Number(dusk), flurry: Number(snow) };
}

// Snow stays in survey space as the camera turns. One draw call with
// no additional textures, animation timers or CPU particle allocations.
export function snowfall(kit: Kit) {
  const g = kit.g;
  let draw: ReturnType<Kit["program"]> | undefined;
  return (u: Uniforms, pixels: number, low: boolean) => {
    if (!u.flurry) return;
    draw ??= kit.program(
      header +
        cameraUniforms +
        project +
        `
   uniform float clock,pixels;
   out float alpha;
   float rnd(float seed){return fract(sin(seed)*13647.51);}
   void main(){
     float i=float(gl_VertexID), n=rnd(i+.1);
     vec3 s=vec3(rnd(i+3.),rnd(i+12.),rnd(i+41.))*31.;
     s+=vec3(.49*clock+.28*sin(clock+i),.08*clock+.2*sin(.9*clock+2.*i),-clock*(.8+.79*n));
     vec3 d=mod(s-eye+vec3(15.5),31.)-15.5;
     gl_Position=project(d+eye);
     float z=gl_Position.w;
     gl_PointSize=clamp(pixels*(1.12+2.28*n)*6.38/max(1.7,z),1.,13.);
     alpha=(1.-smoothstep(8.,15.,length(d)))*smoothstep(.7,2.4,z)*(.45+.48*n);
   }`,
      header +
        `
   in float alpha;
   out vec4 frag;
   void main(){
      vec2 q=gl_PointCoord-.5;
      frag=vec4(.955,.985,1.,alpha*(1.-smoothstep(.12,.52,length(q))));
   }`,
    );
    g.enable(g.BLEND);
    g.depthMask(false);
    g.blendFunc(g.SRC_ALPHA, g.ONE_MINUS_SRC_ALPHA);
    draw({ ...u, pixels });
    g.drawArrays(g.POINTS, 0, low ? 4900 : 10900);
    g.depthMask(true);
    g.disable(g.BLEND);
  };
}
