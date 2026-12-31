"use client";

import Link from "next/link";
import { useState } from "react";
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

export default function ProfilePage() {
  const { profile, board, name, catalog, update, crewClient, personal } = useCrew();
  return (
    <div className={ui.stack}>
      <Link href="/crew/log" className={"sideItem " + ui.row}>
        <span><strong>My ski log</strong><small>Track runs, import GPX and review scores</small></span>
        <span aria-hidden>↗</span>
      </Link>
      <ProfileSetup personal={personal} crewClient={crewClient} name={name} catalog={catalog} profile={profile} badges={board.mine.badges} update={update} />
      <ShareSignup />
      <Progress />
      <TrophyCase badges={board.mine.badges} />
    </div>
  );
}
