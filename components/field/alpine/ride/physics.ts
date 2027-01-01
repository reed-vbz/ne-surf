import { medalCount, minimumRideMs, RIDE_MAX_MPS } from "@/lib/crew/rider";
import { type Course, clamp, mix, type Line } from "./course";
import { Glide, type Mountain } from "./mountain";
import { sectionAt } from "./descent";
import type { Flight } from "./flight";
import { landingStrip, prepareUnload, UNLOAD_SECONDS } from "./unload";

export type Sport = "ski" | "board";
export type Mode = "explore" | "gates";
export type Controls = { steer: number; tuck: boolean; brake: boolean; jump: boolean };
export type Phase = "ready" | "start" | "riding" | "paused" | "finish";
export const still = (): Controls => ({ steer: 0, tuck: false, brake: false, jump: false });
const HZ = 90;
function bankRecovery(edge: number, speed: number) {
  return edge > 0.72 ? (3.8 - speed) * 1.8 : -40;
}
const response = (v: number, end: number, k: number) => mix(v, end, 1 - Math.exp(-k / HZ));

/** One clock, expressed in metres/seconds. Render cadence and auto-pause
 * can't fast-forward an unattended rider or skip an entire gate. */
export class Downhill {
  phase: Phase = "ready";
  mode: Mode = "explore";
  sport: Sport = "ski";
  input = still();
  s = 0;
  offset = 0;
  speed = 0;
  lateral = 0;
  lean = 0;
  tuck = 0;
  brake = 0;
  seconds = 0;
  maxSpeed = 0;
  jump = 0;
  airborne = 0;
  spin = 0;
  load = 0;
  countdown = 0;
  gate = 0;
  streak = 0;
  hits = 0;
  score = 0;
  bestChain = 0;
  bonus = 0;
  toast = "";
  feedback = 0;
  good = false;
  tracking = 0;
  connected = false;
  split?: { line: Line; timeMs: number };
  perfect = 0;
  private phaseBefore: Phase = "ready";
  private carry = 0;
  private onEdge = false;
  private spinDir = 0;
  private duration = 0;
  glide?: Glide;
  flight?: Flight;
  dropIn = false;
  cameraReset = 0;
  private readonly terminal;
  constructor(
    public course: Course,
    readonly mountain?: Mountain,
  ) {
    this.terminal = mountain && prepareUnload(mountain.model, course);
  }
  get unloading() {
    return !!this.terminal && !this.dropIn && !this.flight && (this.phase === "ready" || this.countdown > 0);
  }
  landing() {
    return landingStrip(this.course, this.terminal?.turn);
  }
  get departure() {
    if (!this.unloading) return;
    return this.terminal!.at(this.phase === "ready" ? 0 : UNLOAD_SECONDS - this.countdown);
  }
  get position() {
    return this.glide?.position ?? this.course.sample(this.s, this.offset);
  }
  get edge() {
    return this.glide ? clamp(this.lean * 0.58 + this.glide.bank * 0.52, -1, 1) : this.lean;
  }
  get eligible() {
    return (
      !this.course.descent &&
      (!this.glide || this.glide.full) &&
      Math.round(this.seconds * 1000) >= minimumRideMs(this.course.line.length)
    );
  }
  get section() {
    return sectionAt(this.course, this.s);
  }
  get reachedBase() {
    return (
      this.phase === "finish" &&
      this.mode === "explore" &&
      this.s >= this.course.line.length &&
      (this.course.descent?.base ?? !!this.mountain?.descents.atBase(this.course.line.end))
    );
  }
  junction(line: Line) {
    if (!this.glide || this.phase !== "riding") return;
    this.glide.follow(line);
    this.joined();
  }
  private joined() {
    const g = this.glide!;
    this.connected = true;
    this.course = g.course;
    this.s = g.s;
    this.offset = g.offset;
    this.notice(g.course.line.name);
  }
  recover() {
    if (!this.glide || this.mode !== "explore" || this.phase !== "paused" || this.unloading) return;
    this.glide.recover();
    this.cameraReset++;
    this.joined();
    this.speed = 3;
    this.load = this.lean = this.lateral = this.airborne = this.jump = this.spin = this.brake = this.tuck = 0;
    this.notice("Back on trail");
  }
  start(skip = false) {
    this.input = still();
    if (this.mode === "explore" && this.mountain) {
      if (!this.course.descent) this.course = this.mountain.descents.course(this.course.line);
      this.glide = new Glide(this.mountain, this.course, this.s);
    }
    this.speed = skip ? 6 : 2.4;
    this.countdown = skip ? 0 : this.terminal && !this.dropIn ? UNLOAD_SECONDS : 1.75;
    this.phase = skip ? "riding" : "start";
  }
  inherit(previous: Downhill) {
    this.connected = true;
    this.sport = previous.sport;
    this.start(true);
    this.speed = Math.min(previous.speed, RIDE_MAX_MPS);
    this.maxSpeed = this.speed;
    this.lean = previous.lean;
    this.brake = previous.brake;
    this.tuck = previous.tuck;
    this.lateral = previous.lateral * 0.6;
    this.jump = previous.jump;
    this.airborne = previous.airborne;
    this.duration = previous.duration;
    this.spinDir = previous.spinDir;
    this.spin = previous.spin;
    this.load = previous.load;
    this.notice("Trail joined");
  }
  pause() {
    if (this.phase !== "riding" && this.phase !== "start") return;
    this.phaseBefore = this.phase;
    this.phase = "paused";
    this.input = still();
  }
  resume() {
    if (this.phase === "paused") {
      this.phase = this.phaseBefore;
      this.input = still();
    }
  }
  private notice(text: string, good = true) {
    this.toast = text;
    this.feedback = 1.12;
    this.good = good;
  }
  get total() {
    return this.bonus + this.score;
  }
  get medals() {
    const count = this.course.gates.length;
    if (!count || this.mode === "explore") return 0;
    return medalCount(this.hits, count);
  }
  update(dt: number) {
    if (this.phase === "start") {
      this.countdown = Math.max(0, this.countdown - clamp(dt, 0, 0.12));
      if (this.countdown <= 0) {
        this.phase = "riding";
        this.notice("Go");
      }
      return;
    }
    if (this.phase !== "riding") return;
    this.carry += clamp(dt, 0, 0.12);
    while (this.carry >= 1 / HZ && this.phase === "riding") {
      this.carry -= 1 / HZ;
      this.tick();
    }
  }
  private tick() {
    const i = this.input,
      c = this.course;
    const airborne = this.airborne > 0;
    this.seconds += 1 / HZ;
    this.feedback = Math.max(0, this.feedback - 1 / HZ);
    const steer = clamp(i.steer, -1, 1);
    const board = this.sport === "board";
    const reverse = this.lean * steer < 0;
    this.lean = response(this.lean, steer, reverse ? 15 : board ? 8.4 : 10.7);
    this.brake = response(this.brake, +i.brake, 11);
    this.tuck = response(this.tuck, +(i.tuck && !i.brake), 6);
    const p = this.position;
    // Gravity, tuck drag and edge loss. On short flats the rider pushes
    // with poles/a skate. A continuous brake still brings them to a stop.
    const edge = this.glide ? 0 : Math.abs(this.offset) / c.width;
    const powder = this.glide ? clamp((this.glide.gap - c.width) / 8, 0, 1) : 0;
    // Balancing for the game: a full straight tuck needs a sustained
    // pitch above ~25 degrees to reach 65 mph. Gravity still supplies
    // the acceleration. A committed carve opens up the rider's stance.
    const edgeLoad = this.edge ** 2;
    const streamlined = this.tuck * (1 - 0.42 * edgeLoad);
    const resistance = mix(0.018, 0.00455, streamlined) * this.speed * this.speed;
    const push = clamp((7.2 - this.speed) / 2.7, 0, 1) * (1 - this.brake);
    const drive = 9.81 * Math.sin(p.slope) + push * 5.5;
    const loss =
      (0.44 + 1.15 * powder + edgeLoad * 1.23 + Math.max(0, edge - 0.79) * 19) * (1 - this.tuck * 0.19);
    // Help the rider skate off a bank even where a surveyed trail rolls
    // briefly uphill. A deliberate braking input always takes priority.
    const free = drive - (loss + resistance);
    const assist = bankRecovery(edge, this.speed) * (1 - this.brake);
    const skate = (3.2 - this.speed) * (1 - this.brake);
    const accel = airborne ? -0.7 : Math.max(free, assist, skate) - this.brake * 16;
    this.speed = clamp(this.speed + accel / HZ, 0, RIDE_MAX_MPS);
    this.maxSpeed = Math.max(this.speed, this.maxSpeed);
    const sideMax = this.glide ? 0 : Math.min(7.2, this.speed * 0.7) * (1 - this.tuck * 0.32);
    this.lateral = response(this.lateral, this.lean * sideMax, airborne ? 0.9 : board ? 4.5 : 5.8);
    const previous = this.offset;
    if (!this.glide) this.offset = clamp(this.offset + this.lateral / HZ, -c.width, c.width);
    const bank = !this.glide && Math.abs(this.offset) >= c.width;
    if (bank) {
      this.lateral = 0;
      if (!this.onEdge) {
        this.speed *= 0.76;
        this.streak = 0;
        this.notice("Soft snow", false);
      }
    }
    this.onEdge = bank;
    if (!airborne && i.jump && this.speed > 1.45 && this.load < 0.18) {
      this.duration = 0.67 + Math.min(0.36, this.speed * 0.019);
      this.airborne = this.duration;
      this.spinDir = Math.abs(steer) > 0.5 ? Math.sign(steer) : 0;
    }
    i.jump = false;
    this.load = response(this.load, 0, 5.5);
    if (this.airborne > 0) {
      this.airborne = Math.max(0, this.airborne - 1 / HZ);
      const t = 1 - this.airborne / this.duration;
      this.jump = 0.5 * 9.81 * this.duration ** 2 * t * (1 - t);
      this.spin = Math.PI * 2 * this.spinDir * t * t * (3 - 2 * t);
      if (this.airborne === 0) {
        this.spin = 0;
        this.load = 1;
        if (this.spinDir && edge < 0.92) this.notice("360° landed");
      }
    }
    this.tracking += this.speed / HZ;
    if (this.glide) {
      const previousS = this.s;
      const done = this.glide.move(1 / HZ, this.speed, steer, this.lean, airborne, board);
      this.s = this.glide.s;
      this.offset = this.glide.offset;
      if (c !== this.glide.course) this.joined();
      else if (c.descent) {
        const { start } = c.descent;
        // The score service knows only catalogued trails. Capture the first
        // uninterrupted split once. Never send a composite time or a lift ID.
        if (
          !this.split &&
          this.glide.full &&
          !this.connected &&
          !("kind" in start) &&
          previousS < start.length &&
          this.s >= start.length
        ) {
          const timeMs = Math.round(this.seconds * 1000);
          if (timeMs >= minimumRideMs(start.length)) this.split = { line: start, timeMs };
        }
        const here = this.section;
        if (here && here.at > previousS && here.line) this.notice(here.line.name);
      }
      if (done) {
        this.phase = "finish";
        this.input = still();
      }
      return;
    }
    const before = this.s;
    const velocity = Math.max(0, this.speed * this.speed - this.lateral * this.lateral);
    this.s = Math.min(c.line.length, this.s + (Math.sqrt(velocity) * Math.cos(p.slope)) / HZ);
    const gate = c.gates[this.gate];
    if (gate && this.mode === "gates" && this.s >= gate.at) {
      const f = clamp((gate.at - before) / Math.max(this.s - before, 0.00001), 0, 1);
      const miss = Math.abs(mix(previous, this.offset, f) - gate.offset);
      this.gate++;
      if (miss <= gate.radius) {
        this.hits++;
        this.streak++;
        this.bestChain = Math.max(this.bestChain, this.streak);
        const center = miss < gate.radius * 0.38;
        if (center) this.perfect++;
        const points = (center ? 150 : 100) + Math.min(5, this.streak - 1) * 20;
        this.score += points;
        this.notice((center ? "Perfect" : "Clean") + "  +" + points);
      } else {
        this.streak = 0;
        this.notice("Missed gate", false);
      }
    }
    if (this.s >= c.line.length) {
      this.input = still();
      this.phase = "finish";
      if (this.mode === "gates")
        this.bonus = Math.round(3 * this.hits * Math.min(22, this.tracking / this.seconds));
    }
  }
}
