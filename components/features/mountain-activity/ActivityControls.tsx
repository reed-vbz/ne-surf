"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useCrew } from "@/components/features/crew/context";
import { reason, RequestError } from "@/lib/crew/client";
import { lengthText, sportName, speedText, valueText, type Sport } from "@/lib/crew/competition";
import type { Entry } from "@/lib/crew/league";
import { type Unit, useUnit } from "@/lib/units";
import { readGpx } from "./recording";
import { distanceText, RunBreakdown } from "./RunBreakdown";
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
  const speed = row.max_speed_mps ? " · " + speedText(row.max_speed_mps, unit) : "";
  return lengthText(row.vertical_down_m ?? 0, unit) + " · " + n + (n === 1 ? " run" : " runs") + speed;
}

export function ActivityControls({ savedRevision = 0 }: { savedRevision?: number }) {
  const { profile, board, refresh, crewClient, personal } = useCrew();
  const unit = useUnit();
  const competing = board.players.some((p) => p.id === board.self && p.competing);
  const [rows, setRows] = useState<Entry[]>([]);
  const [expanded, setExpanded] = useState<string>();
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
  const fetchEntries = useCallback((after?: Entry, signal?: AbortSignal) => {
    const id = ++revision.current;
    const current = () => !signal?.aborted && id === revision.current;
    return crewClient.entries(after, signal)
      .then(page => {
        if (!current()) return;
        setRows(existing => after ? [...existing, ...page] : page);
        setMore(page.length === 25);
      })
      .catch(error => { if (current()) setProblem(reason(error)); })
      .finally(() => { if (current()) setLoading(false); });
  }, [crewClient]);
  function load(after?: Entry) {
    setLoading(true);
    setProblem("");
    return fetchEntries(after);
  }
  useEffect(() => {
    // Refresh the list in place after a device save. Remounting here would
    // clear a GPX file the user has selected but has not yet imported.
    const request = new AbortController();
    void fetchEntries(undefined, request.signal);
    return () => request.abort();
  }, [fetchEntries, savedRevision]);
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
      await crewClient.import({ sport, share: share && competing, humanPowered, tracks }, profile.member_id);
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
      <details className={ui.importer} open={chosen || (!rows.length && !loading)}>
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
          {!personal && <label className={"ne-import " + ui.check}>
            <input
              type="checkbox"
              disabled={!competing || !!busy}
              checked={share && competing}
              onChange={(e) => setShare(e.target.checked)}
            />
            Share score with Crew
          </label>}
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
        <div key={r.id}>
          <div className={ui.entry}>
            <div>
              <b>{sportName[r.sport]}</b>
              <small>{date.format(new Date(r.started_at))} ET</small>
              <small>{summary(r, unit)}</small>
              {r.quality === "validated" && (
                <small>
                  {distanceText(r.distance_m ?? 0, unit)} · {valueText("water", r.moving_seconds ?? 0, unit)} moving
                </small>
              )}
              {r.quality === "validated" && r.sport !== "surf" && (
                <button className={"link " + ui.link} aria-expanded={expanded === r.id}
                  onClick={() => setExpanded(expanded === r.id ? undefined : r.id)}>
                  {expanded === r.id ? "Hide breakdown" : r.sport === "touring" ? "Climb breakdown" : "Run breakdown"}
                </button>
              )}
            </div>
            {personal ? <small>Private</small> : <button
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
            </button>}
          </div>
          {expanded === r.id && <RunBreakdown entry={r} />}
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
        {personal ? "Your recordings and scores are visible only to you." : competing
          ? "Tap a recording’s status to put it on the board or keep it private."
          : "Leaderboard sharing is off in your profile. Any previously shared scores stay hidden until you opt back in."}
      </p>
    </section>
  );
}
