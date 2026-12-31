"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import Glyph from "@/components/ui/Glyph";
import Icon from "@/components/feed/Icon";
import {
  badgeById,
  BADGES,
  crowns,
  lengthText,
  levels,
  compactFeet,
  WASHINGTON_M,
  sportName,
  type Player,
  type Unlock,
  valueText,
} from "@/lib/crew/competition";
import { reason } from "@/lib/crew/client";
import { decodePhoto, photoSide } from "@/lib/crew/photo";
import { mountainStyle, waveStyle } from "@/lib/forecastArt";
import { useUnit } from "@/lib/units";
import { useCrew } from "./context";
import ui from "@/app/crew/crew.module.css";

const motifs = { Vertical: "layers", Hammer: "star", Speed: "charts", Touring: "near", Surf: "swell" } as const;
export function Emblem({ id, earned = true }: { id: string; earned?: boolean }) {
  const badge = badgeById.get(id);
  if (!badge) return null;
  return (
    <span
      className={ui.mark}
      aria-hidden
      data-earned={earned}
      data-elite={badge.elite}
      data-sport={badge.group === "Surf" ? "surf" : "snow"}
    >
      <Glyph name={motifs[badge.group]} size={20} />
    </span>
  );
}
export function TrophyCase({ badges }: { badges: Unlock[] }) {
  const equipped = useCrew().profile.equipped;
  return (
    <section className={"paper " + ui.section} id="trophies">
      <div className={ui.head}>
        <h2>Trophy case</h2>
        <span className={ui.meta}>
          {badges.length} / {BADGES.length}
        </span>
      </div>
      <p className={ui.hint}>Earn a badge to unlock its callsign. Equip one in your profile.</p>
      {(Object.keys(motifs) as (keyof typeof motifs)[]).map((group) => (
        <div className={ui.family} key={group}>
          <h3>{group === "Hammer" ? "Single-day hammers" : group === "Surf" ? "Surf & crossover" : group}</h3>
          <div className={ui.grid}>
            {BADGES.filter((b) => b.group === group).map((b) => {
              const unlocked = badges.find((award) => award.id === b.id);
              return (
                <div key={b.id} className={ui.badge} data-unlocked={!!unlocked}>
                  <Emblem id={b.id} earned={!!unlocked} />
                  <span>
                    <b>{b.name}</b>
                    <small>{b.requirement}</small>
                    <small className={ui.meta}>
                      {unlocked ? (equipped === b.id ? "Equipped" : unlocked.date) : "Locked"}
                    </small>
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      ))}
    </section>
  );
}

export function Progress({ hero = false }: { hero?: boolean }) {
  const { board, profile } = useCrew();
  const total = board.mine.totals.season;
  const { currentFt, nextFt, remainingM, ratio, climbs } = levels(total.descent);
  const unit = useUnit();
  const mountain = profile.home_mountain_id;
  const wet = profile.sports.length === 1 && profile.sports[0] === "surf";
  const art = wet
    ? waveStyle(6, 10)
    : mountain
      ? mountainStyle(mountain, null)
      : { ...mountainStyle(undefined, null), "--art-image": "url(/atlas/range.webp)" };
  return (
    <section className={(hero ? "hero " : "paper ") + ui.progress} data-sport={wet ? "surf" : "snow"}>
      {hero && <div className="scene forecast-art" data-ski={mountain ? "" : undefined} style={art} aria-hidden />}
      <div className={ui.readout}>
        <div className={ui.head}>
          <span className={ui.meta}>Season vertical</span>
          <span className={ui.level}>
            {currentFt ? compactFeet(currentFt) + " ft tier" : "Next · First tracks"}
          </span>
        </div>
        <strong className={ui.big}>{lengthText(total.descent, unit)}</strong>
        <p className={ui.hint}>
          {climbs.toFixed(1)} × Mt. Washington · {lengthText(WASHINGTON_M, unit)} each
        </p>
        <div
          className={ui.gauge}
          role="progressbar"
          aria-label="Vertical level"
          aria-valuenow={Math.floor(100 * ratio)}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <span style={{ width: ratio * 100 + "%" }} />
        </div>
        <p className={ui.remaining}>
          {nextFt
            ? lengthText(remainingM, unit) + " to " + compactFeet(nextFt) + " ft"
            : "1M ft · highest tier reached"}
        </p>
      </div>
      {!hero && <h2 className={ui.recordLabel}>Personal records · All-time</h2>}
      {!hero && (
        <div className={"ne-trio " + ui.totals + " " + ui.records} aria-label="Personal records">
          <div>
            <span>Best day</span>
            <b>{valueText("descent", board.mine.bestDayM, unit)}</b>
          </div>
          <div>
            <span>Top speed</span>
            <b>{valueText("speed", board.mine.totals.all.speed, unit)}</b>
          </div>
          <div>
            <span>Ski days</span>
            <b>{board.mine.totals.all.days}</b>
          </div>
        </div>
      )}
      {hero && (
        <div className={"ne-trio " + ui.totals}>
          <div>
            <span>Days out</span>
            <b>{total.days}</b>
          </div>
          <div>
            <span>Uphill</span>
            <b>{lengthText(total.uphill, unit)}</b>
          </div>
          <div>
            <span>Surf</span>
            <b>{total.sessions}</b>
          </div>
        </div>
      )}
    </section>
  );
}

function Portrait({ person }: { person: Player }) {
  const { board, profile, crewClient } = useCrew();
  const [remote, setRemote] = useState<string | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const mine = person.id === board.self;
  const data = mine ? profile.avatar_rgb : remote;
  useEffect(() => {
    if (mine || !person.photo) return;
    let active = true;
    crewClient
      .photo(person.id)
      .then(({ photo }) => {
        if (active) setRemote(photo);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [crewClient, mine, person.id, person.photo]);
  useEffect(() => {
    const draw = canvas.current?.getContext("2d");
    if (data && draw) {
      const image = draw.createImageData(photoSide, photoSide);
      image.data.set(decodePhoto(data));
      draw.putImageData(image, 0, 0);
    }
  }, [data]);
  return (
    <span className={ui.portrait} aria-hidden>
      {data && (person.photo || mine) ? (
        <canvas ref={canvas} width={photoSide} height={photoSide} />
      ) : (
        person.name
          .split(/\s+/)
          .slice(0, 2)
          .map((s) => Array.from(s)[0])
          .join("")
          .toUpperCase()
      )}
    </span>
  );
}
export function Name({
  person,
  detail,
  photo = true,
  showRank = false,
}: {
  person: Player;
  detail?: ReactNode;
  photo?: boolean;
  showRank?: boolean;
}) {
  const { board } = useCrew();
  const tags = crowns(board.players, person.id);
  const badge = person.title || (showRank ? person.badges[0]?.id : null);
  return (
    <span className={ui.person}>
      {photo && <Portrait key={person.id} person={person} />}
      <span className={"grow " + ui.who}>
        <span className={ui.byline}>
          {person.name}
          {person.id === board.self && <span className={ui.mine}>You</span>}
          {tags.map((k) => (
            <span className={ui.crown} key={k}>
              #1 {k === "speed" ? "SPEED" : "VERT"}
            </span>
          ))}
        </span>
        {badge && (
          <span className={ui.title}>
            <Emblem id={badge} />
            {badgeById.get(badge)?.name}
          </span>
        )}
        {detail && <small>{detail}</small>}
      </span>
    </span>
  );
}
export function Compare({ id, close }: { id: string; close: () => void }) {
  const { board, catalog } = useCrew();
  const unit = useUnit();
  const dialog = useRef<HTMLDialogElement>(null);
  const friend = board.players.find((row) => row.id === id);
  const me = board.players.find((row) => row.id === board.self);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, [id]);
  if (!friend || !me) return null;
  const homes = [
    catalog.mountains.find((m) => m.id === friend.mountain)?.name,
    catalog.breaks.find((s) => s.id === friend.spot)?.name,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <dialog
      ref={dialog}
      aria-labelledby="versus"
      className={ui.drawer}
      onCancel={close}
      onClick={(e) => {
        if (e.target === dialog.current) close();
      }}
    >
      <div className="modal">
        <div className="head">
          <h2 id="versus">Head-to-head</h2>
          <button type="button" className="close" aria-label="Close comparison" onClick={close}>
            <Icon name="close" />
          </button>
        </div>
        <Name person={friend} detail={homes || friend.sports.map((s) => sportName[s]).join(" · ")} />
        <p className={ui.meta}>
          {board.season}–{String(board.season + 1).slice(2)} season · shared scores
        </p>
        {(!me.competing || !friend.competing) && <p>Off-leaderboard results stay private.</p>}
        <table className={ui.comparison}>
          <thead>
            <tr>
              <th>Event</th>
              <th>You</th>
              <th>{friend.name}</th>
            </tr>
          </thead>
          <tbody>
            {(["descent", "speed", "runs", "days", "uphill", "climbs", "sessions", "waves", "water"] as const).map(
              (k, i) => {
                const a = me.totals.season[k],
                  b = friend.totals.season[k];
                return (
                  <tr key={k}>
                    <th scope="row">
                      {
                        [
                          "Vert",
                          "Top speed",
                          "Runs",
                          "Days",
                          "Uphill",
                          "Climb days",
                          "Sessions",
                          "Waves",
                          "Water time",
                        ][i]
                      }
                    </th>
                    <td data-best={a > b}>{valueText(k, a, unit)}</td>
                    <td data-best={b > a}>{valueText(k, b, unit)}</td>
                  </tr>
                );
              },
            )}
          </tbody>
        </table>
        <h3>Badges · all-time</h3>
        {[me, friend].map((row) => (
          <div className={ui.versus} key={row.id}>
            <b>
              {row.id === me.id ? "You" : row.name} · {row.badges.length}
            </b>
            <span>{row.badges.map((b) => badgeById.get(b.id)?.name).join(" · ") || "No shared badges"}</span>
          </div>
        ))}
      </div>
    </dialog>
  );
}
export function Stakes() {
  const { board, refresh, crewClient } = useCrew();
  const [draft, setDraft] = useState<{ value: string; initial: string; season: number } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  if (!board.stakes && !board.editable) return null;
  return (
    <section className={"paper " + ui.stakes}>
      <div className={ui.head}>
        <span className={ui.meta}>
          <Glyph name="star" />
          Season stakes
        </span>
        {board.editable && !draft && (
          <button
            className="link"
            onClick={() => {
              setError("");
              setDraft({ value: board.stakes, initial: board.stakes, season: board.season });
            }}
          >
            {board.stakes ? "Edit" : "Set stakes"}
          </button>
        )}
      </div>
      {draft ? (
        <form
          className="ne-members"
          onSubmit={async (e) => {
            e.preventDefault();
            if (busy) return;
            setBusy(true);
            try {
              await crewClient.stakes(draft.season, draft.value, draft.initial);
              setDraft(null);
              refresh();
            } catch (err) {
              setError(reason(err));
              refresh();
            } finally {
              setBusy(false);
            }
          }}
        >
          <label>
            What’s on the line?
            <input
              value={draft.value}
              maxLength={140}
              placeholder="Last chair buys breakfast"
              onChange={(e) => setDraft({ ...draft, value: e.target.value })}
            />
          </label>
          {error && <p role="alert">{error}</p>}
          <div className="ne-line">
            <button type="button" className="link" disabled={busy} onClick={() => setDraft(null)}>
              Cancel
            </button>
            <button className="ne-submit" disabled={busy}>
              {busy ? "Saving…" : "Save stakes"}
            </button>
          </div>
        </form>
      ) : (
        <p>{board.stakes || "Set a reward for this season’s crew."}</p>
      )}
    </section>
  );
}

export function TitleLink({ children, href, label }: { children: ReactNode; href: string; label: string }) {
  return (
    <div className={ui.head}>
      <h2>{children}</h2>
      <Link className={"link " + ui.link} href={href}>
        {label}
        <Icon name="next" />
      </Link>
    </div>
  );
}
