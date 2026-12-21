export default function Signal({ samples }: { samples: (number | null)[] }) {
  const valid = samples.filter((v): v is number => v != null);
  if (valid.length < 2) return null;
  const lo = Math.min(...valid),
    hi = Math.max(...valid);
  const points = samples
    .map((v, i) =>
      v == null
        ? ""
        : (samples[i - 1] == null ? "M" : "L") +
          (i * 72) / (samples.length - 1) +
          " " +
          (hi === lo ? 14 : 23 - (19 * (v - lo)) / (hi - lo)),
    )
    .join("");
  return (
    <svg viewBox="0 0 72 28" className="signal" aria-hidden="true">
      {valid.length === samples.length && <path d={points + "V28H0Z"} fill="currentColor" opacity=".09" />}
      <path d={points} stroke="currentColor" strokeWidth="1.4" fill="none" strokeLinejoin="round" />
    </svg>
  );
}
