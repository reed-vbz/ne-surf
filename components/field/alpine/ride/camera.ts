import { RIDE_MAX_MPS } from "@/lib/crew/rider";
import { clamp, mix, turn, type Sample, type Survey, type XYZ } from "./course";
import type { Downhill } from "./physics";
import { blendView, overhead } from "./flight";
import { add, cross, unit, type View } from "./gl";

const ease = (f: number) => clamp(f, 0, 1) ** 2 * (3 - 2 * clamp(f, 0, 1));
function bearing(p: Sample) {
  return Math.atan2(p.dx, p.dy);
}
export type Fitting = { top: number; bottom: number; left: number; right: number };
export function chase(m: Survey) {
  let yaw = 0,
    tilt = 0,
    angle = 0,
    eyeZ = 0,
    wide = 0,
    helmetMix = 0,
    reset = 0,
    slopeRoll = 0,
    slopePitch = 0;
  let last: Downhill | undefined;
  return function camera(
    run: Downhill,
    w: number,
    h: number,
    dt: number,
    spin: number,
    lens: number,
    fitting?: Fitting,
  ) {
    const c = run.course,
      departure = run.departure,
      p = departure?.p ?? run.position;
    const fresh = last !== run || reset !== run.cameraReset;
    reset = run.cameraReset;
    last = run;
    const ready = run.phase === "ready";
    const entered = departure
      ? ease(departure.progress * 1.52)
      : run.dropIn
        ? 1
        : ready
          ? 0
          : run.countdown > 0
            ? ease((1.75 - run.countdown) / 1.25)
            : 1;
    const onMenu = 1 - entered;
    const a = c.sample(run.s - 6),
      b = c.sample(run.s + clamp(12 + run.speed * 0.85, 12, 32));
    const lineHeading = Math.atan2(b.x - a.x, b.y - a.y);
    const face = bearing(p);
    const riding = !!run.glide;
    const viewGoal = departure
      ? bearing(c.points[0])
      : riding
        ? face + run.edge * 0.09
        : lineHeading + clamp(turn(lineHeading, face), -0.52, 0.52) * 0.38;
    const lerp = (k: number) => (fresh || ready ? 1 : 1 - Math.exp(-dt * k));
    yaw += turn(yaw, viewGoal) * lerp(riding ? 8.2 : 6.45);
    const skid = Math.atan2(run.lateral, Math.max(4, run.speed));
    const correction =
      turn(angle, face + skid * 0.74 + run.edge * 0.11 + (riding ? run.brake * 0.24 * run.edge : 0)) *
      lerp(13);
    // Some landings turn almost 180 degrees. Rotate the skis progressively
    // through a tight hairpin and keep the same filter at control handoff.
    angle += departure && !ready && !fresh ? clamp(correction, -5.5 * dt, 5.5 * dt) : correction;
    const slope =
      departure || riding ? p.slope : Math.atan2(a.z - b.z, Math.max(1, Math.hypot(b.x - a.x, b.y - a.y)));
    tilt = mix(tilt, clamp(slope, -0.18, 0.89), lerp(4.3));
    const portrait = w < h * 0.96;
    const compact = h < 460;
    wide = mix(wide, +(lens === 1), lerp(8));
    const distance = mix(6.25, 10.9, wide);
    const follow = mix(
      departure ? (portrait ? 3.64 : 4.16) : portrait ? 3.1 : 3.76,
      distance + 0.068 * run.speed,
      entered,
    );
    let heading = yaw + (riding ? 0 : clamp(-run.offset * 0.019, -0.15, 0.15) * entered);
    if (departure) {
      // Orbit the whole occupied lift in the fitting room. Leave the
      // athlete planted on the cushion, then follow them down the ramp.
      const { dx, dy, side } = departure.station;
      const arrival = Math.atan2(dx, dy) + Math.PI + side * 0.65;
      heading =
        arrival + turn(arrival, yaw) * ease((departure.progress - 0.1) / 0.86) - turn(0, spin) * onMenu;
    }
    const right: XYZ = [Math.cos(heading), -Math.sin(heading), 0];
    const ahead: XYZ = [Math.sin(heading), Math.cos(heading), 0];
    const groundAngle = clamp(tilt, -0.15, 0.88);
    const above = mix(0.11, mix(0.312, 0.48, wide) + run.brake * 0.036, entered);
    const back = follow * Math.cos(groundAngle + above);
    const seat = departure?.seated ?? 0;
    const body: XYZ = [
      p.x - p.dx * 0.32 * seat,
      p.y - p.dy * 0.32 * seat,
      p.z + 0.84 - 0.17 * seat + run.jump * 0.24,
    ];
    const xy = add(body, ahead, -back);
    // Keep both the camera and the line of sight above abrupt relief.
    let floor = body[2] + follow * Math.sin(groundAngle + above);
    for (let i = 2; i <= 6; i++) {
      const f = i / 6;
      const ground = m.height(body[0] - ahead[0] * back * f, body[1] - ahead[1] * back * f);
      floor = Math.max(floor, body[2] + (ground - body[2] + 0.25 + f * (ready ? 0.71 : 1.38)) / f);
    }
    const original = floor;
    eyeZ = mix(eyeZ, original, lerp(14));
    eyeZ = clamp(eyeZ, floor - 0.19, floor + 0.23);
    xy[2] = eyeZ;
    const peek = Math.atan2(xy[2] - body[2], back);
    const tiltDown = peek - ((portrait ? 0.243 : 0.174) + wide * 0.017) * entered;
    const forward: XYZ = [
      Math.sin(heading) * Math.cos(tiltDown),
      Math.cos(heading) * Math.cos(tiltDown),
      -Math.sin(tiltDown),
    ];
    const banked = unit(add(right, cross(right, forward), -run.edge * 0.029 * entered));
    const up = unit(cross(banked, forward));
    const frame = fitting && onMenu > 0 ? fitting : null;
    const maxFocal = frame
      ? Math.max(95, (frame.bottom - frame.top - 8) * (portrait ? 1.38 : 1.57))
      : Infinity;
    const focal = mix(
      Math.min(maxFocal, h * (portrait ? 0.713 : 1.016)),
      h * (portrait ? 0.74 : 0.862) * (1 - run.tuck * 0.037 - clamp(run.speed / RIDE_MAX_MPS, 0, 1) * 0.045),
      entered,
    );
    const centerY = frame ? (frame.top + frame.bottom) / 2 : portrait ? h * 0.315 : h * 0.515;
    const off = mix(centerY, h * (portrait && h < 690 ? 0.45 : 0.5), entered);
    const shift =
      onMenu *
      (frame ? (w - frame.right - frame.left) / 2 : portrait ? 0 : Math.min(w * 0.229, compact ? 162 : 256));
    const pan = Math.atan2(shift, focal);
    const aim = unit(add(forward, right, Math.tan(pan)));
    let view: View = { eye: xy, right: unit(cross(aim, up)), up, forward: aim, w, h, off, f: focal };
    // Optional eye-level scouting view. Follow the trail ahead without
    // inheriting an airborne spin, a steep cross-slope or head bob.
    const helmet = lens === 2 && entered >= 1 && !departure;
    helmetMix = mix(helmetMix, +helmet, lerp(10.5));
    if (helmetMix > 0.01) {
      const lead = heading + clamp(turn(heading, face), -0.92, 0.92) * 0.42 + run.lean * 0.105;
      const pitch = clamp(tilt + 0.112, -0.025, 0.897);
      const look: XYZ = [
        Math.sin(lead) * Math.cos(pitch),
        Math.cos(lead) * Math.cos(pitch),
        -Math.sin(pitch),
      ];
      const side: XYZ = [Math.cos(lead), -Math.sin(lead), 0];
      const top = cross(side, look);
      const bank = run.lean * 0.045;
      const followView = { ...view };
      view.right = unit(add(side, top, -bank));
      view.up = unit(cross(view.right, look));
      view.forward = look;
      view.eye = [
        p.x + 0.09 * p.dx + 0.17 * p.dy * run.lean,
        p.y + 0.09 * p.dy - 0.17 * p.dx * run.lean,
        p.z + 1.51 + run.jump * 0.69 - 0.22 * run.tuck,
      ];
      view.f = h * (portrait ? 0.64 : 0.694) - h * 0.035 * clamp(run.speed / 17, 0, 1);
      view.off = h * 0.47;
      view = blendView(followView, view, ease(helmetMix));
    }
    if (run.flight || (run.dropIn && run.countdown > 0)) {
      const flight = overhead(c, m, run.s, w, h);
      view = run.flight ? flight : blendView(flight, view, ease(1 - run.countdown / 1.16));
    }
    const riderAngle = departure
      ? angle
      : angle + turn(angle, yaw + Math.PI - 0.57 + spin) * onMenu + run.spin;
    const slopeX = (m.height(p.x + 0.64, p.y) - m.height(p.x - 0.64, p.y)) / 1.28;
    const slopeY = (m.height(p.x, p.y + 0.64) - m.height(p.x, p.y - 0.64)) / 1.28;
    const deck = departure?.station.cabin ? 1 - ease((departure.progress - 0.47) / 0.17) : 0;
    const dive = mix(
      clamp(Math.atan(-slopeX * Math.sin(riderAngle) - slopeY * Math.cos(riderAngle)), -0.72, 0.84),
      p.slope,
      deck,
    );
    const roll =
      (1 - deck) *
      clamp(Math.atan(slopeX * Math.cos(riderAngle) - slopeY * Math.sin(riderAngle)), -0.55, 0.55);
    const airborne = clamp(2 * run.jump, 0, 1);
    const grounded = departure ? ease((departure.progress - 0.25) / 0.15) : 1;
    slopePitch = mix(slopePitch, dive * grounded, lerp(22));
    slopeRoll = mix(slopeRoll, roll * grounded, lerp(20));
    return {
      view,
      departure,
      shift,
      p,
      helmet,
      hideBody: helmetMix > 0.78,
      riderAngle,
      dive: mix(clamp(slopePitch, dive * grounded - 0.085, dive * grounded + 0.085), 0.045, airborne),
      roll: mix(clamp(slopeRoll, roll * grounded - 0.08, roll * grounded + 0.08), 0.14 * run.edge, airborne),
    };
  };
}
