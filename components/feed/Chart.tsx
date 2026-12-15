import { clockLabel, whenLabel } from "../mountains/mountainData";
import { hourWord, dayWord, localHour } from "@/lib/report";

export default function Chart({
  snowZone,
  quality,
  times,
  values,
  index,
  pick,
  label,
  unit,
}: {
  snowZone?: string;
  quality: boolean;
  times: number[];
  values: (number | null)[];
  index: number;
  pick: (t: number) => void;
  label: string;
  unit: string;
}) {
  const valid = values.filter((v): v is number => v != null);
  const bottom = quality || snowZone ? 0 : Math.floor(Math.min(...valid)),
    top = quality ? 100 : snowZone ? Math.max(0.2, Math.ceil(Math.max(...valid) * 5) / 5) : Math.ceil(Math.max(...valid));
  const pad = quality || snowZone ? 0 : Math.max(1, (top - bottom) * 0.13);
  const x = (i: number) => 10 + (640 * i) / Math.max(1, times.length - 1),
    y = (n: number) => 110 - (96 * (n - bottom + pad)) / (top - bottom + 2 * pad);
  const path = values
    .map((v, i) => (v === null ? "" : (values[i - 1] == null ? "M" : "L") + x(i) + " " + y(v)))
    .join(" ");
  const mark = values[index];
  const count = Math.min(snowZone ? 5 : 7, times.length);
  const ticks = Array.from({ length: count }, (_, i) => Math.round((i * (times.length - 1)) / Math.max(1, count - 1)));
  const format = (v: number) => String(Math.round(v * 10) / 10) + unit;
  if (!valid.length)
    return (
      <div className="awaitChart" role="status">
        Waiting for available readings
      </div>
    );
  return (
    <div className="plot">
      <div className="plotArea">
        <svg aria-hidden="true" viewBox="0 0 660 122" preserveAspectRatio="none">
          <defs>
            <linearGradient id="area" x2="0" y2="1">
              <stop stopColor="var(--trace)" stopOpacity=".34" />
              <stop offset="1" stopColor="var(--trace)" stopOpacity=".01" />
            </linearGradient>
          </defs>
          {times.map((t, i) => (
            <path
              key={t}
              d={"M" + x(i) + " 5V114"}
              stroke={(snowZone ? clockLabel(t, snowZone) === "12 AM" : localHour(t) === 0) ? "#778d9e" : "#263039"}
              strokeWidth=".75"
              strokeDasharray="2 4"
            />
          ))}
          {[14, 38, 62, 86, 110].map((v) => (
            <path key={v} d={"M10 " + v + "H650"} stroke="#38434c" strokeWidth=".8" strokeDasharray="3 4" />
          ))}
          {valid.length === values.length && <path d={path + "V116H10Z"} fill="url(#area)" />}
          <path
            d={path}
            fill="none"
            stroke="var(--trace)"
            strokeWidth="2"
            vectorEffect="non-scaling-stroke"
            strokeLinejoin="round"
          />
          {values.map(
            (v, i) =>
              v != null && (
                <ellipse
                  key={times[i]}
                  cx={x(i)}
                  cy={y(v)}
                  rx="2.9"
                  ry="2.6"
                  fill="#10171c"
                  stroke="var(--trace)"
                  strokeWidth="1.3"
                />
              ),
          )}
        </svg>
        <div className="cursor" style={{ left: x(index) / 6.6 + "%" }}>
          {mark != null && <i style={{ top: y(mark) / 1.22 + "%" }} />}
        </div>
        <input
          type="range"
          aria-label="Forecast hour"
          aria-valuetext={
            (snowZone
              ? whenLabel(times[index], snowZone) + " local"
              : dayWord(times[index]) + " " + hourWord(times[index]) + " Eastern") +
            ", " +
            label
          }
          min="0"
          max={times.length - 1}
          value={index}
          onChange={(e) => pick(Number(times[e.target.valueAsNumber]))}
        />
      </div>
      <div className="scale" aria-hidden="true">
        <span>{format(top)}</span>
        <span>{format((top + bottom) / 2)}</span>
        <span>{format(bottom)}</span>
      </div>
      <div className="axis">
        {ticks.map((i) => (
          <span key={times[i]}>{(snowZone ? clockLabel(times[i], snowZone) : hourWord(times[i])).replace(" ", "")}</span>
        ))}
      </div>
    </div>
  );
}
