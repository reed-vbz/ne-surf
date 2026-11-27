"use client";
/**
 * The resort's own snow report, for ski areas (lib/resortReports.ts): fresh numbers as tiles with the resort's update stamp,
 * an old report as "last report …", and for every census ski area the link to the resort's own page. The same block sits
 * in the map's mountain panel and on the mountain page. Nothing here is ours: the caption says whose numbers they are.
 */
import { useEffect, useState } from "react";
import type { Mountain } from "@/lib/mountains";
import { FRESH_H, loadResortStatus, reportAgeH, type ResortStatus } from "@/lib/resortReports";
import { inches } from "./mountainData";
import { LOADING, errMsg, type Load } from "./mountainLoad";
import "./resort-report.css";
import { dateFmt } from "@/lib/fmt";

export function useResortStatus(id: string | null): Load<ResortStatus> {
  const [st, setSt] = useState<Load<ResortStatus>>(LOADING);
  const [prevId, setPrevId] = useState(id);
  if (id !== prevId) { setPrevId(id); setSt(LOADING); }
  useEffect(() => {
    if (!id) return;
    let live = true;
    loadResortStatus(id).then(
      (s) => { if (live) setSt({ state: "ok", data: s }); },
      (e) => { if (live) setSt({ state: "error", message: errMsg(e, "Resort report unavailable") }); },
    );
    return () => { live = false; };
  }, [id]);
  return st;
}

/** resort numbers read as the resort posts them: whole inches unless they gave a fraction */
const n = (v: number | null) => (v === null ? "—" : Number.isInteger(v) ? String(v) : inches(v));
const pair = (o: number | null, t: number | null) => (o === null ? "—" : t === null ? String(o) : `${o}/${t}`);
const range = (lo: number | null, hi: number | null) => (lo === null ? "—" : hi === null || hi === lo ? n(lo) : `${n(lo)}–${n(hi)}`);

export default function ResortReportBlock({ mountain, st, now }: { mountain: Mountain; st: Load<ResortStatus>; now: number }) {
  if (st.state === "loading") return <div className="nesurf-rr" aria-busy="true"><p className="nesurf-rr-note">Loading the resort&rsquo;s report…</p></div>;
  if (st.state !== "ok") return null;
  const { entry, report } = st.data;
  if (!entry) return null;
  const when = (iso: string, long = false) => dateFmt({ timeZone: mountain.tz, ...(long ? { month: "short", day: "numeric" } : { weekday: "short", hour: "numeric", minute: "2-digit" }) }).format(new Date(iso));
  const link = <a href={entry.page} target="_blank" rel="noopener noreferrer">{report ? "Report page ↗" : "Resort's snow report ↗"}</a>;
  if (!report) {
    return <div className="nesurf-rr"><p className="nesurf-rr-note">{entry.noAdapter?.startsWith("terms") ? "The resort's terms do not allow us to read its report automatically." : "The resort's report is on its own page."} {link}</p></div>;
  }
  const age = reportAgeH(report, now);
  const stampWord = report.updated ? `updated ${when(report.updated)}` : `read ${when(report.fetched)}`;
  // numbers count as today's conditions only while lifts or trails are open and the report is recent; a closed or idle
  // resort (summer operations say "OPEN" with 0 trails) gets one line with what still means something
  const operating = (report.liftsOpen ?? 0) > 0 || (report.trailsOpen ?? 0) > 0;
  if (age === null || age > FRESH_H || report.status === "closed" || !operating) {
    const last = report.updated ?? report.fetched;
    const head = report.status === "closed" ? "Closed" : !operating ? "No lifts running" : "No current report";
    const bits = [`last report ${when(last, true)}`];
    if (report.season) bits.push(`season total ${n(report.season)} in`);
    if (report.baseMax) bits.push(`base ${range(report.baseMin, report.baseMax)} in`);
    return <div className="nesurf-rr"><p className="nesurf-rr-note"><b>{head}</b> · {bits.join(" · ")} · {link}</p></div>;
  }
  return (
    <div className="nesurf-rr">
      <div className="nesurf-rr-tiles">
        <div><span>New 24 h</span><b>{n(report.new24)}<small>in</small></b>{report.new48 !== null && <i>{n(report.new48)} in / 48 h</i>}</div>
        <div><span>Base</span><b>{range(report.baseMin, report.baseMax)}<small>in</small></b>{report.surface && <i>{report.surface}</i>}</div>
        <div><span>Open</span><b>{pair(report.trailsOpen, report.trailsTotal)}<small>trails</small></b><i>{pair(report.liftsOpen, report.liftsTotal)} lifts</i></div>
      </div>
      <p className="nesurf-rr-note">{entry.name}&rsquo;s own report · {stampWord}{report.stale ? " · could not refresh this hour" : ""} · {link}</p>
    </div>
  );
}
