"use client";
import { Suspense } from "react";
import dynamic from "next/dynamic";
import { useSearchParams } from "next/navigation";
const FeedHome = dynamic(() => import("@/components/feed/FeedHome"), {
  ssr: false,
  loading: () => (
    <div className="grid h-full place-items-center bg-[#0b0e11] text-[#ebf2fa]" role="status">
      Nor’east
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

function Start() {
  const query = useSearchParams();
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
  return map ? <MapExperience /> : <FeedHome />;
}

export default function Page() {
  return (
    <Suspense
      fallback={
        <div className="grid h-full place-items-center" role="status">
          Nor’east
        </div>
      }
    >
      <Start />
    </Suspense>
  );
}
