"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useCrew } from "@/components/features/crew/context";
import { crewClient, reason, RequestError } from "@/lib/crew/client";
import { lengthText, sportName, valueText, type Sport } from "@/lib/crew/competition";
import type { Entry } from "@/lib/crew/league";
import { type Unit, useUnit } from "@/lib/units";
import { readGpx } from "./recording";
import ui from "@/app/crew/crew.module.css";

const date = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "numeric",
  minute: "numeric",
});
function summary(row: Entry, unit: Unit) {
  if (row.quality !== "validated") return row.quality === "rejected" ? "Didn’t qualify" : "Awaiting validation";
  if (row.sport === "surf")
    return (row.waves ?? 0) + " estimated waves · " + valueText("water", row.moving_seconds ?? 0, unit);
  if (row.sport === "touring") return lengthText(row.vertical_up_m ?? 0, unit) + " earned";
  const n = row.run_count ?? 0;
  return lengthText(row.vertical_down_m ?? 0, unit) + " · " + n + (n === 1 ? " run" : " runs");
}

export function ActivityControls() {
  const { profile, board, refresh } = useCrew();
  const unit = useUnit();
  const competing = board.players.some((p) => p.id === board.self && p.competing);
  const [rows, setRows] = useState<Entry[]>([]);
  const [loading, setLoading] = useState(true);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState("");
  const [problem, setProblem] = useState("");
  const [status, setStatus] = useState("");
  const [sport, setSport] = useState<Sport>(profile.sports[0] ?? "ski");
  const [share, setShare] = useState(false);
  const [chosen, setChosen] = useState(false);
  const upload = useRef<HTMLInputElement>(null);
  const revision = useRef(0);
  const load = useCallback(async (after?: Entry) => {
    const id = ++revision.current;
    setLoading(true);
    setProblem("");
    try {
      const page = await crewClient.entries(after);
      if (id === revision.current) {
        setRows((existing) => (after ? [...existing, ...page] : page));
        setMore(page.length === 25);
      }
    } catch (e) {
      if (id === revision.current) setProblem(reason(e));
    } finally {
      if (id === revision.current) setLoading(false);
    }
  }, []);
  useEffect(() => {
    let live = true;
    crewClient
      .entries()
      .then((page) => {
        if (live) {
          setRows(page);
          setMore(page.length === 25);
        }
      })
      .catch((e) => {
        if (live) setProblem(reason(e));
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, []);
  async function toggle(item: Entry) {
    if (busy || loading) return;
    setProblem("");
    setStatus("");
    setBusy(item.id);
    try {
      await crewClient.choice(item.id, !item.shared);
      setRows((old) => old.map((r) => (r.id === item.id ? { ...r, shared: !r.shared } : r)));
      setStatus(
        item.shared
          ? "Activity is private."
          : item.quality === "validated"
            ? "Added to the leaderboard."
            : "Sharing enabled for qualifying scores.",
      );
      refresh();
    } catch (e) {
      setProblem(reason(e));
    } finally {
      setBusy("");
    }
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const file = upload.current?.files?.[0];
    const humanPowered = new FormData(event.currentTarget).has("humanPowered");
    if (!file || busy) return;
    setProblem("");
    setStatus("");
    setBusy("upload");
    try {
      const tracks = await readGpx(file);
      await crewClient.import({ sport, share: share && competing, humanPowered, tracks });
      setStatus("Recording verified. Repeat imports count once.");
      if (upload.current) upload.current.value = "";
      setChosen(false);
      setShare(false);
      refresh();
      await load();
    } catch (e) {
      setProblem(
        e instanceof RequestError
          ? e.status === 400
            ? "No qualifying activity. Check timestamps, elevation and recording quality. Use a single Eastern day up to 12 hours."
            : e.status === 409
              ? "This time overlaps an existing recording."
              : e.message
          : e instanceof Error
            ? e.message
            : "Couldn’t open this file.",
      );
    } finally {
      setBusy("");
    }
  }
  return (
    <section id="activity" className={"paper " + ui.section}>
      <h2>My activities</h2>
      <details className={ui.importer} open={!rows.length && !loading}>
        <summary>Import a recording</summary>
        <form className="ne-members" onSubmit={submit}>
          <p className={ui.hint}>
            Upload one day of timestamped GPX. Nor’easter checks your coordinates on the server and saves only
            summaries and segment times.
          </p>
          <label>
            Sport
            <select value={sport} onChange={(e) => setSport(e.target.value as Sport)} disabled={!!busy}>
              {Object.entries(sportName).map(([s, name]) => (
                <option key={s} value={s}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          {sport === "touring" && (
            <label className={"ne-import " + ui.check}>
              <input type="checkbox" name="humanPowered" required disabled={!!busy} />I climbed under my own power.
            </label>
          )}
          <label>
            GPX track
            <input
              ref={upload}
              required
              type="file"
              accept=".gpx,application/gpx+xml"
              disabled={!!busy}
              onChange={(e) => setChosen(!!e.target.files?.length)}
            />
          </label>
          <label className={"ne-import " + ui.check}>
            <input
              type="checkbox"
              disabled={!competing || !!busy}
              checked={share && competing}
              onChange={(e) => setShare(e.target.checked)}
            />
            Share score with Crew
          </label>
          <button className="ne-submit" disabled={!chosen || !!busy || loading}>
            {busy === "upload" ? "Checking track…" : "Import GPX"}
          </button>
        </form>
      </details>
      {problem && (
        <div role="alert" className={ui.notice}>
          {problem}
          <button className="link" disabled={!!busy || loading} onClick={() => void load()}>
            Refresh
          </button>
        </div>
      )}
      {status && (
        <p role="status" className={ui.hint}>
          {status}
        </p>
      )}
      {rows.map((r) => (
        <div key={r.id} className={ui.entry}>
          <div>
            <b>{sportName[r.sport]}</b>
            <small>{date.format(new Date(r.started_at))} ET</small>
            <small>{summary(r, unit)}</small>
          </div>
          <button
            type="button"
            aria-pressed={r.shared}
            aria-label={"Share " + sportName[r.sport] + " on " + date.format(new Date(r.started_at))}
            className={ui.toggle}
            disabled={!!busy || loading || (!competing && !r.shared)}
            onClick={() => void toggle(r)}
          >
            {busy === r.id
              ? "Saving…"
              : !r.shared
                ? "Private"
                : !competing
                  ? "Hidden"
                  : r.quality === "validated"
                    ? "On board"
                    : "Unranked"}
          </button>
        </div>
      ))}
      {loading && (
        <p role="status" className={ui.hint}>
          Loading recordings…
        </p>
      )}
      {more && (
        <button className="link" disabled={!!busy || loading} onClick={() => void load(rows.at(-1))}>
          Earlier activities
        </button>
      )}
      <p className={ui.hint}>
        {competing
          ? "Tap a recording’s status to put it on the board or keep it private."
          : "Leaderboard sharing is off in your profile. Any previously shared scores stay hidden until you opt back in."}
      </p>
    </section>
  );
}
