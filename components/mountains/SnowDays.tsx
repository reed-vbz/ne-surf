import { useState } from "react";
import { dateLabel, dayLabel, localDayKey, whenLabel, type ChartDay } from "./mountainData";
import "../report.css";
import { useUnit } from "@/lib/units";
import { snowQty } from "../field/series";

export default function SnowDays({ rows, level, tz, at, onForecastTime }: { onForecastTime?: (t: number) => void; at?: number; rows: ChartDay[]; level: number; tz: string }) {
  const [past, setPast] = useState(false);
  const [date, select] = useState("");
  const [page, setPage] = useState<number | null>(null);
  const hasForecast = rows.some((r) => r.kind === "forecast");
  const history = past || !hasForecast;
  const days = rows.filter((r) => r.kind === (history ? "past" : "forecast"));
  const preferred = date || (!history && at && Number.isFinite(new Date(at).getTime()) ? localDayKey(at, tz) : "");
  const selected = days.findIndex(r => r.date === preferred);
  const offset = page ?? (selected >= 7 ? 7 : 0);
  const start = offset < days.length ? offset : 0;
  const shown = days.slice(start, start + 7);
  const chosen = shown.find((r) => r.date === preferred) ?? shown[0];
  const max = Math.max(1, ...days.map((r) => r.newIn?.[level] ?? 0));
  const unit = useUnit();
  function choose(row?: ChartDay){
    if(!row)return;
    select(row.date);
    if(row.kind==="forecast")onForecastTime?.(row.start);
  }
  if (!chosen) return null;
  return (
    <>
      <div className="ne-row">
        <div className="ne-switch">
          {[false, true].map((h) => (
            <button
              key={String(h)}
              type="button"
              disabled={!rows.some((r) => r.kind === (h ? "past" : "forecast"))}
              aria-pressed={h === history}
              onClick={() => {
                setPast(h);
                setPage(null);
                select("");
                if(!h && history) choose(rows.find(r=>r.kind==="forecast"));
              }}
            >
              {h ? "Past week" : "Forecast"}
            </button>
          ))}
        </div>
        {days.length > 7 && (
          <button type="button" className="ne-link" onClick={() => {const page=start?0:7;setPage(page);choose(days[page]);}}>
            {start ? "← Earlier" : "Later →"}
          </button>
        )}
      </div>
      <div className="ne-days">
        {shown.map((r) => {
          const n = r.newIn?.[level],
            [day, num] = dayLabel(r.date).split(" ");
          return (
            <button key={r.date} type="button" aria-pressed={r === chosen} onClick={() => choose(r)}>
              <span>{day}</span>
              <small>{num}</small>
              <i>
                <em style={{ height: ((n ?? 0) / max) * 100 + "%", opacity: n ? 1 : 0 }} />
              </i>
              <b>{n == null ? "—" : snowQty(n,unit).replace(/\.0$/,"")}</b>
            </button>
          );
        })}
      </div>
      <div className="ne-line">
        <span>{dateLabel(chosen.date)}</span>
        <span>
          {chosen.kind === "forecast"
            ? whenLabel(chosen.start, tz) + " – " + whenLabel(chosen.end, tz)
            : chosen.newIn?.[level] == null
              ? "No analysis"
              : "Past 24h analysis"}
        </span>
      </div>
    </>
  );
}
