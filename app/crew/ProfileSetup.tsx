"use client";

import { useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import dynamic from "next/dynamic";
import Account from "@/components/feed/Account";
import Icon from "@/components/feed/Icon";
import { mountainStyle, waveStyle } from "@/lib/forecastArt";
import { type CrewClient, reason, RequestError } from "@/lib/crew/client";
import { badgeById, sportName, type Unlock, type Sport } from "@/lib/crew/competition";
import type { MemberProfile } from "@/lib/crew/league";
import type { Catalog } from "@/components/features/crew/context";
import PhotoEditor, { type PhotoHandle } from "./PhotoEditor";
import styles from "./profile.module.css";
import ui from "./crew.module.css";

const HomePicker = dynamic(() => import("@/components/features/crew/HomePicker"));

export function Guest() {
  return (
    <>
      <div className="legend">
        <span>
          <Icon name="target" />
          <span>Nor’easter</span>
          <i>/</i>My profile
        </span>
      </div>
      <div className={styles.columns}>
        <section className={"hero " + styles.welcome}>
          <div aria-hidden className="scene forecast-art" style={waveStyle(6, 10)} />
          <h1>Your profile</h1>
          <p>Track your runs, import GPS files and keep your ski stats together on every device.</p>
          <div className={styles.caption}>
            <Icon name="target" />
            Private by default
          </div>
        </section>
        <div className={styles.login}>
          <Account create invite="" clearInvite={() => {}} showLogin={false} inProfile />
        </div>
      </div>
    </>
  );
}

function Location({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: Catalog["mountains"];
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <label>
      {label}
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">Choose later</option>
        {options.map((place) => (
          <option key={place.id} value={place.id}>
            {place.label}
          </option>
        ))}
      </select>
    </label>
  );
}

export default function ProfileSetup({
  crewClient,
  personal,
  catalog: { mountains, breaks },
  name,
  profile,
  badges,
  update,
}: {
  crewClient: CrewClient;
  personal: boolean;
  catalog: Catalog;
  name: string;
  profile: MemberProfile | null;
  badges: Unlock[];
  update: (p: MemberProfile) => void;
}) {
  const [saved, setSaved] = useState(false);
  const [search, setSearch] = useState(false);
  const photo = useRef<PhotoHandle>(null);
  const [displayName, setDisplayName] = useState(profile?.display_name ?? name);
  const [bio, setBio] = useState(profile?.bio ?? "");
  const [sports, setSports] = useState<Sport[]>(profile?.sports ?? []);
  const [mountain, setMountain] = useState(profile?.home_mountain_id?.replace(/-2$/, "") ?? "");
  const [spot, setSpot] = useState(profile?.home_spot_id ?? "");
  const [share, setShare] = useState(!personal && (!profile || profile.visibility === "roster"));
  const [off, setOff] = useState(profile?.off_board ?? false);
  const [title, setTitle] = useState(profile?.equipped ?? "");
  const equipped = badges.some((b) => b.id === title) ? title : "";
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState("");
  const heading = displayName.trim() || name;
  const initials = heading
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => Array.from(part)[0])
    .join("")
    .toUpperCase();
  const skiing = sports.some((s) => s !== "surf") || !!mountain;
  const art =
    skiing && mountain
      ? mountainStyle(mountain, null)
      : skiing
        ? { ...mountainStyle(undefined, null), "--art-image": "url(/atlas/range.webp)" }
        : waveStyle(6, 10);
  function changed() {
    if (problem) setProblem("");
    if (saved) setSaved(false);
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || loading || !displayName.trim()) return;
    setProblem("");
    setBusy(true);
    try {
      const next = await crewClient.save({
        display_name: displayName.trim(),
        bio: bio.trim(),
        sports,
        home_mountain_id: mountain || undefined,
        home_spot_id: spot || undefined,
        share,
        off_board: !share || off,
        equipped: equipped || null,
        avatar_rgb: photo.current?.pixels(),
      }, profile);
      setSaved(true);
      update(next);
    } catch (error) {
      setProblem(error instanceof RequestError && error.status === 409
        ? "This profile changed on another device. Reload the latest profile before editing again."
        : reason(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <form className={styles.columns} onSubmit={submit} onChange={changed} aria-busy={busy}>
        <section className={"hero " + styles.preview} aria-label="Profile preview">
          <div className="scene forecast-art" aria-hidden style={art} data-ski={mountain ? "" : undefined} />
          <PhotoEditor
            ref={photo}
            photo={profile?.avatar_rgb ?? null}
            initials={initials}
            changed={changed}
            busy={busy || loading}
            setLoading={setLoading}
          />
          <div className={styles.identity}>
            <h1>{heading}</h1>
            <p>{badgeById.get(equipped)?.name ?? "@" + name}</p>
          </div>
          <div className={styles.caption}>
            {sports.map((sport) => (
              <span key={sport}>
                <Icon name={sport !== "surf" ? "Snow" : "Surf"} />
                {sportName[sport]}
              </span>
            ))}
            <span>{share ? "Crew" : "Private"}</span>
          </div>
        </section>
        <section className={"paper ne-members " + styles.details}>
          <h2>{profile ? "Edit profile" : "Set up your profile"}</h2>
          <fieldset disabled={busy}>
            <label>
              Display name
              <input
                required
                autoComplete="nickname"
                maxLength={60}
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
              />
            </label>
            <label>
              About me
              <textarea
                value={bio}
                rows={2}
                maxLength={400}
                onChange={(e) => setBio(e.target.value)}
                placeholder="A favorite run, break or way to spend a day"
              />
            </label>
            <div>
              <div className={styles.label} id="sports">
                My sports
              </div>
              <div role="group" aria-labelledby="sports" className={"filter " + ui.sports}>
                {(["ski", "snowboard", "touring", "surf"] as const).map((sport) => {
                  const active = sports.includes(sport);
                  return (
                    <button
                      type="button"
                      key={sport}
                      aria-pressed={active}
                      className={active ? "active" : ""}
                      onClick={() => {
                        setSports(active ? sports.filter((s) => s !== sport) : [...sports, sport]);
                        changed();
                      }}
                    >
                      <Icon name={sport !== "surf" ? "Snow" : "Surf"} />
                      {sportName[sport]}
                    </button>
                  );
                })}
              </div>
            </div>
            <button type="button" className={"link " + ui.link} onClick={() => setSearch(true)}>
              <Icon name="find" />
              Search home locations
            </button>
            <div className={styles.locations}>
              <Location label="Home break" options={breaks} value={spot} onChange={setSpot} />
              <Location label="Home mountain" options={mountains} value={mountain} onChange={setMountain} />
            </div>
            <label>
              Callsign
              <select value={equipped} onChange={(e) => setTitle(e.target.value)}>
                <option value="">{badges.length ? "No title" : "Unlock a badge to equip a title"}</option>
                {badges.map((b) => (
                  <option key={b.id} value={b.id}>
                    {badgeById.get(b.id)?.name}
                  </option>
                ))}
              </select>
            </label>
            {personal ? (
              <p className={ui.hint}>Only you can see your photo, saved places, recordings and scores.</p>
            ) : (<>
            <label>
              Profile and photo
              <select value={share ? "crew" : "private"} onChange={(e) => setShare(e.target.value === "crew")}>
                <option value="crew">Share with Crew</option>
                <option value="private">Private · only me</option>
              </select>
            </label>
            <label className={"ne-import " + ui.check}>
              <input
                type="checkbox"
                checked={!share || off}
                disabled={!share}
                onChange={(e) => setOff(e.target.checked)}
              />
              Private / off leaderboard
            </label>
            <p className={ui.hint}>
              {!share
                ? "Your profile, photo and activity stay hidden. Only shared profiles can post reports."
                : off
                  ? "Crew can see your profile and reports. Scores, titles and badges stay private."
                  : "Crew sees your profile and reports. Only activities you share count toward public stats, badges and titles."}
            </p>
            </>)}
          </fieldset>
          {problem && <p role="alert">{problem}</p>}
          <div role="status">
            {saved ? (
              <div className={styles.saved}>
                Profile saved{" "}
                <Link href={personal ? "/crew/log" : "/crew"}>
                  {personal ? "Open ski log" : "View Crew"} <Icon name="next" />
                </Link>
              </div>
            ) : (
              <button type="submit" className="ne-submit" disabled={busy || loading || !displayName.trim()}>
                {busy ? "Saving…" : loading ? "Preparing photo…" : "Save profile"}
              </button>
            )}
          </div>
        </section>
      </form>
      {search && (
        <HomePicker
          close={() => setSearch(false)}
          choose={(place) => {
            if (place.mountain) setMountain(place.id.replace(/-2$/, ""));
            else if (place.spot) setSpot(place.id);
            changed();
            setSearch(false);
          }}
        />
      )}
    </>
  );
}
