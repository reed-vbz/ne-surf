import { common } from "../shade.mjs";
import { film, material } from "../../optics.mjs";
import { type XYZ, type Sample, clamp, mix } from "./course";
import type { Downhill } from "./physics";
import { type Uniforms, add, cross, unit, sub, project, header, cameraUniforms, type Kit } from "./gl";
import { type Outfit } from "@/lib/crew/rider";
import { scheme } from "./uniform";
import { sew, B } from "./tailor";
import { solveLimb } from "./kinematics";

const vert =
  common +
  project +
  `
layout(location=0)in vec3 localP;
layout(location=1)in vec3 normal;
layout(location=2)in vec4 cloth;
layout(location=3)in float joint;
uniform mat4 bones[18];
uniform vec3 dye[8];
uniform float shade, helmet;
out vec4 ink;
out vec3 norm;
out vec3 sight;
out vec3 weave;
void main(){
 mat4 bone=bones[int(joint)];
 vec3 p=(bone*vec4(localP,1.)).xyz;
 norm=normalize(mat3(bone)*normal);
 ink=vec4(cloth.r<0.?dye[int(-cloth.r-1.)]:cloth.rgb,cloth.w);
 sight=eye-p;
 weave=localP;
 if(shade>.5){
   float z=ground(p.xy);
   vec2 q=p.xy-(p.z-z)*sun.xy/max(.38,sun.z);
   q=p.xy-(p.z-ground(q))*sun.xy/max(.38,sun.z);
   p=vec3(q,ground(q)+.038);
 }
 gl_Position=project(p);
 // Only the board/skis can enter the forward helmet view. Still project
 // the entire rider's shadow onto the mountain.
 if(helmet>.5 && shade<.5 && joint!=3. && joint!=4. && joint!=11.)
   gl_Position=vec4(2.,2.,2.,1.);
}
`;
const frag =
  header +
  cameraUniforms +
  film +
  material +
  `
in vec4 ink;
in vec3 norm;
in vec3 sight;
in vec3 weave;
uniform float shade,flurry,amber;
out vec4 outputColor;
void main(){
 if(shade>.5){outputColor=vec4(mix(vec3(.391,.546,.71),vec3(.48,.45,.619),amber),1.-flurry*.81);return;}
 vec3 n=normalize(norm);
 vec3 v=normalize(sight);
 float gloss=ink.a;
 vec3 light=normalize(sun+v*.32);
 vec3 base=ink.rgb*ink.rgb;
 float rough=mix(.84,.225,sqrt(gloss));
 float metal=smoothstep(.43,.64,gloss)*.62;
 vec3 key=directLight(base,n,v,light,rough,metal,.035);
 vec3 fill=mix(vec3(.58,.54,.55),vec3(.39,.56,.79),.5+.5*n.z);
 vec3 noon=vec3(2.74,2.3,1.97);
 vec3 lamp=mix(noon,vec3(3.34,1.83,1.09),amber)*(1.-.76*flurry);
 vec3 tone=base*fill+key*lamp;
 vec3 r=reflect(-v,n);
 // Subtle stitched folds on matte fabric. Cloth coordinates are local
 // to the joint so the detail follows the pose and filters out at range.
 vec3 grain=weave*vec3(51.,63.,128.);
 float fold=grain.z+2.4*sin(grain.x*.62+grain.y*.41+grain.z*.16);
 float weaveLight=sin(fold)*.021+sin(.38*fold)*.034;
 tone*=1.+weaveLight*(1.-smoothstep(.01,.18,gloss))*(1.-smoothstep(.55,3.,fwidth(fold)));
 float rim=fifth(1.-clamp(dot(v,n),0.,1.));
 tone+=vec3(.68,.835,1.)*(.075+.22*gloss)*rim;
 if(gloss>.9){
   float height=r.z+.068*sin(r.x*7.+r.y*8.)+.027*sin(r.x*14.-r.y*17.);
   vec3 mirror=mix(base,vec3(1.),rim);
   tone=mirror*mix(.18,1.48,smoothstep(-.04,.03,height))+key*lamp;
   tone+=.51*pow(max(0.,1.-abs(height*.86)),6.)*vec3(.72,.88,1.);
   tone+=vec3(1.,.88,.69)*.52*(1.-smoothstep(-.85,-.69,height));
 }
 vec3 display=acesDisplay(1.25*tone);
 // Retain the selected uniform colour in very dark fabric.
 outputColor=vec4(mix(display,sqrt(max(vec3(0.),tone)),.46*(1.-smoothstep(.0,.25,max(tone.r,max(tone.g,tone.b))))),1.);
}
`;

