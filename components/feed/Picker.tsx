import { useEffect, useRef, useState } from "react";
import MountainFilters, { useSummitHistory } from "./MountainFilters";
import { compareMountains, regions, stateCode, totals, type SnowDays } from "@/lib/mountainBrowser";
import Account from "./Account";
import { useAccount, moveStar, toggleStar, useStars } from "@/lib/stars";
import MapSettings from "@/components/map/MapSettings";
import { setUnit, useUnit } from "@/lib/units";
import Icon from "./Icon";
import type { Place } from "./model";
export type Panel = "mountains" | "find" | "feed" | "info";
export function Star({ place }: { place: Place }) {
  const saved = useStars().includes(place.id);
  return (
    <button
      className={"heart" + (saved ? " on" : "")}
      aria-pressed={saved}
      aria-label={(saved ? "Remove " : "Save ") + place.name + (saved ? " from my feed" : " to my feed")}
      onClick={() => toggleStar(place.id)}
    >
      <Icon name="Saved" />
    </button>
  );
}
export default function Picker({
  browse,
  setBrowse,
  create,
  invite,
  clearInvite,
  showLogin,
  panel,
  open,
  places,
  saved,
  select,
  hills,
  source,
  reading,
  when,
}: {
  browse: { area: string; days: SnowDays };
  setBrowse: (next: { area: string; days: SnowDays }) => void;
  create: boolean;
  invite: string;
  clearInvite: () => void;
  showLogin: boolean;
  panel: Panel;
  open: (next: Panel | null) => void;
  places: Place[];
  saved: Place[];
  select: (p: Place) => void;
  hills: string;
  source: string;
  reading: (place: Place) => string;
  when: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null),
    unit = useUnit();
  const [q, query] = useState(""),
    [kind, filter] = useState(panel === "mountains" ? "Mountains" : "All");
  useEffect(() => {
    const d = dialog.current!;
    d.showModal();
    return () => d.close();
  }, []);
  const { user } = useAccount();
  const editing = panel === "feed";
  const [limit, show] = useState(40);
  const mountains = kind === "Mountains";
  const { area, days } = browse;
  const history = useSummitHistory(mountains && days > 0);
  const amounts = totals(history, days);
  const search = q.trim().toLowerCase();
  const hidden = new Set<string>();
  if (mountains) {
    for (const p of places) {
      if (!p.mountain || !p.id.endsWith("-2")) continue;
      const original = p.id.slice(0, -2);
      if (!places.some((other) => other.id === original && other.name === p.name)) continue;
      hidden.add(saved.some((s) => s.id === p.id) ? original : p.id);
    }
  }
  const results = editing
    ? saved
    : places.filter((p) => {
        if (kind === "Breaks" && !p.spot) return false;
        const state = p.mountain ? stateCode(p.id) : "";
        if (mountains && (!p.mountain || (area && state !== area))) return false;
        // The catalog includes four legacy duplicate resorts. Preserve any existing favorite.
        if (mountains && hidden.has(p.id)) return false;
        return [p.name, p.region, p.id, state, regions[state]].join(" ").toLowerCase().includes(search);
      });
  if (mountains) results.sort(compareMountains(amounts));
  return (
    <dialog
      ref={dialog}
      aria-labelledby="title"
      onCancel={() => open(null)}
      onClick={(e) => {
        if (e.target === dialog.current) open(null);
      }}
    >
      <div className="modal">
        <div className="head">
          <h2 id="title">
            {editing
              ? "My feed"
              : panel === "info"
                ? "Forecast settings"
                : mountains
                  ? "Mountains"
                  : "Find a place"}
          </h2>
          <button className="close" aria-label="Close" onClick={() => open(null)}>
            <Icon name="close" />
          </button>
        </div>
        {panel === "info" ? (
          <>
            <h3>Display units</h3>
            <div className="filter">
              {(["ft", "m"] as const).map((u) => (
                <button
                  key={u}
                  aria-pressed={unit === u}
                  className={unit === u ? "active" : ""}
                  onClick={() => setUnit(u)}
                >
                  {u === "ft" ? "Feet · °F" : "Meters · °C"}
                </button>
              ))}
            </div>
            <MapSettings />
            <h3>Forecast data</h3>
            <p>{source}</p>
            <p>The surf number estimates breaking faces. When two model inputs give different rounded heights, Models shows the range between them. Individual waves can be larger.</p>
            <p>
              Wave illustrations respond to height, period and wind. Mountain profiles use elevation data with
              exaggerated relief. Brighter ridges indicate more forecast snow. Where available, pale lines show
              ski runs and orange marks lifts. Check the resort map in the full report for trail details.
            </p>
            <p>
              Times are Eastern. Surf ratings favor daylight and conditions that hold across adjacent hours.
              Snow is the next 24 hours at each elevation. Air temperature and wind use a regional grid, which
              may differ from summit conditions.
            </p>
            <p>
              NOAA GFS-Wave, HRRR, GFS and NBM.{" "}
              <a href="https://open-meteo.com/">Weather data by Open-Meteo.com</a> ·{" "}
              <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a> for the ECMWF WAM blend.
            </p>
            <a href="/about#sources">All sources and methods</a>
          </>
        ) : (
          <>
            {editing ? (
              <>
                <Account create={create} invite={invite} clearInvite={clearInvite} showLogin={showLogin} />
                <p className="sub">
                  <b>{when} ET</b>
                  <br />
                  Your first place opens on your next visit. {!user && "Guest favorites stay in this browser."}
                </p>
                <button className="see" onClick={() => open("find")}>
                  Add places <Icon name="find" />
                </button>
              </>
            ) : (
              <>
                <input
                  type="search"
                  value={q}
                  onChange={(e) => {
                    query(e.target.value);
                    show(40);
                  }}
                  placeholder={mountains ? "Search mountains" : "Search by name, state or region"}
                  aria-label="Search places"
                />
                <div className="filter">
                  {["All", "Breaks", "Mountains"].map((k) => (
                    <button
                      key={k}
                      aria-pressed={kind === k}
                      className={kind === k ? "active" : ""}
                      onClick={() => {
                        filter(k);
                        show(40);
                      }}
                    >
                      {k}
                    </button>
                  ))}
                </div>
                {mountains && (
                  <MountainFilters
                    area={area}
                    days={days}
                    change={(area, days) => {
                      setBrowse({ area, days });
                      show(40);
                    }}
                    count={results.length}
                    through={history && history.dates.at(-1)}
                    available={results.filter((p) => amounts.has(p.id)).length}
                  />
                )}
                <div className="tight">
                  <span className="muted">
                    {mountains && days > 0 && results.some((p) => !amounts.has(p.id))
                      ? "— No estimate"
                      : "Star places to save them"}
                  </span>
                  <button className="link" onClick={() => open("feed")}>
                    My feed ({saved.length})
                  </button>
                </div>
              </>
            )}
            {hills && <p className="sub">{hills}</p>}
            {!results.length && (
              <p>
                {editing
                  ? "Star your favorite surf breaks and mountains to see them together."
                  : "No matches. Try another name or region."}
              </p>
            )}
            {results.slice(0, editing ? results.length : limit).map((p, i) => (
              <div className="opt" key={p.id}>
                <button className="sideItem" onClick={() => select(p)}>
                  <Icon name={p.spot ? "Surf" : "peak"} />
                  <span className="grow">
                    {p.name}
                    <small>{editing ? reading(p) : p.region}</small>
                  </span>
                  {mountains && days > 0 && (
                    <span className="end snow-amount">
                      {amounts.has(p.id)
                        ? (amounts.get(p.id)! * (unit === "m" ? 2.54 : 1)).toFixed(1) +
                          (unit === "m" ? " cm" : " in")
                        : "—"}
                    </span>
                  )}
                </button>
                {editing &&
                  ([-1, 1] as const).map((dir) => (
                    <button
                      key={dir}
                      className="order"
                      disabled={dir < 0 ? i === 0 : i === saved.length - 1}
                      aria-label={"Move " + p.name + (dir < 0 ? " up" : " down")}
                      onClick={() => moveStar(p.id, dir)}
                    >
                      {dir < 0 ? "↑" : "↓"}
                    </button>
                  ))}
                <Star place={p} />
              </div>
            ))}
            {!editing && results.length > limit && (
              <button className="see" onClick={() => show(limit + 40)}>
                Show more · {limit} of {results.length}
              </button>
            )}
          </>
        )}
      </div>
    </dialog>
  );
}
