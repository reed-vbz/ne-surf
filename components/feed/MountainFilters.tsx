import { useEffect, useState } from "react";
import { SNOW_ROOT } from "@/lib/snow";
import { readHistory, regions, type SummitHistory, type SnowDays } from "@/lib/mountainBrowser";

const groups = {
  "New England": ["CT", "ME", "MA", "NH", "RI", "VT"],
  "Other states": ["NJ", "NY", "PA"],
  Canada: ["NB", "NL", "NS", "ON", "PE", "QC"],
};
export function useSummitHistory(needed: boolean) {
  const [data, setData] = useState<SummitHistory | null>();
  useEffect(() => {
    if (!needed || data) return;
    const ac = new AbortController();
    async function load() {
      // A dated backup covers the interval before the first scheduled index publication.
      for (const url of [SNOW_ROOT + "/recent.json", "/data/summit-history.json"]) {
        try {
          const response = await fetch(url, {
            signal: AbortSignal.any([ac.signal, AbortSignal.timeout(5500)]),
            cache: "no-cache",
          });
          if (!response.ok) continue;
          const history = readHistory(await response.json());
          if (history) {
            setData(history);
            return;
          }
        } catch {
          if (ac.signal.aborted) return;
        }
      }
      setData(null);
    }
    void load();
    return () => ac.abort();
  }, [needed, data]);
  return data;
}
export default function MountainFilters({
  area,
  days,
  change,
  count,
  through,
  available,
}: {
  area: string;
  days: SnowDays;
  change: (area: string, days: SnowDays) => void;
  count: number;
  through: string | null | undefined;
  available: number;
}) {
  const date =
    through &&
    new Date(through + "T12:00Z").toLocaleString("en-US", {
      timeZone: "America/New_York",
      month: "short",
      day: "numeric",
      hour: "numeric",
    });
  return (
    <div className="mountain-filters">
      <label>
        State or province
        <select value={area} onChange={(e) => change(e.target.value, days)}>
          <option value="">All states &amp; provinces</option>
          {Object.entries(groups).map(([group, codes]) => (
            <optgroup key={group} label={group}>
              {codes.map((code) => (
                <option key={code} value={code}>
                  {regions[code]}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </label>
      <div className="snow-sort" role="group" aria-label="Sort mountains">
        <span>Most snow</span>
        {([0, 1, 3, 7] as const).map((n) => (
          <button key={n} aria-pressed={days === n} onClick={() => change(area, n)}>
            {n === 0 ? "A–Z" : n === 1 ? "24h" : n + "d"}
          </button>
        ))}
      </div>
      <div className="snow-caption" role="status">
        {count} {count === 1 ? "place" : "places"}
        {days > 0 && count > 0 && (
          <>
            {" "}
            ·{" "}
            {through === undefined
              ? "Loading snowfall…"
              : !through
                ? "Recent snow unavailable"
                : !available
                  ? "No estimates for this period"
                  : "Summit estimates through " + date + " ET"}
          </>
        )}
      </div>
    </div>
  );
}