// Only the fast articulated parts expose an edge at earlier points in
// the shutter interval. Use the previous camera as well as the old pose,
// so following a steady rider produces no streak in the direction of travel.
const sweepVertex =
  header +
  cameraUniforms +
  project +
  `
layout(location=0)in vec3 localP;
layout(location=2)in vec4 cloth;
layout(location=3)in float joint;
uniform mat4 previousClip, previousBones[18], bones[18];
uniform vec3 dye[8];
uniform float shutter;
uniform vec2 viewport;
out vec4 tint;
void main(){
 int i=int(joint);
 vec4 p=vec4(localP,1.);
 vec4 here=project((bones[i]*p).xyz);
 vec4 prior=previousClip*previousBones[i]*p;
 vec2 pixels=.5*viewport*(prior.xy/max(.5,prior.w)-here.xy/max(.5,here.w))*shutter;
 float d=length(pixels);
 float exposure=(float(gl_InstanceID)+1.)/3.;
 float fade=smoothstep(.36,1.56,d)*(1.-smoothstep(8.,21.,d));
 fade*=step(.58,min(here.w,prior.w));
 vec2 shift=pixels*min(1.,3.4/max(.001,d))*exposure;
 gl_Position=here;
 gl_Position.xy+=shift*(2.*here.w)/viewport;
 vec3 color=cloth.r<0.?dye[int(-cloth.r-1.)]:cloth.rgb;
 tint=vec4(color*.79,fade*(.155-.095*exposure));
}
`;
const sweepFragment =
  header +
  `
in vec4 tint;
out vec4 outputColor;
void main(){outputColor=tint;}
`;

function equipment(kit: Kit, board: boolean) {
  const data = sew(board);
  const indices: number[] = [];
  // Reuse the authored triangles and their exact joint bindings.
  for (let k = 0; k < data.length; k += 33) {
    const joint = data[k + 10],
      i = k / 11;
    if (
      joint === B.base ||
      joint === B.left ||
      joint === B.right ||
      joint === B.left + 6 ||
      joint === B.right + 6 ||
      joint === B.left + 5 ||
      joint === B.right + 5
    )
      indices.push(i, i + 1, i + 2);
  }
  return kit.buffer(
    [3, 3, 4, 1],
    data,
    false,
    data.length / 11 <= 65536 ? new Uint16Array(indices) : undefined,
  );
}

