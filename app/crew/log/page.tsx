"use client";

import { useState } from "react";
import Link from "next/link";
import { useCrew } from "@/components/features/crew/context";
import { Progress } from "@/components/features/crew/Instruments";
import { ActivityControls } from "@/components/features/mountain-activity/ActivityControls";
import Recorder from "@/components/features/mountain-activity/Recorder";
import { PERIODS, lengthText, valueText, type Period } from "@/lib/crew/competition";
import { useUnit } from "@/lib/units";
import ui from "../crew.module.css";

export default function SkiLog() {
  const { board, refresh, personal } = useCrew();
  const [revision, setRevision] = useState(0);
  const [period, setPeriod] = useState<Period>("season");
  const scores = board.mine.totals[period];
  const unit = useUnit();
  return (
    <div className={ui.layout + " " + ui.log}>
      <Recorder onSaved={() => { refresh(); setRevision(n => n + 1); }} />
      <section className={"paper " + ui.section}>
        <div className={ui.head}>
          <h2>My scores</h2>
          <Link href="/crew/profile#trophies" className={ui.link}>Badges ↗</Link>
        </div>
        <div className={"ne-days " + ui.period} role="group" aria-label="Score window">
          {(Object.keys(PERIODS) as Period[]).map(p => (
            <button key={p} aria-pressed={p === period} onClick={() => setPeriod(p)}>{PERIODS[p]}</button>
          ))}
        </div>
        <div className={"ne-trio " + ui.totals} aria-label="My downhill stats">
          <div><span>Vertical</span><b>{lengthText(scores.descent, unit)}</b></div>
          <div><span>Runs</span><b>{scores.runs}</b></div>
          <div><span>Top speed</span><b>{valueText("speed", scores.speed, unit)}</b></div>
        </div>
        <div className={"ne-trio " + ui.totals}>
          <div><span>Days out</span><b>{scores.days}</b></div>
          <div><span>Uphill</span><b>{lengthText(scores.uphill, unit)}</b></div>
          <div><span>Climb days</span><b>{scores.climbs}</b></div>
        </div>
        <p className={ui.hint}>
          Eastern time · Downhill scores include skiing and snowboarding. Touring counts verified climbs.
        </p>
        {!personal && <Link href="/crew/leaderboard" className={ui.link}>Crew standings ↗</Link>}
      </section>
      <ActivityControls savedRevision={revision} />
      <Progress hero />
    </div>
  );
}
