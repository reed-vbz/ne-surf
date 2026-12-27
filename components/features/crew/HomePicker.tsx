"use client";

import { useEffect, useState } from "react";
import Picker, { type Panel } from "@/components/feed/Picker";
import { coast, mountainPlaces, type Place } from "@/components/feed/model";
import { useStars } from "@/lib/stars";
import { loadMountains } from "@/lib/mountains";
import type { SnowDays } from "@/lib/mountainBrowser";

// Load the existing place browser only on demand. Its saved-star actions
// continue to use the existing account rather than a new favorites list.
export default function HomePicker({ choose, close }: { choose: (place: Place) => void; close: () => void }) {
  const [places, setPlaces] = useState<Place[]>(coast);
  const [problem, setProblem] = useState("");
  const [panel, setPanel] = useState<Panel>("find");
  const [browse, setBrowse] = useState<{ area: string; days: SnowDays }>({ area: "", days: 0 });
  const stars = useStars();
  useEffect(() => {
    let active = true;
    loadMountains()
      .then((mountains) => {
        if (active) setPlaces([...coast, ...mountainPlaces(mountains)]);
      })
      .catch(() => {
        if (active) setProblem("Use the home mountain list if search is unavailable.");
      });
    return () => {
      active = false;
    };
  }, []);
  return (
    <Picker
      browse={browse}
      setBrowse={setBrowse}
      create={false}
      invite=""
      clearInvite={() => {}}
      showLogin={false}
      panel={panel}
      open={(next) => (next ? setPanel(next) : close())}
      places={places}
      saved={stars.flatMap((id) => places.filter((p) => p.id === id))}
      select={choose}
      hills={problem}
      source=""
      reading={(p) => p.region}
      when="Local time"
    />
  );
}
