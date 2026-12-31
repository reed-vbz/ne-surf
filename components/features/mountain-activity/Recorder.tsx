"use client";

import { useState } from "react";
import Icon from "@/components/feed/Icon";
import { useCrew } from "@/components/features/crew/context";
import { lengthText, speedText, sportName } from "@/lib/crew/competition";
import { clockText, type Sample } from "@/lib/crew/skiSession";
import { useUnit } from "@/lib/units";
import ui from "@/app/crew/crew.module.css";
import { useRecorder } from "./useRecorder";
import styles from "./recorder.module.css";

// Only the most recent 120 fixes. Break the trace at every GPS gap.
function Elevation({ tail }: { tail: Sample[] }) {
  if (tail.length < 2) return null;
  const heights = tail.map(s => s.fix[3]!);
  const min = Math.min(...heights), max = Math.max(...heights);
  const y = (h: number) => 28 - (h - (max + min) / 2) / Math.max(30, max - min) * 46;
  const d = heights.map((h, i) => (i === 0 || tail[i].split ? "M" : "L") +
    (i * 320 / (heights.length - 1)).toFixed(2) + " " + y(h).toFixed(2)).join(" ");
  return (
    <svg className={styles.plot} viewBox="0 0 320 56" role="img" aria-label="Recent GPS elevation" preserveAspectRatio="none">
      <path d="M0 14H320M0 28H320M0 42H320" stroke="var(--rule)" vectorEffect="non-scaling-stroke" />
      <path d={d} fill="none" stroke="var(--trace)" strokeWidth="2" vectorEffect="non-scaling-stroke" />
      <path d={"M318 " + y(heights.at(-1)!) + "h2"} stroke="var(--orange)" strokeWidth="6" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

export default function Recorder({ onSaved }: { onSaved: () => void }) {
  const { name } = useCrew();
  const record = useRecorder(onSaved);
  const { phase, panel, sport, info, busy, warning } = record;
  const unit = useUnit();
  const [confirm, setConfirm] = useState(false);
  const [powered, setPowered] = useState(false);
  const ready = phase === "idle", live = phase === "watching", paused = phase === "paused";
  const locked = panel?.sealed;
  const last = panel?.tail.at(-1)?.fix[3];
  const score = panel?.summary;
  const climb = sport === "touring";
  const selection = (["ski", "snowboard", "touring"] as const);
  const finish = (discard = false) => {
    setConfirm(false);
    void record.finish(discard);
  };
  return (
    <section className={"paper " + ui.section + " " + styles.recorder}
      data-ski-session={live || paused || busy ? "" : undefined} aria-label="Ski recorder">
      <div className={ui.head}>
        <span className={ui.meta}><Icon name="target" /> GPS · {ready ? "Private" : sportName[sport]}</span>
        <span className={styles.owner}>@{name}</span>
      </div>
      <h1>{live ? "Recording" : paused ? locked ? "Pending save" : "Paused"
        : phase === "saved" ? "Outing saved" : phase === "sending" ? "Saving outing" : "Track your runs"}</h1>
      <div className={"ne-members " + styles.controls}>
        {ready && <>
          <div role="group" aria-label="Track sport" className={"ne-days " + ui.period + " " + styles.choices}>
            {selection.map(s => (
              <button key={s} type="button" aria-pressed={sport === s}
                onClick={() => { record.setSport(s); setPowered(false); }}>{sportName[s]}</button>
            ))}
          </div>
          {climb && <label className={"ne-import " + ui.check}>
            <input type="checkbox" checked={powered} onChange={event => setPowered(event.target.checked)} />
            I’m climbing under my own power.
          </label>}
          <p className={ui.hint}>Keep this page open and your screen on. Locking your phone or switching apps pauses GPS.</p>
          <button className="ne-submit" onClick={record.start} disabled={climb && !powered}>Start tracking</button>
          <p className={ui.hint}>Drafts are encrypted on this device. When you save, we check the GPS track and keep only stats and run times.</p>
        </>}
        {panel && <>
          <div className={styles.clock}>
            <strong>{clockText(panel.elapsed)}</strong>
            <span>GPS time</span>
          </div>
          <Elevation tail={panel.tail} />
          <div className={"ne-trio " + ui.totals}>
            {score ? <>
              <div><span>{climb ? "Uphill" : "Vertical"}</span><b>{lengthText(climb ? score.uphill : score.descent, unit)}</b></div>
              <div><span>Runs</span><b>{score.runs}</b></div>
              <div><span>Top speed</span><b>{score.speed ? speedText(score.speed, unit) : "—"}</b></div>
            </> : <>
              <div><span>Altitude</span><b>{last == null ? "—" : lengthText(last, unit)}</b></div>
              <div><span>GPS fixes</span><b>{panel.count}</b></div>
              <div><span>Gaps</span><b>{Math.max(0, panel.sections - 1)}</b></div>
            </>}
          </div>
        </>}
        <p className={ui.hint} role="status">{phase === "opening" ? "Checking for a saved draft…" : info}</p>
        {warning && <p role="alert">{warning}</p>}
        {phase === "unavailable" && <button className={ui.toggle} onClick={record.retry}>Try again</button>}
        {live && <p className={ui.hint}>{record.awake ? "Screen awake" : "Keep screen on"} · GPS pauses when hidden</p>}
        {(live || paused) && !confirm && (
          <>
            {panel?.stop && <p className={ui.hint}>{panel.stop}</p>}
            <div className={styles.actions}>
              {live ? <button className={ui.toggle} onClick={() => record.pause()}>{panel?.count ? "Pause" : "Cancel"}</button>
                : !locked && !panel?.stop && <button className={ui.toggle} disabled={busy} onClick={record.start}>Resume</button>}
              <button className="ne-submit" disabled={busy || !panel?.count} onClick={() => finish()}>
                {locked ? "Retry save" : "Finish & save"}
              </button>
            </div>
            {paused && <button className="link" disabled={busy} onClick={() => setConfirm(true)}>Discard draft</button>}
          </>
        )}
        {confirm && paused && <>
          <p className={ui.hint}>Discard this device’s unsaved recording? Saved scores stay in your profile.</p>
          <div className={styles.actions}>
            <button className={ui.toggle} disabled={busy} onClick={() => setConfirm(false)}>Keep draft</button>
            <button className="link" disabled={busy} onClick={() => finish(true)}>Confirm discard</button>
          </div>
        </>}
        {phase === "saved" &&
          <button className={ui.toggle} onClick={() => { setPowered(false); record.reset(); }}>New outing</button>}
      </div>
    </section>
  );
}
