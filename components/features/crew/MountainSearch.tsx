"use client";

import { useEffect, useRef, useState } from "react";
import MountainFilters, { useSummitHistory } from "@/components/feed/MountainFilters";
import Icon from "@/components/feed/Icon";
import { compareMountains, stateCode, totals, type SnowDays } from "@/lib/mountainBrowser";
import { useUnit } from "@/lib/units";
import { fromCm, snowUnit } from "@/lib/crew/competition";
import { useCrew } from "./context";
import ui from "@/app/crew/crew.module.css";

export default function MountainSearch({ choose, close }: { choose: (id: string) => void; close: () => void }) {
  const { catalog } = useCrew();
  const dialog = useRef<HTMLDialogElement>(null);
  const [area, setArea] = useState("");
  const [days, setDays] = useState<SnowDays>(0);
  const [query, setQuery] = useState("");
  const history = useSummitHistory(days > 0);
  const snow = totals(history, days);
  const unit = useUnit();
  const list = catalog.mountains
    .filter(
      (m) => (!area || stateCode(m.id) === area) && m.label.toLowerCase().includes(query.trim().toLowerCase()),
    )
    .sort(compareMountains(snow));
  useEffect(() => {
    const d = dialog.current!;
    d.showModal();
    return () => d.close();
  }, []);
  return (
    <dialog
      aria-labelledby="mountain-lookup"
      ref={dialog}
      onCancel={close}
      onClick={(e) => {
        if (e.target === dialog.current) close();
      }}
    >
      <div className="modal">
        <div className="head">
          <h2 id="mountain-lookup">Mountains</h2>
          <button className="close" aria-label="Close" onClick={close}>
            <Icon name="close" />
          </button>
        </div>
        <input
          type="search"
          aria-label="Search mountains"
          placeholder="Search mountains"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <MountainFilters
          area={area}
          days={days}
          change={(a, d) => {
            setArea(a);
            setDays(d);
          }}
          count={list.length}
          through={history && history.dates.at(-1)}
          available={list.filter((p) => snow.has(p.id)).length}
        />
        {!list.length && <p>No matches. Try another name or state.</p>}
        {list.map((p) => (
          <button key={p.id} className={"sideItem " + ui.row} onClick={() => choose(p.id)}>
            <Icon name="peak" />
            <span className="grow">{p.label}</span>
            {days > 0 && snow.has(p.id) && (
              <span className="end">
                {fromCm(snow.get(p.id)! * 2.54, unit)} {snowUnit(unit)}
              </span>
            )}
          </button>
        ))}
      </div>
    </dialog>
  );
}
