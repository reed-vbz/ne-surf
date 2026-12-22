"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import Link from "next/link";
import Icon from "@/components/feed/Icon";
import LogoMark from "@/components/brand/LogoMark";
import { CrewContext, type Catalog } from "@/components/features/crew/context";
import { useAccount } from "@/lib/stars";
import { crewClient, reason, RequestError } from "@/lib/crew/client";
import type { MemberProfile, Standings } from "@/lib/crew/league";
import ProfileSetup, { Guest } from "./ProfileSetup";
import styles from "./profile.module.css";
import ui from "./crew.module.css";

const pages = [
  ["/crew", "Crew"],
  ["/crew/leaderboard", "Standings"],
  ["/crew/mountains", "Reports"],
  ["/crew/profile", "Profile"],
];

function Member({ catalog, name, children }: { catalog: Catalog; name: string; children: ReactNode }) {
  const path = usePathname();
  const [profile, setProfile] = useState<MemberProfile | null>();
  const [board, setBoard] = useState<Standings>();
  const [serverOffset, setServerOffset] = useState(0);
  const memberId = useRef<string | null>(null);
  const [problem, setProblem] = useState("");
  const [saved, setSaved] = useState(false);
  const current = useRef<AbortController | null>(null);
  const refresh = useCallback((readProfile = false) => {
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    const { signal } = controller;
    async function sync() {
      try {
        if (readProfile) {
          const record = await crewClient.profile(signal);
          if (signal.aborted) return;
          memberId.current = record?.member_id ?? null;
          setProfile(record);
          if (!record) {
            setBoard(undefined);
            setProblem("");
            return;
          }
        }
        const data = await crewClient.board(signal);
        if (!signal.aborted) {
          if (data.self !== memberId.current) {
            setBoard(undefined);
            setProfile(undefined);
            setProblem("Your account changed. Reload Crew.");
            return;
          }
          setServerOffset(Date.parse(data.now) - Date.now());
          setBoard(data);
          setProblem("");
        }
      } catch (e) {
        if (signal.aborted) return;
        if (e instanceof RequestError && [401, 403, 404].includes(e.status)) {
          setProfile(undefined);
          setBoard(undefined);
        }
        setProblem(reason(e));
      }
    }
    void sync();
  }, []);
  useEffect(() => {
    refresh(true);
    return () => current.current?.abort();
  }, [refresh]);
  const enrolled = !!profile;
  useEffect(() => {
    if (!enrolled) return;
    function resume() {
      if (!document.hidden) refresh();
    }
    const interval = setInterval(resume, 60000);
    document.addEventListener("visibilitychange", resume);
    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [refresh, enrolled]);
  function update(next: MemberProfile) {
    setSaved(!profile);
    memberId.current = next.member_id;
    setProfile(next);
    refresh();
  }
  const page = pages.find(([url]) => url === path);
  return (
    <>
      <div className="legend">
        <span>
          <Icon name="target" />
          <span>Nor’easter</span>
          <i>/</i>
          {profile ? page?.[1] : "Profile"}
        </span>
        {board && (
          <span>
            {board.season}–{String(board.season + 1).slice(2)}
          </span>
        )}
      </div>
      {problem && (
        <div role="alert" className={"ne-members " + ui.notice}>
          {problem}
          <button className="link" onClick={() => refresh(!profile)}>
            Try again
          </button>
        </div>
      )}
      {profile === null ? (
        <ProfileSetup name={name} catalog={catalog} profile={null} badges={[]} update={update} />
      ) : !profile || !board ? (
        !problem && <p role="status">Loading Crew…</p>
      ) : (
        <>
          <nav aria-label="Crew" className={"ne-days " + ui.nav}>
            {pages.map(([url, label]) => (
              <Link
                key={url}
                aria-current={url === path ? "page" : undefined}
                href={url}
                onClick={() => setSaved(false)}
              >
                {label}
              </Link>
            ))}
          </nav>
          {saved && (
            <p role="status" className={ui.notice}>
              Profile saved <Link href="/crew/profile">Edit profile</Link>
            </p>
          )}
          <CrewContext.Provider value={{ catalog, name, board, profile, serverOffset, update, refresh }}>
            {children}
          </CrewContext.Provider>
        </>
      )}
    </>
  );
}

export default function CrewShell({ catalog, children }: { catalog: Catalog; children: ReactNode }) {
  const { user, status } = useAccount();
  return (
    <div className={"forecast-home " + styles.shell + " " + ui.shell} data-mode="snow">
      <header>
        <div className={"wrap top " + styles.top}>
          <div className="logo">
            <LogoMark size={37} />
            Nor’easter
          </div>
          <Link href="/" className={"link " + styles.back} prefetch={false}>
            <Icon name="next" />
            Back to feed
          </Link>
        </div>
      </header>
      <main className={"wrap " + styles.main}>
        {user ? (
          <Member key={user.name} name={user.name} catalog={catalog}>
            {children}
          </Member>
        ) : status === "checking" ? (
          <p role="status">Checking sign-in…</p>
        ) : (
          <Guest />
        )}
      </main>
    </div>
  );
}
