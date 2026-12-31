"use client";

import { createContext, useContext } from "react";
import type { CrewClient } from "@/lib/crew/client";
import type { MemberProfile, Standings } from "@/lib/crew/league";

type Places = { id: string; name: string; label: string }[];
export type Catalog = { mountains: Places; breaks: Places };
export type Session = {
  crewClient: CrewClient;
  personal: boolean;
  profile: MemberProfile;
  name: string;
  catalog: Catalog;
  board: Standings;
  serverOffset: number;
  refresh: () => void;
  update: (profile: MemberProfile) => void;
};
export const CrewContext = createContext<Session | null>(null);
export function useCrew() {
  const session = useContext(CrewContext);
  if (!session) throw Error("Crew session required");
  return session;
}
