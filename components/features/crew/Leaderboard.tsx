"use client";

import { useState } from "react";
import Link from "next/link";
import Icon from "@/components/feed/Icon";
import { EVENTS, GROUPS, PERIODS, standings, valueText, type EventKey, type Period } from "@/lib/crew/competition";
import { useUnit } from "@/lib/units";
import { ActivityControls } from "@/components/features/mountain-activity/ActivityControls";
import { useCrew } from "./context";
import { Compare, Name, Stakes } from "./Instruments";
import ui from "@/app/crew/crew.module.css";

const sports = Object.keys(GROUPS) as (keyof typeof GROUPS)[];
export default function Leaderboard({ initial }: { initial: EventKey }) {
  const { board } = useCrew();
  const [period, setPeriod] = useState<Period>("season");
  const [event, setEvent] = useState<EventKey>(initial);
  const [compare, setCompare] = useState("");
  const group = sports.find((g) => GROUPS[g].events.some((key) => key === event))!;
  const unit = useUnit();
  const ranked = standings(board.players, period, event);
  const racing = ranked.some((r) => r.member.id === board.self);
  const none = ranked.every((r) => r.rank === null);
  return (
    <div className={ui.layout} data-sport={group === "surf" ? "surf" : "snow"}>
      <div className={ui.stack}>
        <section className="paper">
          <div className={"ne-trio " + ui.sportTabs} role="group" aria-label="Sport">
            {sports.map((s) => (
              <button key={s} aria-pressed={s === group} onClick={() => setEvent(GROUPS[s].events[0])}>
                <Icon name={s === "surf" ? "Surf" : s === "touring" ? "peak" : "Snow"} />
                <span>{GROUPS[s].label}</span>
              </button>
            ))}
          </div>
          <div className={ui.section}>
            <div className={"ne-switch " + ui.events} role="group" aria-label="Metric">
              {GROUPS[group].events.map((k) => (
                <button key={k} aria-pressed={event === k} onClick={() => setEvent(k)}>
                  {EVENTS[k][0]}
                </button>
              ))}
            </div>
            <div className={"ne-days " + ui.period} role="group" aria-label="Time period">
              {(Object.keys(PERIODS) as Period[]).map((p) => (
                <button key={p} aria-pressed={period === p} onClick={() => setPeriod(p)}>
                  <span>{PERIODS[p]}</span>
                </button>
              ))}
            </div>
            <div className={ui.heading}>
              <span className={ui.meta}>
                {PERIODS[period]} · {group === "snow" ? "Ski / ride" : GROUPS[group].label}
              </span>
              <h1>{EVENTS[event][1]}</h1>
            </div>
            <p className={ui.hint}>
              {event === "speed"
                ? "Fastest sustained 5-second downhill speed. Poor fixes and spikes don’t qualify."
                : event === "waves"
                  ? "Estimated from sustained rides and recovery time in surf recordings."
                  : event === "uphill" || event === "climbs"
                    ? "Human-powered climbs only. Lift-like ascents are excluded."
                    : "Validated recordings only. Tied results share their rank."}
            </p>
            {!racing && (
              <p className={ui.hint}>
                You’re off this board. <Link href="/crew/profile">Change sharing</Link>
              </p>
            )}
            <div className={"feed-list " + ui.ranking} aria-live="polite">
              {ranked.map(({ member, value, rank }) => {
                const mine = member.id === board.self;
                const line = (
                  <>
                    <span className={ui.place} data-first={rank === 1}>
                      {rank ? String(rank).padStart(2, "0") : "–"}
                    </span>
                    <Name person={member} />
                    <span className={ui.score} data-first={rank === 1}>
                      {valueText(event, value, unit)}
                    </span>
                    <Icon name="next" />
                  </>
                );
                return mine ? (
                  <Link key={member.id} className={"sideItem " + ui.row} href="/crew/profile">
                    {line}
                  </Link>
                ) : (
                  <button className={"sideItem " + ui.row} key={member.id} onClick={() => setCompare(member.id)}>
                    {line}
                  </button>
                );
              })}
              {none && <p className={ui.hint}>No qualifying results in this window.</p>}
            </div>
            <p className={ui.meta}>Eastern time · Weeks start Monday · Season starts July 1</p>
          </div>
        </section>
        {compare && <Compare id={compare} close={() => setCompare("")} />}
      </div>
      <div className={ui.stack}>
        <Stakes />
        <ActivityControls />
      </div>
    </div>
  );
}
