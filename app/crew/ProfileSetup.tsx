"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import Account from "@/components/feed/Account";
import Icon from "@/components/feed/Icon";
import { mountainStyle, waveStyle } from "@/lib/forecastArt";
import { useAccount, refreshAccount } from "@/lib/stars";
import type { Profile } from "@/lib/crew/models";
import { getMyProfile, ProfileError, saveMyProfile } from "@/lib/platform/crew";
import PhotoEditor, { type PhotoHandle } from "./PhotoEditor";
import styles from "./profile.module.css";

type Places = { id: string; label: string }[];
type Catalog = { mountains: Places; breaks: Places };
const sportNames = { ski: "Ski", surf: "Surf" };
const failure = (error: unknown) => error instanceof ProfileError ? error.message : "Please try again.";

export default function ProfileSetup(catalog: Catalog) {
  const { user, status } = useAccount();
  if (user) return <Member key={user.name} name={user.name} {...catalog} />;
  if (status === "checking") return <p role="status">Checking sign-in…</p>;
  return (
    <div className={styles.columns}>
      <section className={"hero " + styles.welcome}>
        <div aria-hidden className="scene forecast-art" style={waveStyle(6, 10)} />
        <h1>Your profile</h1>
        <p>Choose a photo, a home break and a favorite mountain.</p>
        <div className={styles.caption}><Icon name="target" />Private by default</div>
      </section>
      <div className={styles.login}>
        <Account create invite="" clearInvite={() => {}} showLogin={false} inProfile />
      </div>
    </div>
  );
}

function Member({ name, ...catalog }: Catalog & { name: string }) {
  const [profile, setProfile] = useState<Profile | null>();
  const [problem, setProblem] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    let current = true;
    getMyProfile().then(p => {
      if (current) setProfile(p);
    }).catch(error => {
      if (!current) return;
      if (error instanceof ProfileError && error.status === 401) void refreshAccount(true);
      setProblem(failure(error));
    });
    return () => { current = false; };
  }, [attempt]);
  if (problem) return (
    <div className="ne-members"><p role="alert">{problem}</p>
      <button className="link" onClick={() => { setProblem(""); setAttempt(n => n + 1); }}>Try again</button>
    </div>
  );
  if (profile === undefined) return <p role="status">Loading profile…</p>;
  return <Editor key={profile?.updated_at ?? "new"} {...catalog} name={name} profile={profile} saved={saved}
    onChange={() => setSaved(false)} onSaved={next => { setProfile(next); setSaved(true); }} />;
}

function Location({ label, options, value, onChange }: {
  label: string; options: Places; value: string; onChange: (value: string) => void;
}) {
  return (
    <label>{label}
      <select value={value} onChange={e => onChange(e.target.value)}>
        <option value="">Choose later</option>
        {options.map(place => <option key={place.id} value={place.id}>{place.label}</option>)}
      </select>
    </label>
  );
}

