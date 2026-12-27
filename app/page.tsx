"use client";
import { loadMountains } from "@/lib/mountains";
import { useFieldWorker } from "@/components/field/useField";
import { primeSnow } from "@/lib/useSnowPoints";
import { useForecastData } from "@/lib/useForecastData";
import ForecastFrame from "@/components/feed/ForecastFrame";
import { MapEntry, type Launch } from "@/components/feed/MapEntry";
import { Suspense, useCallback, useEffect, useState, type ComponentProps } from "react";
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

type Chart = typeof import("@/components/field/FieldConsole").default;

// A warm chart can arrive hundreds of milliseconds before the parent
// Suspense fallback is released. Mount as soon as this chunk is ready.
// Keep the chart, its stylesheet and its renderer off the ordinary feed.
function FieldConsole(props: ComponentProps<Chart>) {
  const [Console, show] = useState<Chart | null>(null);
  const [failed, fail] = useState(false);
  useEffect(() => {
    let active = true;
    import("@/components/field/FieldConsole").then(
      (bundle) => { if (active) show(() => bundle.default); },
      () => { if (active) fail(true); },
    );
    return () => { active = false; };
  }, []);
  if (Console) return <Console {...props} />;
  return (
    <div className="grid h-dvh place-items-center bg-[#0b1015]" role="status">
      {failed ? <button onClick={() => window.location.reload()}>Retry opening forecast</button> : "Opening forecast…"}
    </div>
  );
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
  // A mountain deep link should never wait for coastal forcing, 29 breaks
  // or a batch of tide stations. Keep an already open feed's run intact.
  const snowOnly = map && !specialty && (query.has("m") || query.has("snow") || query.get("face")==="snow");
  useFieldWorker(map && !specialty);
  useEffect(() => {
    if (!map || specialty || launch) return;
    void loadMountains().catch(() => {}); // usePlaces handles retries and missing data
    if (snowOnly) return primeSnow();
  }, [map, specialty, launch, snowOnly]);
  const data = useForecastData(!snowOnly || !!launch || surfRequested);
  const feed = (!map || launch) && (
    <div inert={map} style={map ? {top: -(launch?.scroll ?? 0)} : undefined} className={map ? "atlas-origin" : undefined}>
      <FeedHome data={data} launch={setLaunch} />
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
