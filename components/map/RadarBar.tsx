"use client";
/**
 * Radar controls, shown while the radar is on: play the last 2 hours, scrub to any frame, see how old the newest scan is,
 * and read the colours (rain by intensity, snow, rain with hail). The same black glass as the other widgets.
 */
import type { Radar } from "@/lib/useRadar";
import Glyph from "@/components/ui/Glyph";

const clock = (t: number) => new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" }).format(new Date(t));

export default function RadarBar({ radar, index, playing, onPlay, onScrub }: {
  radar: Radar; index: number; playing: boolean; onPlay: () => void; onScrub: (i: number) => void;
}) {
  const n = radar.frames.length, i = Math.min(Math.max(0, index), n - 1), f = radar.frames[i];
  const latest = i === n - 1;
  const rain = `linear-gradient(90deg, ${radar.legend.rain.map(([, c]) => c).join(", ")})`;
  const snow = `linear-gradient(90deg, ${radar.legend.snow.map(([, c]) => c).join(", ")})`;
  return (
    <div className="nesurf-radar nesurf-glass" role="group" aria-label="Weather radar">
      <button className="nesurf-radar-play" aria-label={playing ? "Pause radar loop" : "Play the last 2 hours of radar"} onClick={onPlay}>
        {playing
          ? <Glyph name="pause" size={15} />
          : <Glyph name="play" size={15} />}
      </button>
      <div className="nesurf-radar-mid">
        <div className="nesurf-radar-time">
          <b>{f ? clock(f.t) : "—"}</b>
          {latest ? <span className="nesurf-radar-live">Live · {Math.max(0, Math.round(radar.ageMin))} min ago</span> : <span>{Math.round((radar.frames[n - 1].t - f.t) / 60000)} min earlier</span>}
        </div>
        <input className="nesurf-radar-scrub" type="range" min={0} max={Math.max(0, n - 1)} step={1} value={i} aria-label="Radar time"
          aria-valuetext={f ? clock(f.t) : ""} onChange={(e) => onScrub(Number(e.currentTarget.value))} />
      </div>
      <div className="nesurf-radar-key" aria-label="Radar colours">
        <span><i style={{ background: rain }} />Rain</span>
        <span><i style={{ background: snow }} />Snow</span>
        <span><i style={{ background: radar.legend.hail }} />Hail</span>
      </div>
    </div>
  );
}
