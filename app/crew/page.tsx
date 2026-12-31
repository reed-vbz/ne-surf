"use client";

import { useState } from "react";
import Link from "next/link";
import Icon from "@/components/feed/Icon";
import { useCrew } from "@/components/features/crew/context";
import { Compare, Emblem, Name, Progress, Stakes, TitleLink } from "@/components/features/crew/Instruments";
import { Reports } from "@/components/features/crew/Reports";
import { badgeById, sportName, standings, valueText, type EventKey } from "@/lib/crew/competition";
import { useUnit } from "@/lib/units";
import ui from "./crew.module.css";

const headlines: [EventKey, string][] = [
  ["descent", "Vertical"],
  ["speed", "Top speed"],
  ["uphill", "Uphill"],
  ["days", "Days out"],
  ["sessions", "Surf sessions"],
  ["waves", "Waves"],
];

export default function CrewHub() {
  const { board, profile } = useCrew();
  const unit = useUnit();
  const [compare, setCompare] = useState("");
  const recent = board.players
    .flatMap((player) => player.badges.map((b) => ({ ...b, player })))
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 4);
  const takers = board.players.filter((p) => p.competing);
  return (
    <div className={ui.layout}>
      <div className={ui.stack}>
        <Link href="/crew/log" className={"sideItem " + ui.row}>
          <span><strong>My ski log</strong><small>Track runs or upload a recording</small></span>
          <span aria-hidden>↗</span>
        </Link>
        <Progress hero />
        <section className={"paper " + ui.section}>
          <TitleLink href="/crew/leaderboard" label="All events">
            Season leaders
          </TitleLink>
          <div className={ui.headlines}>
            {headlines.map(([key, label]) => {
              const leaders = standings(takers, "season", key).filter((r) => r.rank === 1);
              return (
                <Link
                  href={"/crew/leaderboard?event=" + key}
                  key={key}
                  data-sport={key === "waves" || key === "sessions" ? "surf" : "snow"}
                >
                  <span className={ui.meta}>{label}</span>
                  <b>{valueText(key, leaders[0]?.value || 0, unit)}</b>
                  <small>{leaders.map((r) => r.member.name).join(" · ") || "Open"}</small>
                </Link>
              );
            })}
          </div>
          {!takers.some((p) => p.totals.season.days + p.totals.season.sessions + p.totals.season.climbs) && (
            <p className={ui.hint}>
              No shared scores yet. <Link href="/crew/leaderboard#activity">Import a recording</Link>
            </p>
          )}
        </section>
        <Reports compact />
      </div>
      <div className={ui.stack}>
        <Stakes />
        <section className={"paper feed-list " + ui.section}>
          <TitleLink href="/crew/profile" label="Edit profile">
            Roster · {board.players.length}
          </TitleLink>
          {(!board.shared || profile.off_board) && (
            <p className={ui.hint}>
              {board.shared ? "You’re off the leaderboard." : "Only you can see your profile."}
            </p>
          )}
          {board.players.map((person) => {
            const you = person.id === board.self;
            const line = (
              <>
                <Name
                  person={person}
                  detail={
                    person.sports.map((s) => sportName[s]).join(" · ") ||
                    (you ? "Set up your sports" : "Crew member")
                  }
                />
                <Icon name="next" />
              </>
            );
            return you ? (
              <Link href="/crew/profile" key={person.id} className={"sideItem " + ui.row}>
                {line}
              </Link>
            ) : (
              <button key={person.id} className={"sideItem " + ui.row} onClick={() => setCompare(person.id)}>
                {line}
              </button>
            );
          })}
          {board.players.length === 1 && <p className={ui.hint}>Shared profiles appear here automatically.</p>}
        </section>
        <section className={"paper " + ui.section}>
          <TitleLink href="/crew/profile#trophies" label="My badges">
            Latest unlocks
          </TitleLink>
          {recent.length === 0 ? (
            <p className={ui.hint}>Badges appear after the first qualifying shared run, climb or surf session.</p>
          ) : (
            recent.map(({ id, date, player }) => (
              <div className={ui.unlock} key={player.id + id}>
                <Emblem id={id} />
                <span>
                  <b>{badgeById.get(id)?.name}</b>
                  <small>
                    {player.name} · {date}
                  </small>
                </span>
              </div>
            ))
          )}
        </section>
      </div>
      {compare && <Compare id={compare} close={() => setCompare("")} />}
    </div>
  );
}