function Editor({ mountains, breaks, name, profile, saved, onChange, onSaved }: Catalog & {
  name: string; profile: Profile | null; saved: boolean; onChange: () => void; onSaved: (p: Profile) => void;
}) {
  const photo = useRef<PhotoHandle>(null);
  const [displayName, setDisplayName] = useState(profile?.display_name ?? name);
  const [bio, setBio] = useState(profile?.bio ?? "");
  const [sports, setSports] = useState<Profile["sports"]>(profile?.sports ?? []);
  const [mountain, setMountain] = useState(profile?.home_mountain_id?.replace(/-2$/, "") ?? "");
  const [spot, setSpot] = useState(profile?.home_spot_id ?? "");
  const [visibility, setVisibility] = useState<Profile["visibility"]>(profile?.visibility ?? "private");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState("");
  const heading = displayName.trim() || name;
  const initials = heading.split(/\s+/).slice(0, 2).map(part => Array.from(part)[0]).join("").toUpperCase();
  const skiing = sports.includes("ski") || !!mountain;
  const art = skiing && mountain ? mountainStyle(mountain, null) :
    skiing ? { ...mountainStyle(undefined, null), "--art-image": "url(/atlas/range.webp)" } : waveStyle(6, 10);
  function changed() {
    if (problem) setProblem("");
    if (saved) onChange();
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || loading || !displayName.trim()) return;
    setProblem("");
    setBusy(true);
    try {
      const next = await saveMyProfile({
        display_name: displayName.trim(), bio: bio.trim(), sports,
        home_mountain_id: mountain || undefined, home_spot_id: spot || undefined,
        visibility, crew_id: visibility === "crew" ? profile?.crew_id ?? undefined : undefined,
        avatar_rgb: photo.current?.pixels(),
      }, !profile);
      onSaved(next);
    } catch (error) {
      if (error instanceof ProfileError && error.status === 401) void refreshAccount(true);
      setProblem(failure(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className={styles.columns} onSubmit={submit} onChange={changed} aria-busy={busy}>
      <section className={"hero " + styles.preview} aria-label="Profile preview">
        <div className="scene forecast-art" aria-hidden style={art} data-ski={mountain ? "" : undefined} />
        <PhotoEditor ref={photo} photo={profile?.avatar_rgb ?? null} initials={initials}
          changed={changed} busy={busy || loading} setLoading={setLoading} />
        <div className={styles.identity}>
          <h1>{heading}</h1>
          <p>@{name}</p>
        </div>
        <div className={styles.caption}>
          {sports.map(sport => <span key={sport}><Icon name={sport === "ski" ? "Snow" : "Surf"} />{sportNames[sport]}</span>)}
          <span>{visibility === "friends" ? "Friends" : visibility === "crew" ? "Crew" : "Private"}</span>
        </div>
      </section>
      <section className={"paper ne-members " + styles.details}>
        <h2>{profile ? "Edit profile" : "Set up your profile"}</h2>
        <fieldset disabled={busy}>
          <label>Display name
            <input required autoComplete="nickname" maxLength={60} value={displayName}
              onChange={e => setDisplayName(e.target.value)} />
          </label>
          <label>About me
            <textarea value={bio} rows={2} maxLength={400} onChange={e => setBio(e.target.value)}
              placeholder="A favorite run, break or way to spend a day" />
          </label>
          <div>
            <div className={styles.label} id="sports">My sports</div>
            <div role="group" aria-labelledby="sports" className="filter">
              {(["surf", "ski"] as const).map(sport => {
                const active = sports.includes(sport);
                return <button type="button" key={sport} aria-pressed={active} className={active ? "active" : ""}
                  onClick={() => {
                    setSports(active ? sports.filter(s => s !== sport) : [...sports, sport]);
                    changed();
                  }}>
                  <Icon name={sport === "ski" ? "Snow" : "Surf"} />{sportNames[sport]}
                </button>;
              })}
            </div>
          </div>
          <div className={styles.locations}>
            <Location label="Home break" options={breaks} value={spot} onChange={setSpot} />
            <Location label="Home mountain" options={mountains} value={mountain} onChange={setMountain} />
          </div>
          <label>Who can see my profile and photo
            <select value={visibility} onChange={e => setVisibility(e.target.value as Profile["visibility"])}>
              <option value="private">Only me</option>
              <option value="friends">Accepted friends</option>
              {profile?.crew_id && <option value="crew">My current crew</option>}
            </select>
          </label>
        </fieldset>
        {problem && <p role="alert">{problem}</p>}
        <div role="status">
          {saved ? <div className={styles.saved}>Profile saved <Link href="/" prefetch={false}>Back to feed <Icon name="next" /></Link></div> :
            <button type="submit" className="ne-submit" disabled={busy || loading || !displayName.trim()}>
              {busy ? "Saving…" : loading ? "Preparing photo…" : "Save profile"}
            </button>}
        </div>
      </section>
    </form>
  );
}
