"use client";

import Link from "next/link";
import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";
import { resumeTrail, ridePath } from "@/lib/rideLink";
import { platform } from "@/lib/platform";
import { useCrew } from "@/components/features/crew/context";
import { Progress, TrophyCase } from "@/components/features/crew/Instruments";
import ProfileSetup from "../ProfileSetup";
import ui from "../crew.module.css";

function ShareSignup() {
  const [feedback, setFeedback] = useState("");
  const [busy, setBusy] = useState(false);
  async function send() {
    if (busy) return;
    setBusy(true);
    const result = await platform.shareSignup().catch(() => "failed");
    setBusy(false);
    setFeedback(result === "copied" ? "Sign-up link copied"
      : result === "failed" ? "Open /crew/profile and copy the address."
      : "");
  }
  return (
    <button type="button" className={"sideItem " + ui.row} disabled={busy} onClick={send} aria-label="Share sign-up link">
      <span>
        <strong>Share sign-up link</strong>
        <small role="status">{feedback || "Anyone can join. Your ski log stays private."}</small>
      </span>
      <span aria-hidden>↗</span>
    </button>
  );
}

function AlpineRide() {
  const { profile, catalog } = useCrew();
  const query = useSearchParams();
  const mountain = catalog.mountains.find((m) => m.id === query.get("m"));
  const back = mountain ? resumeTrail(query) : null;
  const home = profile.home_mountain_id?.replace(/-2$/, "") || "cannon-mountain-nh";
  return (
    <Link href={back ?? ridePath(home)} prefetch={false} className={"sideItem " + ui.row}>
      <span>
        <strong>{back ? "Continue Alpine Ride" : "Alpine Ride"}</strong>
        <small>{back ? mountain?.name : "Customize your rider and play the trails"}</small>
      </span>
      <span aria-hidden>↗</span>
    </Link>
  );
}

export default function ProfilePage() {
  const { profile, board, name, catalog, update, crewClient, personal } = useCrew();
  return (
    <div className={ui.stack}>
      <Link href="/crew/log" className={"sideItem " + ui.row}>
        <span><strong>My ski log</strong><small>Track runs, import GPX and review scores</small></span>
        <span aria-hidden>↗</span>
      </Link>
      <ProfileSetup personal={personal} crewClient={crewClient} name={name} catalog={catalog} profile={profile} badges={board.mine.badges} update={update} />
      <Suspense fallback={null}><AlpineRide /></Suspense>
      <ShareSignup />
      <Progress />
      <TrophyCase badges={board.mine.badges} />
    </div>
  );
}
