import { useEffect, useRef, useState } from "react";
import Account from "./Account";
import { useAccount, moveStar, toggleStar, useStars } from "@/lib/stars";
import { setUnit, useUnit } from "@/lib/units";
import Icon from "./Icon";
import type { Place } from "./model";
export type Panel = "find" | "feed" | "info";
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
  create,invite,clearInvite,showLogin,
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
  create:boolean;invite:string;clearInvite:()=>void;showLogin:boolean;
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
    [kind, filter] = useState("All");
  useEffect(() => {
    const d = dialog.current!;
    d.showModal();
    return () => d.close();
  }, []);
  const {user}=useAccount();
  const editing = panel === "feed";
  const [limit, show] = useState(40);
  const results = editing
    ? saved
    : places.filter(
        (p) =>
          (kind === "All" || (kind === "Breaks" ? !!p.spot : !!p.mountain)) &&
          (p.name + " " + p.region + " " + p.id).toLowerCase().includes(q.trim().toLowerCase()),
      );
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
          <h2 id="title">{editing ? "My feed" : panel === "find" ? "Find a place" : "Forecast settings"}</h2>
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
            <p>{source}</p>
            <p>Wave illustrations respond to height, period and wind. Mountain profiles use elevation data with exaggerated relief. Brighter ridges indicate more forecast snow.</p>
            <p>
              Times are Eastern. Surf ratings favor daylight and conditions that hold across adjacent hours. Snow
              is the next 24 hours at each elevation. Air temperature and wind use a regional grid, which may
              differ from summit conditions.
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
                  Your first place opens on your next visit. {!user&&"Guest favorites stay in this browser."}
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
                  onChange={(e) => query(e.target.value)}
                  placeholder="Search by name, state or region"
                  aria-label="Search places"
                />
                <div className="filter">
                  {["All", "Breaks", "Mountains"].map((k) => (
                    <button
                      key={k}
                      aria-pressed={kind === k}
                      className={kind === k ? "active" : ""}
                      onClick={() => filter(k)}
                    >
                      {k}
                    </button>
                  ))}
                </div>
                <div className="tight">
                  <span className="muted">Star places to save them</span>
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
