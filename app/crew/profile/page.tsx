"use client";

import { useCrew } from "@/components/features/crew/context";
import { Progress, TrophyCase } from "@/components/features/crew/Instruments";
import ProfileSetup from "../ProfileSetup";
import ui from "../crew.module.css";

export default function ProfilePage() {
  const { profile, board, name, catalog, update } = useCrew();
  return (
    <div className={ui.stack}>
      <ProfileSetup name={name} catalog={catalog} profile={profile} badges={board.mine.badges} update={update} />
      <Progress />
      <TrophyCase badges={board.mine.badges} />
    </div>
  );
}
