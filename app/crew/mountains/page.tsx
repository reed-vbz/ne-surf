"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import Icon from "@/components/feed/Icon";
import { useCrew } from "@/components/features/crew/context";
import { Reports } from "@/components/features/crew/Reports";
import MountainSearch from "@/components/features/crew/MountainSearch";
import { loadTrails } from "@/components/terrain/trails";
import { crewClient, reason } from "@/lib/crew/client";
import { fromCm, snowUnit, toCm } from "@/lib/crew/competition";
import { BANDS, SIGHT, SURFACES, WINDS, type CheckIn } from "@/lib/crew/league";
import { loadMountains } from "@/lib/mountains";
import { useUnit } from "@/lib/units";
import ui from "../crew.module.css";

function Trail({ mountain }: { mountain: string }) {
  const [choices, setChoices] = useState<string[]>();
  useEffect(() => {
    const c = new AbortController();
    async function run() {
      const m = (await loadMountains()).find((item) => item.id === mountain);
      const trails = m && !c.signal.aborted ? await loadTrails(m, c.signal) : null;
      if (!c.signal.aborted) setChoices(trails?.choices.map((t) => t.name).filter((s) => s.length <= 120) ?? []);
    }
    void run().catch(() => {
      if (!c.signal.aborted) setChoices([]);
    });
    return () => c.abort();
  }, [mountain]);
  if (!choices)
    return (
      <p className={ui.hint} role="status">
        Looking up trails…
      </p>
    );
  if (!choices.length) return null;
  return (
    <label>
      Trail
      <select name="trail" defaultValue="">
        <option value="">Entire area</option>
        {choices.map((t) => (
          <option key={t}>{t}</option>
        ))}
      </select>
    </label>
  );
}
function Options({
  name,
  label,
  values,
  required = false,
}: {
  name: string;
  label: string;
  values: readonly string[];
  required?: boolean;
}) {
  return (
    <label>
      {label}
      <select name={name} required={required} defaultValue="">
        <option value="">{required ? "Choose surface" : "Unspecified"}</option>
        {values.map((v) => (
          <option key={v}>{v}</option>
        ))}
      </select>
    </label>
  );
}
function Composer({ mountain, choose }: { mountain: string; choose: () => void }) {
  const { catalog, refresh } = useCrew();
  const [busy, setBusy] = useState(false);
  const [cm, setCm] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [posted, setPosted] = useState(false);
  const last = useRef<{ key: string; body: string } | null>(null);
  const unit = useUnit();
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!mountain || busy) return;
    const form = e.currentTarget;
    const data = new FormData(form);
    const field = (key: string) => String(data.get(key) ?? "").trim();
    const report: CheckIn = {
      mountain,
      band: field("band") as CheckIn["band"],
      area: field("area") || null,
      trail: field("trail") || null,
      surface: field("surface") as CheckIn["surface"],
      cm,
      wind: (field("wind") as CheckIn["wind"]) || null,
      sight: (field("sight") as CheckIn["sight"]) || null,
      lift: field("lift") ? Number(field("lift")) : null,
      note: field("note"),
    };
    setBusy(true);
    setPosted(false);
    setError("");
    try {
      const body = JSON.stringify(report);
      if (last.current?.body !== body) last.current = { body, key: crypto.randomUUID() };
      await crewClient.post(last.current.key, report);
      last.current = null;
      form.reset();
      setCm(null);
      setPosted(true);
      refresh();
    } catch (err) {
      setError(reason(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className={"paper ne-members " + ui.form} onSubmit={submit} onChange={() => setPosted(false)}>
      <h1>Mountain check-in</h1>
      <p className={ui.hint}>Your name and observation will be visible to Crew for 6 hours.</p>
      <fieldset disabled={busy}>
        <button type="button" className={"sideItem " + ui.row} onClick={choose}>
          <Icon name="peak" />
          <span className="grow">
            {catalog.mountains.find((m) => m.id === mountain)?.label || "Choose a mountain"}
          </span>
          <Icon name="find" />
        </button>
        <div className={ui.pair}>
          <label>
            Elevation
            <select name="band" defaultValue="mid">
              {Object.entries(BANDS).map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Area
            <input name="area" maxLength={80} placeholder="Bowl or lift" />
          </label>
        </div>
        {mountain && <Trail key={mountain} mountain={mountain} />}
        <div className={ui.pair}>
          <Options name="surface" label="Surface" values={SURFACES} required />
          <label>
            Fresh snow ({snowUnit(unit)})
            <input
              key={unit}
              type="number"
              min="0"
              max={unit === "ft" ? 787.4 : 2000}
              step="0.1"
              inputMode="decimal"
              placeholder="Optional"
              defaultValue={cm === null ? "" : fromCm(cm, unit)}
              onChange={(e) => setCm(e.target.value ? toCm(e.target.valueAsNumber, unit) : null)}
            />
          </label>
          <Options name="wind" label="Wind" values={WINDS} />
          <Options name="sight" label="Visibility" values={SIGHT} />
        </div>
        <label>
          Lift line (minutes)
          <input name="lift" type="number" min="0" max="240" inputMode="numeric" placeholder="Optional" />
        </label>
        <label>
          Notes
          <textarea name="note" maxLength={500} rows={2} placeholder="Where did you find the best snow?" />
        </label>
        <button type="submit" className="ne-submit" disabled={!mountain}>
          {busy ? "Posting…" : "Post Crew report"}
        </button>
        {posted && (
          <p className={ui.hint} role="status">
            Crew report posted.
          </p>
        )}
        {error && <p role="alert">{error}</p>}
        <small>Trail data © OpenStreetMap contributors, OpenSkiMap · ODbL</small>
      </fieldset>
    </form>
  );
}
export default function MountainPage() {
  const { profile, board } = useCrew();
  const [mountain, select] = useState(profile.home_mountain_id ?? "");
  const [search, open] = useState(false);
  return (
    <div className={ui.layout}>
      {board.shared ? (
        <Composer key={mountain} mountain={mountain} choose={() => open(true)} />
      ) : (
        <section className={"paper " + ui.section}>
          <h1>Mountain check-in</h1>
          <p className={ui.hint}>Share your profile with Crew before posting. You can stay off the leaderboard.</p>
          <Link href="/crew/profile" className={"link " + ui.link}>
            Edit profile <Icon name="next" />
          </Link>
        </section>
      )}
      <Reports selected={mountain} />
      {search && (
        <MountainSearch
          choose={(id) => {
            select(id);
            open(false);
          }}
          close={() => open(false)}
        />
      )}
    </div>
  );
}
