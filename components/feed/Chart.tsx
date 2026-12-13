import { hourWord } from "@/lib/report";

export default function Chart({
  quality,
  times,
  values,
  index,
  pick,
  label,
}: {
  quality: boolean;
  times: number[];
  values: (number | null)[];
  index: number;
  pick: (t: number) => void;
  label: string;
}) {
  const valid = values.filter((v): v is number => v != null);
  if (!valid.length)
    return (
      <p className="sub" role="status">
        No readings for this window yet.
      </p>
    );
  if (times.length < 2) return <p className="sub">Choose another day for more hours.</p>;
  const bottom = quality ? 0 : Math.min(...valid),
    top = quality ? 100 : Math.max(...valid),
    pad = quality ? 0 : Math.max(1, (top - bottom) * 0.18);
  const x = (i: number) => 14 + (572 * i) / (times.length - 1),
    y = (n: number) => 78 - (70 * (n - bottom + pad)) / (top - bottom + 2 * pad);
  const path = values
    .map((v, i) => (v == null ? "" : (values[i - 1] == null ? "M" : "L") + x(i) + " " + y(v)))
    .join(" ");
  const ticks = Array.from({ length: Math.min(6, times.length) }, (_, i) =>
    Math.round((i * (times.length - 1)) / (Math.min(6, times.length) - 1)),
  );
  return (
    <div className="plot">
      <svg viewBox="0 0 600 92" preserveAspectRatio="none" aria-hidden="true">
        <defs>
          <linearGradient id="fade" x2="0" y2="1">
            <stop stopColor="#1aa992" stopOpacity=".27" />
            <stop offset="1" stopColor="#1aa992" stopOpacity="0" />
          </linearGradient>
        </defs>
        <path d="M14 78H586M14 48H586M14 18H586" stroke="#dce6e7" strokeDasharray="4 5" />
        {valid.length === values.length && <path d={path + " L586 90H14Z"} fill="url(#fade)" />}
        <path d={path} fill="none" stroke="#00897c" strokeWidth="2.5" strokeLinejoin="round" />
        <path d={"M" + x(index) + " 2V89"} stroke="#0f605a" strokeDasharray="4 3" />
        {values.map(
          (v, i) =>
            v != null && (
              <ellipse
                key={times[i]}
                cx={x(i)}
                cy={y(v)}
                rx={i === index ? 9 : 3.7}
                ry={i === index ? 7 : 3}
                fill={i === index ? "#073646" : !quality || v >= 60 ? "#00897c" : v >= 30 ? "#f7aa39" : "#829cab"}
                stroke="white"
                strokeWidth="1.5"
              />
            ),
        )}
      </svg>
      <div className="axis">
        {ticks.map((i) => (
          <span key={i}>{hourWord(times[i]).replace(" ", "")}</span>
        ))}
      </div>
      <input
        type="range"
        aria-label="Forecast hour"
        aria-valuetext={hourWord(times[index]) + " Eastern, " + label}
        min={0}
        max={times.length - 1}
        value={index}
        onChange={(e) => pick(times[Number(e.target.value)])}
      />
    </div>
  );
}
