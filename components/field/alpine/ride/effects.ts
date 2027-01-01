import { clamp } from "./course";
import { RIDE_MAX_MPS } from "@/lib/crew/rider";
import type { Downhill } from "./physics";

type Motion = Pick<Downhill, "speed" | "brake" | "tuck" | "lean" | "airborne" | "load" | "sport">;

// Friction and air pressure. No soundtrack, network, media permissions or
// audio thread unless the player explicitly enables effects.
export function mixFor(r: Motion) {
  const v = clamp(r.speed / 22, 0, 1),
    edge = clamp(0.8 * Math.abs(r.lean) + r.brake, 0, 1);
  const contact = r.airborne > 0 ? 0 : Math.min(1, v * 6);
  return {
    windHz: 360 + 540 * (clamp(r.speed, 0, RIDE_MAX_MPS) / 22),
    wind: (0.01 + 0.44 * v * v) * (1 - 0.2 * r.tuck),
    cutHz: (r.sport === "board" ? 970 : 1310) + 1260 * v + 650 * edge,
    cut: contact * (0.023 + v * 0.022 + edge * 0.19 + 0.14 * r.load),
    pack: Math.min(0.68, r.load * 0.53 + contact * edge * 0.12),
  };
}

// Three short, filtered bands of one loop. Gate impacts use a brief burst
// of the same noise, with no node allocation or scheduling per render.
function start(c: AudioContext) {
  const out = c.createGain();
  out.gain.value = 0.66;
  out.connect(c.destination);
  const source = c.createBufferSource();
  const sound = c.createBuffer(1, c.sampleRate * 2, c.sampleRate);
  const data = sound.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  source.buffer = sound;
  source.loop = true;
  function band(hz: number, q: number) {
    const filter = c.createBiquadFilter();
    filter.type = "bandpass";
    filter.Q.value = q;
    filter.frequency.value = hz;
    const volume = c.createGain();
    volume.gain.value = 0;
    source.connect(filter);
    filter.connect(volume);
    volume.connect(out);
    return { volume: volume.gain, hz: filter.frequency };
  }
  const air = band(460, 0.69),
    edge = band(1170, 0.66),
    snow = band(210, 0.8),
    flag = band(2050, 2.6);
  source.start();
  let previous: Downhill | undefined,
    hits = 0,
    next = 0;
  return {
    update(run: Downhill) {
      const now = c.currentTime;
      if (run.phase !== "riding" || now < next) return;
      next = now + 0.035;
      const m = mixFor({
        speed: run.speed,
        brake: run.brake,
        tuck: run.tuck,
        lean: run.edge,
        airborne: run.airborne,
        load: run.load,
        sport: run.sport,
      });
      air.volume.setTargetAtTime(m.wind, now, 0.14);
      air.hz.setTargetAtTime(m.windHz, now, 0.1);
      edge.volume.setTargetAtTime(m.cut, now, 0.041);
      edge.hz.setTargetAtTime(m.cutHz, now, 0.065);
      snow.volume.setTargetAtTime(m.pack, now, 0.041);
      if (previous === run && run.hits > hits) {
        flag.volume.cancelScheduledValues(now);
        flag.volume.setValueAtTime(0.26, now);
        flag.volume.setTargetAtTime(0, now + 0.008, 0.024);
      }
      hits = run.hits;
      previous = run;
    },
    wake() {
      return c.resume();
    },
    quiet() {
      for (const b of [air, edge, snow, flag]) {
        b.volume.cancelScheduledValues(c.currentTime);
        b.volume.setValueAtTime(0, c.currentTime);
      }
      void c.suspend().catch(() => {});
    },
  };
}
export function effects(changed: () => void) {
  let session: { context: AudioContext; voice: ReturnType<typeof start> } | undefined;
  let unavailable = false;
  function release() {
    const active = session;
    session = undefined;
    if (active) void active.context.close().catch(() => {});
  }
  function wake() {
    const current = session;
    if (!current) return;
    void current.voice.wake().catch(() => {
      if (session === current) {
        release();
        unavailable = true;
        changed();
      }
    });
  }
  return {
    get enabled() {
      return !!session;
    },
    get unavailable() {
      return unavailable;
    },
    toggle() {
      if (session) {
        release();
        changed();
        return;
      }
      let context: AudioContext | undefined;
      try {
        context = new AudioContext({ latencyHint: "interactive" });
        session = { context, voice: start(context) };
        wake();
      } catch {
        if (context) void context.close().catch(() => {});
        unavailable = true;
      }
      changed();
    },
    tick(r: Downhill) {
      session?.voice.update(r);
    },
    wake,
    quiet() {
      session?.voice.quiet();
    },
    destroy: release,
  };
}
