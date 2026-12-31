"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import Icon from "@/components/feed/Icon";
import { activeReport, fromCm, snowUnit } from "@/lib/crew/competition";
import { BANDS, type Observation } from "@/lib/crew/league";
import { reason } from "@/lib/crew/client";
import { useUnit } from "@/lib/units";
import { useCrew } from "./context";
import { Name, TitleLink } from "./Instruments";
import ui from "@/app/crew/crew.module.css";

const clock = new Intl.DateTimeFormat("en-US", {
  hour: "numeric",
  minute: "2-digit",
  timeZone: "America/New_York",
});
export function Reports({ compact = false, selected = "" }: { compact?: boolean; selected?: string }) {
  const { board, catalog, serverOffset, refresh, crewClient } = useCrew();
  const unit = useUnit();
  const [scope, setScope] = useState<"all" | "selected">("all");
  const mountain = scope === "selected" && selected ? selected : undefined;
  const [recent, setRecent] = useState<Observation[]>();
  const [error, setError] = useState("");
  const [time, setTime] = useState(() => Date.now() + serverOffset);
  useEffect(() => {
    const controller = new AbortController();
    crewClient
      .recent(mountain, controller.signal)
      .then((rows) => {
        if (!controller.signal.aborted) {
          setRecent(rows);
          setError("");
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) {
          setRecent(undefined);
          setError(reason(e));
        }
      });
    return () => controller.abort();
  }, [board, mountain, crewClient]);
  useEffect(() => {
    // Match the server clock even if a phone is set to the wrong date.
    let timer: ReturnType<typeof setTimeout>;
    function tick() {
      clearTimeout(timer);
      const now = Date.now() + serverOffset;
      setTime(now);
      const expires = recent?.map((r) => Date.parse(r.expires_at) - now).filter((ms) => ms > 0) ?? [];
      timer = setTimeout(tick, Math.min(...expires, 30000));
    }
    tick();
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [serverOffset, recent]);
  const visible = (recent ?? [])
    .filter(
      (r) =>
        (!mountain || mountain === r.mountain) &&
        activeReport(r.observed_at, r.expires_at, time) &&
        board.players.some((p) => p.id === r.author_id),
    )
    .slice(0, compact ? 2 : 100);
  return (
    <section className={"paper " + ui.section}>
      {compact ? (
        <TitleLink href="/crew/mountains" label="Check in">
          Crew reports
        </TitleLink>
      ) : (
        <div className={ui.head}>
          <h2>On the mountain</h2>
          <button className="link" onClick={() => refresh()}>
            Refresh
          </button>
        </div>
      )}
      {selected && (
        <div className={"ne-switch " + ui.events} role="group" aria-label="Filter reports">
          <button type="button" aria-pressed={scope === "all"} onClick={() => setScope("all")}>
            All mountains
          </button>
          <button type="button" aria-pressed={scope === "selected"} onClick={() => setScope("selected")}>
            Selected mountain
          </button>
        </div>
      )}
      <p className={ui.hint}>Firsthand observations · last 6 hours</p>
      {error && (
        <p role="alert" className={ui.hint}>
          {error}
        </p>
      )}
      {!recent && !error && (
        <p role="status" className={ui.hint}>
          Loading reports…
        </p>
      )}
      {recent && !visible.length && !error && (
        <p className={ui.empty}>No active reports{mountain ? " here" : ""}.</p>
      )}
      {visible.map((r) => {
        const author = board.players.find((p) => p.id === r.author_id)!;
        return (
          <article className={ui.report} key={r.id}>
            <div className={ui.meta}>
              <Icon name="peak" />
              Crew report · {clock.format(new Date(r.observed_at))} ET
            </div>
            <h3>{catalog.mountains.find((m) => m.id === r.mountain)?.name ?? r.mountain}</h3>
            <p className={ui.hint}>{[BANDS[r.band], r.area, r.trail].filter(Boolean).join(" · ")}</p>
            <div className={ui.surface}>
              {r.surface}
              {r.cm != null && (
                <b>
                  {fromCm(r.cm, unit)} {snowUnit(unit)} fresh
                </b>
              )}
            </div>
            <p className={ui.hint}>
              {[
                r.wind && r.wind + " wind",
                r.sight && r.sight + " visibility",
                r.lift != null && (r.lift ? r.lift + " min lift line" : "No lift line"),
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
            {r.note && <p className={ui.note}>{r.note}</p>}
            <Name person={author} showRank />
          </article>
        );
      })}
      {!compact && (
        <Link className={"link " + ui.link} href="/crew">
          Back to Crew
          <Icon name="next" />
        </Link>
      )}
    </section>
  );
}
