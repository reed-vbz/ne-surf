"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
import Link from "next/link";
import Account from "@/components/feed/Account";
import Icon from "@/components/feed/Icon";
import LogoMark from "@/components/brand/LogoMark";
import { CrewContext, type Catalog } from "@/components/features/crew/context";
import { resumeTrail } from "@/lib/rideLink";
import { useAccount } from "@/lib/stars";
import { clientFor, reason, RequestError } from "@/lib/crew/client";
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

const personalPages = [
  ["/crew/log", "Ski log"],
  ["/crew/profile", "Profile"],
];

function Member({ catalog, name, children, binding, personal }: {
  catalog: Catalog; name: string; children: ReactNode; binding: string; personal: boolean;
}) {
  const crewClient = useMemo(() => clientFor(binding), [binding]);
  const router = useRouter();
  const path = usePathname();
  const [profile, setProfile] = useState<MemberProfile | null>();
  const [board, setBoard] = useState<Standings>();
  const [serverOffset, setServerOffset] = useState(0);
  const memberId = useRef<string | null>(null);
  const [problem, setProblem] = useState("");
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    if (!saved) return;
    const timer = setTimeout(() => setSaved(false), 6000);
    return () => clearTimeout(timer);
  }, [saved]);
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
        if (e instanceof RequestError && [401, 403, 404, 412].includes(e.status)) {
          setProfile(undefined);
          setBoard(undefined);
        }
        setProblem(reason(e));
      }
    }
    void sync();
  }, [crewClient]);
  useEffect(() => {
    refresh(true);
    return () => current.current?.abort();
  }, [refresh]);
  const enrolled = !!profile;
  const goToLog = personal && path !== "/crew/profile" && path !== "/crew/log";
  useEffect(() => {
    if (goToLog) router.replace("/crew/log");
  }, [goToLog, router]);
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
    if (!profile && path === "/crew/profile") {
      const query = new URLSearchParams(window.location.search);
      const ride = catalog.mountains.some((m) => m.id === query.get("m")) && resumeTrail(query);
      if (ride) router.replace(ride);
      else if (personal) router.replace("/crew/log");
    }
    memberId.current = next.member_id;
    setProfile(next);
    refresh();
  }
  const links = personal ? personalPages : pages;
  const page = links.find(([url]) => url === path) ?? (path === "/crew/log" ? personalPages[0] : undefined);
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
      {goToLog ? (
        <Link href="/crew/log" className={ui.link}>Open my ski log</Link>
      ) : profile === null ? (
        <ProfileSetup crewClient={crewClient} personal={personal} name={name} catalog={catalog} profile={null} badges={[]} update={update} />
      ) : !profile || !board ? (
        !problem && <p role="status">{personal ? "Loading your profile…" : "Loading Crew…"}</p>
      ) : (
        <>
          <nav aria-label={personal ? "My account" : "Crew"} className={"ne-days " + ui.nav} data-personal={personal || undefined}>
            {links.map(([url, label]) => (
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
          {saved && path !== "/crew/profile" && (
            <p role="status" className={ui.notice}>
              Profile saved <Link href="/crew/profile">Edit profile</Link>
            </p>
          )}
          <CrewContext.Provider value={{ crewClient, personal, catalog, name, board, profile, serverOffset, update, refresh }}>
            {children}
          </CrewContext.Provider>
        </>
      )}
      {(path === "/crew/profile" || profile === null || (!!problem && !board)) && (
        <div className={styles.login}>
          <Account create={false} invite="" clearInvite={() => {}} showLogin={false} inProfile />
        </div>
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
          <Member key={user.binding} binding={user.binding} personal={user.personal} name={user.name} catalog={catalog}>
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