const axis: XYZ = [0, 0, 1];
export function rig() {
  const bones = new Float32Array(18 * 16);
  return function pose(
    run: Downhill,
    p: Sample,
    o: Outfit,
    angle: number,
    tilt: number,
    bank: number,
    idle: number,
    seated = 0,
  ) {
    const { sin, cos } = Math;
    const right: XYZ = [cos(angle), -sin(angle), 0];
    const ahead: XYZ = [sin(angle) * cos(tilt), cos(angle) * cos(tilt), -sin(tilt)];
    const up = cross(right, ahead);
    const side = add([0, 0, 0], right, cos(bank));
    const xDir = add(side, up, sin(bank)),
      zDir = cross(xDir, ahead);
    const center: XYZ = [p.x, p.y, p.z + 0.035 + run.jump];
    // Compose directly into the persistent palette. No per-bone matrix arrays.
    function column(index: number, [x, y, z]: XYZ, translation = false) {
      for (let j = 0; j < 3; j++)
        bones[index + j] = xDir[j] * x + ahead[j] * y + zDir[j] * z + (translation ? center[j] : 0);
      bones[index + 3] = +translation;
    }
    function bind(i: number, pos: XYZ, x: XYZ, y: XYZ, z: XYZ) {
      column(i * 16, x);
      column(i * 16 + 4, y);
      column(i * 16 + 8, z);
      column(i * 16 + 12, pos, true);
    }
    function rotate(i: number, pos: XYZ, yaw: number, pitch = 0, roll = 0) {
      const x: XYZ = [cos(yaw), -sin(yaw), 0],
        y: XYZ = [sin(yaw) * cos(pitch), cos(yaw) * cos(pitch), -sin(pitch)];
      const r = add([x[0] * cos(roll), x[1] * cos(roll), 0], cross(x, y), -sin(roll));
      const z = cross(r, y);
      bind(i, pos, r, y, z);
      return (a: number, b: number, c: number) => add(add(add(pos, r, a), y, b), z, c);
    }
    function span(i: number, origin: XYZ, target: XYZ, len: number) {
      const delta = sub(target, origin),
        d = unit(delta);
      const x = unit(cross(Math.abs(d[1]) > 0.95 ? axis : [0, 1, 0], d));
      bind(i, origin, x, cross(d, x), [delta[0] / len, delta[1] / len, delta[2] / len]);
    }
    const board = o.sport === "board",
      lead = o.stance === "regular" ? 1 : -1;
    const speed = clamp(run.speed / 12, 0, 1);
    const lean = run.edge,
      grip = Math.abs(lean),
      jump = Math.min(1, run.jump * 1.3);
    const tuck = run.tuck + 0.45 * jump;
    // As speed builds, fold at the hips, keep the eyes downhill and
    // bring the grips in. Open the stance again to edge, land or brake.
    const aero =
      run.tuck * clamp((run.speed - 5) / 16, 0, 1) * (1 - 0.52 * grip) * (1 - jump) * (1 - run.brake);
    const gait =
      Math.sin(run.tracking * 1.18) *
      (1 - clamp(run.speed / 7.2, 0, 1)) *
      clamp(run.speed / 2.7, 0, 1) *
      (1 - jump) *
      (1 - run.brake);
    const absorb = Math.sin(run.tracking * 0.43) * speed * (1 - jump) * 0.011;
    const compression =
      0.077 * speed +
      0.086 * grip +
      0.124 * tuck +
      (board ? 0.068 : 0.107) * aero +
      0.096 * run.load +
      0.008 * idle +
      0.062 * run.brake +
      absorb;
    // Keep the centre of mass over the bindings as the running surface
    // pitches. The legs absorb more of the grade than the upper body.
    const pitch = clamp(tilt, -0.33, 0.65);
    const hip: XYZ = [
      lean * (board ? 0.25 : 0.29) + 0.14 * bank,
      mix(-0.083 - 0.091 * tuck - pitch * 0.22, -0.43, seated),
      mix((board ? 0.86 : 0.923) - compression, 0.58, seated),
    ];
    // Sit square on the chair. Both board bindings rotate with the board
    // as the rider stands and points the leading foot down the exit.
    const facing = board ? lead * 1.03 * (1 - seated) : 0;
    const boardYaw = board ? (-lead * seated * Math.PI) / 2 : 0;
    // Solve from planted boots before positioning the torso. Lower the
    // pelvis a little when the outside leg reaches full extension in a turn.
    const legs = [-1, 1].map((s) => {
      const i = s === -1 ? B.left : B.right;
      const foot: XYZ = board
        ? [-sin(boardYaw) * s * lead * 0.281, -cos(boardYaw) * s * lead * 0.281, 0]
        : [s * (0.158 + 0.089 * run.brake + grip * 0.014), s * (lean * 0.097 - gait * 0.093), 0];
      const yaw = board ? boardYaw + lead * 1.49 + s * 0.19 : s * (-0.195 * run.brake + 0.012);
      const boot = rotate(i, foot, yaw, 0, lean * (board ? 0.025 : 0.28));
      const shin = boot(0, -0.023, 0.204);
      const socket = add(hip, [cos(facing) * s, -sin(facing) * s, 0], 0.096);
      const horizontal2 = (socket[0] - shin[0]) ** 2 + (socket[1] - shin[1]) ** 2;
      hip[2] = Math.min(hip[2], shin[2] + Math.sqrt(Math.max(0, 0.788 ** 2 - horizontal2)));
      return { i, s, shin, socket, yaw };
    });
    const torsoYaw =
      facing * (0.67 - 0.13 * aero) - lean * (board ? 0.24 : 0.21) + (board ? 0 : gait * 0.048);
    const torso = rotate(
      B.torso,
      hip,
      torsoYaw,
      0.197 + speed * 0.16 + 0.46 * tuck + (board ? 0.123 : 0.302) * aero + 0.08 * grip - pitch * 0.64,
      0.23 * lean - 0.44 * bank,
    );
    rotate(B.hip, hip, facing);
    rotate(
      B.head,
      torso(0, 0.009, 0.589),
      facing * 0.11 + lean * 0.23,
      0.026 + 0.23 * tuck - 0.104 * aero - pitch * 0.75,
      0.11 * lean - 0.56 * bank,
    );
    rotate(B.base, [0, 0, 0], boardYaw, 0, lean * 0.35);
    for (const { s, i, shin, socket, yaw } of legs) {
      socket[2] = hip[2];
      const bend: XYZ = board ? [sin(yaw), cos(yaw) - s * lead * 0.16, 0] : [0.31 * lean + 0.084 * s, 1, 0];
      const { joint: knee } = solveLimb(socket, shin, bend, 0.41, 0.38);
      span(i + 1, shin, knee, 0.38);
      span(i + 2, knee, socket, 0.41);
      const high = board ? 0.055 + 0.117 * speed + 0.17 * jump - s * lead * 0.033 : 0.05 * jump,
        flair = -lean * s * 0.083;
      const reach = board ? 0.4 + 0.093 * speed + 0.06 * jump : 0.34;
      const plant = board ? 0 : s * (0.127 * gait + lean * 0.08);
      const shoulder = torso(s * 0.198, 0, 0.407);
      const gripTarget = torso(
        s * (board ? reach + 0.094 : 0.333 + grip * 0.05 - tuck * 0.113) - lean * 0.05,
        (board ? 0.203 - s * lead * 0.065 : 0.254) - 0.095 * tuck + plant,
        (board ? -0.052 : 0.055) + high + 0.115 * tuck + flair,
      );
      if (board) {
        // Balance over the board, with the leading arm over the front knee.
        gripTarget[0] = mix(gripTarget[0], hip[0] + 0.147 + 0.128 * s, aero);
        gripTarget[1] = mix(gripTarget[1], hip[1] + 0.178 - 0.44 * s * lead, aero);
        gripTarget[2] = mix(gripTarget[2], hip[2] + 0.069 + 0.038 * s * lead, aero);
      } else {
        gripTarget[0] = mix(gripTarget[0], hip[0] + s * 0.132, aero);
        gripTarget[1] = mix(gripTarget[1], hip[1] + 0.695, aero);
        gripTarget[2] = mix(gripTarget[2], hip[2] + 0.286, aero);
      }
      gripTarget[0] = mix(gripTarget[0], s * 0.31, seated);
      gripTarget[1] = mix(gripTarget[1], 0.024, seated);
      gripTarget[2] = mix(gripTarget[2], 0.762, seated);
      const elbowOut = sub(torso(s * (0.4 - 0.133 * aero), -0.21 - 0.16 * tuck, 0.18), shoulder);
      elbowOut[2] -= 0.62 * aero;
      const { joint: elbow, end: hand } = solveLimb(shoulder, gripTarget, elbowOut, 0.312, 0.245);
      span(i + 3, shoulder, elbow, 0.312);
      span(i + 4, elbow, hand, 0.245);
      span(i + 5, hand, add(hand, [s * 0.022, 0.093, -0.095]), 0.13);
      if (!board)
        span(
          i + 6,
          hand,
          add(hand, [
            s * (0.166 + grip * 0.108 + 0.143 * aero),
            mix(mix(-0.55 - 0.29 * tuck + plant * 0.78 - jump * 0.26, -0.94, aero), 0.77, seated),
            mix(mix(-0.805 + 0.169 * tuck - plant * 0.43 + jump * 0.26, -0.145, aero), -0.57, seated),
          ]),
          1,
        );
    }
    return bones;
  };
}

