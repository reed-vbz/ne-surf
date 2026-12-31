"use client";

import { useEffect, useState } from "react";
import { useCrew } from "@/components/features/crew/context";
import { reason } from "@/lib/crew/client";
import { lengthText, speedText } from "@/lib/crew/competition";
import type { Entry, SkiRun } from "@/lib/crew/league";
import { clockText } from "@/lib/crew/skiSession";
import { useUnit, type Unit } from "@/lib/units";
import ui from "@/app/crew/crew.module.css";

const time = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", hour: "numeric", minute: "2-digit",
});

export function distanceText(m: number, unit: Unit) {
  if (m < (unit === "ft" ? 160.9344 : 100)) return lengthText(m, unit);
  return unit === "ft" ? (m / 1609.344).toFixed(1) + " mi" : (m / 1000).toFixed(1) + " km";
}

// Owner-only and loaded on demand. Opening a full season never fetches all
// the splits, and closing a row cancels an outstanding request for it.
export function RunBreakdown({ entry }: { entry: Entry }) {
  const { crewClient } = useCrew();
  const unit = useUnit();
  const [runs, setRuns] = useState<SkiRun[]>();
  const [error, setError] = useState("");
  const [page, setPage] = useState(1);
  useEffect(() => {
    const request = new AbortController();
    void crewClient.splits(entry.id, request.signal).then(
      data => { if (!request.signal.aborted) setRuns(data); },
      e => { if (!request.signal.aborted) setError(reason(e)); },
    );
    return () => request.abort();
  }, [crewClient, entry.id]);

  if (error) return <p role="alert" className={ui.notice}>{error} Reopen the breakdown to retry.</p>;
  if (!runs) return <p role="status" className={ui.hint}>Loading your splits…</p>;
  const average = entry.moving_seconds && entry.distance_m
    ? speedText(entry.distance_m / entry.moving_seconds, unit) : "—";
  const count = page * 10;
  return (
    <section className={ui.splits} aria-label="Private run breakdown">
      <div className={"ne-trio " + ui.totals}>
        <div><span>GPS peak</span><b>{entry.peak_elevation_m === null ? "—" : lengthText(entry.peak_elevation_m, unit)}</b></div>
        <div><span>Longest</span><b>{distanceText(Math.max(...runs.map(r => r.distance_m)), unit)}</b></div>
        <div><span>Avg speed</span><b>{average}</b></div>
      </div>
      <ol>
        {runs.slice(0, count).map((r, i) => (
          <li key={r.started_at}>
            <div>
              <strong>{r.kind === "uphill" ? "Climb" : "Run"} {String(i + 1).padStart(2, "0")}</strong>
              <small>{time.format(new Date(r.started_at))} ET</small>
            </div>
            <div>
              <strong>{lengthText(r.vertical_m, unit)} {r.kind === "uphill" ? "↑" : "↓"}</strong>
              <small>{distanceText(r.distance_m, unit)}</small>
            </div>
            <div>
              <strong>{clockText(r.seconds * 1000)}</strong>
              <small>{r.verified_mps ? speedText(r.verified_mps, unit) : "—"}</small>
            </div>
          </li>
        ))}
      </ol>
      {runs.length > count && (
        <button className={"link " + ui.link} onClick={() => setPage(n => n + 1)}>Show more splits</button>
      )}
      <p className={ui.hint}>Only you see split times. Downhill speeds require sustained GPS readings.</p>
    </section>
  );
}
