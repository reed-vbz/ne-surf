import type { Metadata } from "next";
import Link from "next/link";
import LogoMark from "@/components/brand/LogoMark";
import Icon from "@/components/feed/Icon";
import { SPOTS } from "@/lib/spots";
import { stateCode } from "@/lib/mountainBrowser";
import catalog from "@/public/data/mountains.json";
import "@/components/forecast-art.css";
import "@/components/feed/feed.css";
import ProfileSetup from "./ProfileSetup";
import styles from "./profile.module.css";

export const metadata: Metadata = {
  title: "My profile",
  description: "Personalize your Nor’easter profile, photo and home locations.",
  robots: { index: false, follow: false },
};

function choice({ id, name }: { id: string; name: string }) {
  return { id, label: name + " · " + stateCode(id) };
}
function sortPlaces(a: ReturnType<typeof choice>, b: ReturnType<typeof choice>) {
  return a.label.localeCompare(b.label, "en");
}

// Send only the names and IDs, never the full spot/terrain catalog.
const mountains = catalog.mountains.filter(m => m.page && ![
  "yawgoo-valley-ski-area-ri-2", "belle-neige-qc-2", "mont-grand-fonds-qc-2", "cochran-s-ski-area-vt-2",
].includes(m.id)).map(choice).sort(sortPlaces);
const breaks = SPOTS.map(choice).sort(sortPlaces);

export default function CrewPage() {
  return (
    <div className={"forecast-home " + styles.shell}>
      <header>
        <div className={"wrap top " + styles.top}>
          <div className="logo"><LogoMark size={37} />Nor’easter</div>
          <Link href="/" className={"link " + styles.back} prefetch={false}><Icon name="next" />Back to feed</Link>
        </div>
      </header>
      <main className={"wrap " + styles.main}>
        <div className="legend">
          <span><Icon name="target" /><span>My feed</span><i>/</i>Profile</span>
        </div>
        <ProfileSetup mountains={mountains} breaks={breaks} />
      </main>
    </div>
  );
}