export function athlete(kit: Kit) {
  const program = kit.program(vert, frag),
    pose = rig();
  const ski = equipment(kit, false);
  const sweep = kit.program(sweepVertex, sweepFragment);
  const previousBones = new Float32Array(18 * 16);
  let previousSport = "";
  let board: typeof ski | undefined,
    last = "",
    dye: Float32Array;
  return (
    params: Uniforms,
    run: Downhill,
    p: Sample,
    o: Outfit,
    angle: number,
    tilt: number,
    bank: number,
    idle: number,
    seated = 0,
  ) => {
    const gear = o.sport === "board" ? (board ??= equipment(kit, true)) : ski;
    const key = [o.shell, o.pants, o.helmet, o.lens].join("/");
    if (key !== last) {
      dye = scheme(o);
      last = key;
    }
    const bones = pose(run, p, o, angle, tilt, bank, idle, seated);
    if (!params.flurry) {
      program({ ...params, dye, bones, shade: 1 });
      gear.draw();
    }
    program({ ...params, dye, bones, shade: 0 });
    gear.draw();
    if (params.shutter && previousSport === o.sport && !params.helmet && run.speed > 2) {
      const g = kit.g;
      g.enable(g.BLEND);
      g.depthMask(false);
      g.blendFunc(g.SRC_ALPHA, g.ONE_MINUS_SRC_ALPHA);
      sweep({ ...params, dye, bones, previousBones });
      gear.instances(3);
      g.depthMask(true);
      g.disable(g.BLEND);
    }
    previousBones.set(bones);
    previousSport = o.sport;
  };
}
