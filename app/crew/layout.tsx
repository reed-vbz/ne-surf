import type { Metadata } from "next";
import type { ReactNode } from "react";
import ForecastFrame from "@/components/feed/ForecastFrame";
import { SPOTS } from "@/lib/spots";
import { stateCode } from "@/lib/mountainBrowser";
import catalog from "@/public/data/mountains.json";
import "@/components/forecast-art.css";
import "@/components/report.css";
import "@/components/feed/feed.css";
import CrewShell from "./CrewShell";

export const metadata: Metadata = {
  title: "Crew",
  description: "Your season, shared standings and mountain reports.",
  robots: { index: false, follow: false },
};

const aliases = new Set([
  "yawgoo-valley-ski-area-ri-2",
  "belle-neige-qc-2",
  "mont-grand-fonds-qc-2",
  "cochran-s-ski-area-vt-2",
]);
function places(rows: { id: string; name: string }[]) {
  return rows
    .map(({ id, name }) => ({ id, name, label: name + " · " + stateCode(id) }))
    .sort((a, b) => a.label.localeCompare(b.label, "en"));
}
const choices = {
  mountains: places(catalog.mountains.filter((m) => m.page && !aliases.has(m.id))),
  breaks: places(SPOTS),
};

export default function CrewLayout({ children }: { children: ReactNode }) {
  return (
    <ForecastFrame map={false} feed={<CrewShell catalog={choices}>{children}</CrewShell>}>
      {null}
    </ForecastFrame>
  );
}
