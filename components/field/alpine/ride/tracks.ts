import type { Sample } from "./course";
import { header, project, cameraUniforms, type Kit, type Uniforms } from "./gl";
import type { Downhill } from "./physics";

// Retain contacts rather than triangles. An instance joins consecutive
// contacts. The vertex shader makes a narrow trough with a raised lip on
// the loaded edge. No CPU tessellation or array shifts during a descent.
const count = 56;
export function contactTrail() {
  const contact = new Float32Array(count * 4);
  const cut = new Float32Array(count * 4);
  let last = 0,
    reset = -1,
    head = 0,
    length = 0,
    previous: Downhill | undefined;
  const result = { contact, cut, head, length };
  return (run: Downhill, p: Sample, yaw: number, bank: number) => {
    const at = run.tracking;
    if (run !== previous || reset !== run.cameraReset || at < last || !at) {
      previous = run;
      reset = run.cameraReset;
      head = length = last = 0;
    }
    if (at - last > 0.43) {
      const i = head * 4;
      contact[i] = p.x;
      contact[i + 1] = p.y;
      contact[i + 2] = p.z + 0.032;
      contact[i + 3] = at;
      cut[i] = yaw;
      cut[i + 1] = bank;
      cut[i + 2] = run.edge;
      cut[i + 3] =
        run.jump > 0.08
          ? -1
          : run.sport === "board"
            ? 0
            : 0.158 + 0.089 * run.brake + 0.014 * Math.abs(run.edge);
      last = at;
      head = (head + 1) % count;
      length = Math.min(count, length + 1);
      result.head = head;
      result.length = length;
    }
    return length > 1 ? result : undefined;
  };
}
const vertex =
  header +
  cameraUniforms +
  project +
  `
uniform vec4 contact[${count}],cut[${count}];
uniform int head;
uniform float progress,board;
out vec4 groove;
void main(){
 int j=(head+${count}-1-gl_InstanceID/2)%${count}, i=(j+${count}-1)%${count};
 float side=gl_InstanceID%2==0?1.:-1.;
 if(min(cut[i].w,cut[j].w)<0. || (board>.5 && side<0.)){
  gl_Position=vec4(2.,2.,2.,1.);
  groove=vec4(0.);return;
 }
 int k=(gl_VertexID&1)==0 ? i : j;
 float edge=float(gl_VertexID/2)-1.;
 vec4 shoe=cut[k];
 float load=abs(shoe.z);
 float fade=1.-smoothstep(5.,24.,max(0.,progress-contact[k].w));
 vec3 lateral=vec3(cos(shoe.x)*cos(shoe.y),-sin(shoe.x)*cos(shoe.y),sin(shoe.y));
 float offset=side*shoe.w+edge*mix(.061,.143,board);
 vec3 surface=contact[k].xyz+lateral*offset;
 surface.z+=abs(edge)*(.009+.013*load);
 gl_Position=project(surface);
 groove=vec4(edge,shoe.z,fade,dot(lateral,sun));
}
`;
const fragment =
  header +
  `
in vec4 groove;
out vec4 mark;
void main(){
 float x=groove.x;
 float lip=smoothstep(.53,.85,abs(x));
 float compression=.24+.155*abs(groove.y);
 vec3 frost=mix(vec3(.72,.85,.97),vec3(.99),.5+.5*x*groove.w);
 float a=mix(compression,.24+.14*max(0.,-groove.y*x),lip);
 mark=vec4(mix(vec3(.164,.29,.43),frost,lip),a*groove.z*(1.-smoothstep(.8,1.,abs(x))));
}
`;

export function grooves(kit: Kit) {
  const g = kit.g,
    draw = kit.program(vertex, fragment),
    history = contactTrail();
  return (u: Uniforms, r: Downhill, p: Sample, yaw: number, bank: number) => {
    const past = history(r, p, yaw, bank);
    if (!past) return;
    draw({
      ...u,
      head: past.head,
      contact: past.contact,
      cut: past.cut,
      progress: r.tracking,
      board: +(r.sport === "board"),
    });
    g.depthMask(false);
    g.drawArraysInstanced(g.TRIANGLE_STRIP, 0, 6, (past.length - 1) * 2);
    g.depthMask(true);
  };
}
