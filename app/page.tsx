"use client";
import { loadMountains } from "@/lib/mountains";
import { useFieldWorker } from "@/components/field/useField";
import { primeSnow } from "@/lib/useSnowPoints";
import { useForecastData } from "@/lib/useForecastData";
import { readStars } from "@/lib/stars";
import { spotById } from "@/lib/spots";
import ForecastFrame from "@/components/feed/ForecastFrame";
import { MapEntry, type Launch } from "@/components/feed/MapEntry";
import { Suspense, useCallback, useEffect, useState, type ComponentProps } from "react";
import dynamic from "next/dynamic";
import { useSearchParams } from "next/navigation";

const MapExperience = dynamic(() => import("./MapExperience"), {
  ssr: false,
  loading: () => (
    <div className="grid h-full place-items-center" role="status">
      Opening the map…
    </div>
  ),
});

const loadFeed = () => import("@/components/feed/FeedHome");
const loadConsole = () => import("@/components/field/FieldConsole");
// The feed and chart have separate client chunks. Mount as soon as each
// is ready, without waiting for a second Suspense reveal on a warm load.
function useScreen<T>(load: () => Promise<{ default: T }>) {
  const [screen, show] = useState<T | null>(null);
  const [failed, fail] = useState(false);
  useEffect(() => {
    let active = true;
    load().then(
      (bundle) => { if (active) show(() => bundle.default); },
      () => { if (active) fail(true); },
    );
    return () => { active = false; };
  }, [load]);
  return { screen, failed };
}

function Opening({ failed, label }: { failed: boolean; label: string }) {
  return (
    <div className="grid h-dvh place-items-center bg-[#0b1015]" role="status">
      {failed ? <button onClick={() => window.location.reload()}>Retry opening forecast</button> : label}
    </div>
  );
}

function FeedHome(props: ComponentProps<typeof import("@/components/feed/FeedHome").default>) {
  const { screen: Feed, failed } = useScreen(loadFeed);
  return Feed ? <Feed {...props} /> : <Opening failed={failed} label="Nor’easter" />;
}

function FieldConsole(props: ComponentProps<typeof import("@/components/field/FieldConsole").default>) {
  const { screen: Console, failed } = useScreen(loadConsole);
  return Console ? <Console {...props} /> : <Opening failed={failed} label="Opening forecast…" />;
}

function Start() {
  // Keep the publication, station fetches and refresh clock alive across
  // both views. The selected hour must use the same forecast run.
  const [surfRequested, setSurfRequested] = useState(false);
  const needSurf = useCallback(() => setSurfRequested(true), []);
  const [launch, setLaunch] = useState<Launch | null>(null);
  const close = useCallback(() => setLaunch(null), []);
  const query = useSearchParams();
  const specialty = query.get("face")==="weather" || ["day","ref","cams","palette","radar3d","replay","look","phase","anim","land","chips","r3dsrc","snowFixture","snowReplay","ocean","chart","extra"].some(k=>query.has(k));
  // Preserve saved map URLs and camera, replay and diagnostic links.
  const map = [
    "storm",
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
  // Resolve the initial place once. Subsequent feed selections request
  // coastal data on demand without restarting the publication clock.
  const [landing] = useState(() => {
    if (map || query.get("mode") === "weather") return null;
    return spotById(query.get("place") || readStars()[0] || "rye-rocks-nh")?.tide.station_id ?? "snow";
  });
  const snowOnly = map && !specialty && (query.has("m") || query.has("snow") || query.get("face")==="snow");
  const snowFeed = !map && landing === "snow";
  const station = landing && landing !== "snow" ? landing : undefined;
  useFieldWorker(map && !specialty);
  useEffect(() => {
    if (specialty || launch) return;
    void loadMountains().catch(() => {}); // usePlaces handles retries and missing data
    if (snowOnly || snowFeed) return primeSnow();
  }, [specialty, launch, snowOnly, snowFeed]);
  const data = useForecastData(!!station || surfRequested || (map && !snowOnly), station);
  const feed = (!map || launch) && (
    <div inert={map} style={map ? {top: -(launch?.scroll ?? 0)} : undefined} className={map ? "atlas-origin" : undefined}>
      <FeedHome data={data} launch={setLaunch} needSurf={needSurf} />
    </div>
  );
  return (
    <ForecastFrame map={map} feed={feed}>
      {map && (specialty ? <MapExperience data={data} /> : <FieldConsole data={data} needSurf={needSurf} />)}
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
