"use client";
import { useForecastData } from "@/lib/useForecastData";
import ForecastFrame from "@/components/feed/ForecastFrame";
import { MapEntry, type Launch } from "@/components/feed/MapEntry";
import { Suspense, useCallback, useState } from "react";
import dynamic from "next/dynamic";
import { useSearchParams } from "next/navigation";
const FeedHome = dynamic(() => import("@/components/feed/FeedHome"), {
  ssr: false,
  loading: () => (
    <div className="grid h-full place-items-center bg-[#0b0e11] text-[#ebf2fa]" role="status">
      Nor’easter
    </div>
  ),
});

const MapExperience = dynamic(() => import("./MapExperience"), {
  ssr: false,
  loading: () => (
    <div className="grid h-full place-items-center" role="status">
      Opening the map…
    </div>
  ),
});

const Storm = dynamic(() => import("@/components/storm/Storm"), {
  ssr: false,
  loading: () => <div className="grid h-dvh place-items-center bg-[#0b1015]" role="status">Opening Storm Mode…</div>,
});

function Start() {
  // Keep the publication, station fetches and refresh clock alive across
  // both views. The selected hour must use the same forecast run.
  const data = useForecastData();
  const [launch, setLaunch] = useState<Launch | null>(null);
  const close = useCallback(() => setLaunch(null), []);
  const query = useSearchParams();
  if (query.get("storm") === "1") return <Storm data={data} initial={query.get("place")} at={Number(query.get("at"))} />;
  // Preserve saved map URLs and camera, replay and diagnostic links.
  const map = [
    "map",
    "spot",
    "m",
    "face",
    "snow",
    "day",
    "t",
    "ref",
    "cams",
    "palette",
    "radar3d",
    "replay",
    "look",
    "phase",
    "anim",
    "land",
    "chips",
    "r3dsrc",
    "snowFixture",
    "snowReplay",
    "ocean",
    "chart",
  ].some((k) => query.has(k));
  const feed = (!map || launch) && (
    <div inert={map} style={map ? {top: -(launch?.scroll ?? 0)} : undefined} className={map ? "atlas-origin" : undefined}>
      <FeedHome data={data} launch={setLaunch} />
    </div>
  );
  return (
    <ForecastFrame map={map} feed={feed}>
      {map && <MapExperience data={data} />}
      {map && launch && <MapEntry launch={launch} close={close} />}
    </ForecastFrame>
  );
}

export default function Page() {
  return (
    <Suspense
      fallback={
        <div className="grid h-full place-items-center" role="status">
          Nor’easter
        </div>
      }
    >
      <Start />
    </Suspense>
  );
}
