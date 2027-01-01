import type { Outfit } from "@/lib/crew/rider";
import { Kit, type Lease, type Uniforms, project, header, cameraUniforms } from "./gl";
import { type Course, clamp } from "./course";
import { chase, type Fitting } from "./camera";
import type { Downhill } from "./physics";
import { athlete } from "./rider";
import { lightFor, snowfall, type Weather } from "./weather";
import { winter } from "./winter";
import { flags } from "./markers";

function drift(kit: Kit) {
  const g = kit.g;
  const draw = kit.program(
    header +
      cameraUniforms +
      project +
      `
 uniform float clock, trail, size, edge, pitch;
 uniform vec3 rider;
 uniform vec2 ahead;
 out float density;
 float hash(float x){return fract(sin(x*13.271)*13251.85);}
 void main(){
   float id=float(gl_VertexID);
   float rnd=hash(id);
   float t=fract(clock*(2.4+rnd*2.)+rnd);
   float across=hash(id+131.)*2.-1.;
   float y=-(rnd*.4+t*trail*3.);
   float spray=sign(across-edge*.68);
   float x=(.13+t*.77*trail)*spray+across*t*.36-edge*t*.81*trail;
   vec2 pos=vec2(x* ahead.y+y*ahead.x,-x*ahead.x+y*ahead.y);
   vec3 point=rider+vec3(pos,.052-y*sin(pitch)+t*(1.-t)*rnd*trail*(2.2+abs(edge)*.7));
   gl_Position=project(point);
   gl_PointSize=clamp((.5+hash(3.*id)*4.7)*size*(1.-t*.27),1.,32.);
   density=(1.-t)*trail;
 }
 `,
    header +
      `
 in float density;out vec4 frag;
 void main(){
    float mask=1.-smoothstep(.09,.5,length(gl_PointCoord-.5));
    frag=vec4(.993,.998,1.,mask*density);
 }
 `,
  );
  return (u: Uniforms, r: Downhill, ratio: number) => {
    const trail = clamp((0.235 + Math.abs(r.edge) * 0.89 + r.brake * 0.76 + r.load) * r.speed * 0.105, 0, 1);
    if (trail < 0.04 || r.jump > 0.18) return;
    g.enable(g.BLEND);
    g.depthMask(false);
    g.blendFunc(g.SRC_ALPHA, g.ONE_MINUS_SRC_ALPHA);
    draw({ ...u, trail, size: ratio, edge: r.edge, pitch: r.position.slope });
    g.drawArrays(g.POINTS, 0, 240);
    g.depthMask(true);
    g.disable(g.BLEND);
  };
}

// Do not allocate a second GL context, fetch another survey, or draw into
// the forecast chart while riding. Pause at full native detail (up to UHD).
export function gameScene(lease: Lease) {
  const { g, params, max, paint, scenery } = lease.surface;
  const canvas = g.canvas as HTMLCanvasElement;
  const kit = new Kit(g);
  try {
    const hill = winter(kit, lease.surface.branches),
      avatar = athlete(kit),
      posts = flags(kit),
      powder = drift(kit),
      snow = snowfall(kit);
    const camera = chase(lease.model);
    let course: Course | null = null;
    const compact = matchMedia("(pointer: coarse)").matches;
    let late = 0,
      fast = 0,
      quality = 2,
      delay = 0,
      clock = 0;
    let source: Course["points"][number] | undefined;
    return {
      draw(
        run: Downhill,
        o: Outfit,
        dt: number,
        spin: number,
        lens: number,
        w: number,
        h: number,
        moving: boolean,
        weather: Weather,
        fitting?: Fitting,
      ) {
        if (g.isContextLost() || !w || !h) return;
        if (course !== run.course) {
          course = run.course;
          if (!run.connected || !source) source = course.points[0];
        }
        if (moving && dt > 0) {
          delay = Math.max(0, delay - dt);
          late = dt > 0.031 ? late + 1 : Math.max(0, late - 1);
          fast = dt < 0.02 ? fast + dt : 0;
          if (late >= 5 && quality > 0) {
            quality--;
            late = 0;
            delay = 3;
          }
          if (fast >= 1.2 && quality < 3 && delay === 0) {
            quality++;
            fast = 0;
            delay = 2;
          }
          clock += dt;
        }
        const {
          view,
          p,
          riderAngle,
          dive,
          roll,
          hideBody: helmet,
        } = camera(run, w, h, dt, spin, lens, fitting);
        const { eye, forward, up, right, off, f } = view;
        const budget = compact ? [460000, 695000, 1150000, 2100000] : [870000, 1530000, 2592000, 3840 * 2160];
        const cap = moving ? budget[quality] : compact ? 3000000 : 3840 * 2160;
        const d = Math.min(Math.sqrt(cap / (w * h)), max / w, max / h, Math.max(1.4, devicePixelRatio || 1));
        const width = Math.round(w * d),
          height = Math.round(h * d);
        if (width !== canvas.width || height !== canvas.height) {
          canvas.width = width;
          canvas.height = height;
        }
        g.viewport(0, 0, width, height);
        const u: Uniforms = {
          ...params,
          fit: [(2 * f) / w, (2 * f) / h],
          principal: 1 - (2 * off) / h,
          dir: forward,
          eye,
          rightV: right,
          upV: up,
          helmet: +helmet,
          clock,
          ...lightFor(source || course.points[0], weather),
          onPiste: 1,
          viewport: [w, h],
          rider: [p.x, p.y, p.z],
          ahead: [p.dx, p.dy],
          terrainDistance: 8,
        };
        hill.draw(view, u, paint, quality === 0 && moving, run);
        scenery(u, moving, quality > 0 || !moving);
        posts(u, run, p);
        if (!run.flight) {
          avatar(u, run, p, o, riderAngle, dive, roll, Math.sin(clock * 2.5));
          if (!helmet) powder(u, run, d);
        }
        snow(u, d, quality === 0 && moving);
      },
      destroy: () => kit.free(),
    };
  } catch (e) {
    kit.free();
    throw e;
  }
}
