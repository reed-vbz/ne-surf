import { ridePath } from "../rideLink";
import { shareLink } from "./webDevice";
import { timeoutSignal } from "../abort";
import type { RideRequest, RiderProfile } from "../crew/rider";

export class RiderError extends Error {
  constructor(readonly status: number) {
    super("Ride profile unavailable");
  }
}
// A separate endpoint by design. Game results never enter the ski recorder.
export async function rideProfile(
  binding: string,
  request: RideRequest,
  member?: string,
): Promise<RiderProfile> {
  const response = await fetch("/api/crew/ride", {
    method: "POST",
    cache: "no-store",
    credentials: "same-origin",
    redirect: "error",
    headers: {
      "Content-Type": "application/json",
      "X-NE-Account": binding,
      ...(member && { "X-NE-Profile": member }),
    },
    body: JSON.stringify(request),
    signal: timeoutSignal(14500),
    keepalive: request.action !== "load",
  });
  if (!response.ok) throw new RiderError(response.status);
  const data = await response.json();
  if (
    !data?.member ||
    !Array.isArray(data.bests) ||
    typeof data.revision !== "number" ||
    (member && data.member !== member)
  )
    throw new RiderError(503);
  return data;
}

// A shared run contains two public catalog keys, never the sender's URL,
// name, invite, GPS history, private leaderboard or high score.
export function trailLink(mountain: string, course: string) {
  return new URL(ridePath(mountain, course), window.location.origin).href;
}
export const shareRide = (mountain: string, course: string) =>
  shareLink("Nor’easter · Alpine Ride", trailLink(mountain, course));
