import { common } from "../shade.mjs";
import { type XYZ, type Sample, clamp } from "./course";
import type { Downhill } from "./physics";
import { type Uniforms, add, cross, unit, sub, project, header, cameraUniforms, type Kit } from "./gl";
import { type Outfit } from "@/lib/crew/rider";
import { scheme } from "./uniform";
import { sew, B } from "./tailor";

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
 float key=max(0.,dot(light,n))*.64;
 float sky=.15+.16*n.z;
 vec3 fill=vec3(.49,.55,.71)+sky+vec3(.32,.23,.13)*max(-n.z,0.);
 vec3 tone=ink.rgb*(fill+vec3(1.,.892,.714)*key);
 vec3 r=reflect(-v,n);
 // Subtle stitched folds on matte fabric. Cloth coordinates are local
 // to the joint so the detail follows the pose and filters out at range.
 vec3 grain=weave*vec3(51.,63.,128.);
 float fold=grain.z+2.4*sin(grain.x*.62+grain.y*.41+grain.z*.16);
 float weaveLight=sin(fold)*.021+sin(.38*fold)*.034;
 tone*=1.+weaveLight*(1.-smoothstep(.01,.18,gloss))*(1.-smoothstep(.55,3.,fwidth(fold)));
 float rim=pow(1.-clamp(dot(v,n),0.,1.),3.);
 float spec=pow(max(0.,dot(r,light)),10.+gloss*42.);
 tone+=vec3(.83,.938,1.)*(.115+.24*gloss)*rim+spec*(.065+gloss*.75);
 if(gloss>.9){
   float height=r.z+.068*sin(r.x*7.+r.y*8.)+.027*sin(r.x*14.-r.y*17.);
   tone=ink.rgb*mix(.42,1.05,smoothstep(-.04,.03,height));
   tone+=.53*pow(1.-abs(height*.78),5.)*vec3(.72,.88,1.);
   tone+=vec3(1.,.88,.69)*(.52*(1.-smoothstep(-.85,-.69,height))+spec);
 }
 tone=mix(tone,tone*vec3(1.072,.927,.9)+vec3(.041,.027,.052),amber);
 outputColor=vec4(tone,1.);
}
`;

const axis: XYZ = [0, 0, 1];
function rig() {
  const bones = new Float32Array(18 * 16);
  return function pose(
    run: Downhill,
    p: Sample,
    o: Outfit,
    angle: number,
    tilt: number,
    bank: number,
    idle: number,
  ) {
    const { sin, cos } = Math;
    const right: XYZ = [cos(angle), -sin(angle), 0];
    const ahead: XYZ = [sin(angle) * cos(tilt), cos(angle) * cos(tilt), -sin(tilt)];
    const up = cross(right, ahead);
    const side = add([0, 0, 0], right, cos(bank));
    const xDir = add(side, up, sin(bank)),
      zDir = cross(xDir, ahead);
    const center: XYZ = [p.x, p.y, p.z + 0.035 + run.jump];
    const world = ([x, y, z]: XYZ) => add(add(add([0, 0, 0], xDir, x), ahead, y), zDir, z);
    function bind(i: number, pos: XYZ, x: XYZ, y: XYZ, z: XYZ) {
      const origin = add(center, world(pos));
      bones.set([...world(x), 0, ...world(y), 0, ...world(z), 0, ...origin, 1], i * 16);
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
      0.096 * run.load +
      0.008 * idle +
      0.062 * run.brake +
      absorb;
    // Keep the centre of mass over the bindings as the running surface
    // pitches. The legs absorb more of the grade than the upper body.
    const pitch = clamp(tilt, -0.33, 0.65);
    const hip: XYZ = [
      lean * (board ? 0.25 : 0.29) + 0.14 * bank,
      -0.083 - 0.091 * tuck - pitch * 0.22,
      (board ? 0.86 : 0.923) - compression,
    ];
    const facing = board ? lead * 1.03 : 0;
    const torsoYaw = facing * 0.67 - lean * (board ? 0.24 : 0.21) + (board ? 0 : gait * 0.048);
    const torso = rotate(
      B.torso,
      hip,
      torsoYaw,
      0.197 + speed * 0.16 + 0.46 * tuck + 0.08 * grip - pitch * 0.64,
      0.23 * lean - 0.44 * bank,
    );
    rotate(B.hip, hip, facing);
    rotate(
      B.head,
      torso(0, 0.009, 0.589),
      facing * 0.11 + lean * 0.23,
      0.026 + 0.23 * tuck - pitch * 0.75,
      0.11 * lean - 0.56 * bank,
    );
    rotate(B.base, [0, 0, 0], 0, 0, lean * 0.35);
    for (const s of [-1, 1]) {
      const i = s === -1 ? B.left : B.right;
      const foot: XYZ = board
        ? [0, -s * lead * 0.281, 0]
        : [s * (0.158 + 0.089 * run.brake + grip * 0.014), s * (lean * 0.097 - gait * 0.093), 0];
      const boot = rotate(
        i,
        foot,
        board ? lead * 1.49 + s * 0.19 : s * (-0.195 * run.brake + 0.012),
        0,
        lean * (board ? 0.025 : 0.28),
      );
      const shin = boot(0, -0.023, 0.204);
      const knee: XYZ = [
        foot[0] + lean * 0.179 + (board ? lead * (0.073 + compression * 0.55) : 0),
        foot[1] + (board ? s * lead * 0.048 : 0.071 + compression * 0.66),
        0.58 - compression * 0.49 + lean * s * 0.052,
      ];
      span(i + 1, shin, knee, 0.38);
      span(i + 2, knee, add(hip, [Math.cos(facing) * s, -Math.sin(facing) * s, 0], 0.096), 0.41);
      const high = board ? 0.055 + 0.117 * speed + 0.17 * jump - s * lead * 0.033 : 0.05 * jump,
        flair = -lean * s * 0.083;
      const reach = board ? 0.4 + 0.093 * speed + 0.06 * jump : 0.34;
      const plant = board ? 0 : s * (0.127 * gait + lean * 0.08);
      const shoulder = torso(s * 0.198, 0, 0.407);
      const elbow = torso(
        s * (reach + grip * 0.048),
        0.023 - 0.154 * tuck + plant * 0.47,
        0.153 + high + flair,
      );
      const hand = torso(
        s * (board ? reach + 0.094 : 0.333 + grip * 0.05 - tuck * 0.113) - lean * 0.05,
        (board ? 0.203 - s * lead * 0.065 : 0.254) - 0.095 * tuck + plant,
        (board ? -0.052 : 0.055) + high + 0.115 * tuck + flair,
      );
      span(i + 3, shoulder, elbow, 0.312);
      span(i + 4, elbow, hand, 0.245);
      span(i + 5, hand, add(hand, [s * 0.022, 0.093, -0.095]), 0.13);
      if (!board)
        span(
          i + 6,
          hand,
          add(hand, [
            s * (0.166 + grip * 0.108),
            -0.55 - 0.29 * tuck + plant * 0.78 - jump * 0.26,
            -0.805 + 0.169 * tuck - plant * 0.43 + jump * 0.26,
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
  const ski = kit.buffer([3, 3, 4, 1], sew(false));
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
  ) => {
    const gear = o.sport === "board" ? (board ??= kit.buffer([3, 3, 4, 1], sew(true))) : ski;
    const key = [o.shell, o.pants, o.helmet, o.lens].join("/");
    if (key !== last) {
      dye = scheme(o);
      last = key;
    }
    const bones = pose(run, p, o, angle, tilt, bank, idle);
    if (!params.flurry) {
      program({ ...params, dye, bones, shade: 1 });
      gear.draw();
    }
    program({ ...params, dye, bones, shade: 0 });
    gear.draw();
  };
}
