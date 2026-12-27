"use client";

import { timeoutSignal } from "@/lib/abort";
import { refreshAccount } from "@/lib/stars";
import type { Answer, ChangeProfile, CheckIn, Entry, MemberProfile, Payload, Resource, Standings } from "./league";
import type { Recording } from "./telemetry";

// Feature-local platform adapter. Keep the shared platform and feed frozen.
// eslint-disable-next-line no-restricted-syntax -- This is the sole web transport for the isolated /crew extension.
const base = "/api/crew/";
export class RequestError extends Error {
  constructor(readonly status: number) {
    super(
      status === 401
        ? "Your session ended. Sign in again."
        : status === 403
          ? "This action isn’t available with your current settings."
          : status === 409
            ? "This has changed. Refresh before trying again."
            : status === 413
              ? "This recording is too large. Try a shorter track."
              : status === 400
                ? "Check your entries and try again."
                : "Couldn’t reach Crew. Try again.",
    );
  }
}
async function request<K extends Resource>(
  resource: K,
  body: Payload<K>,
  signal?: AbortSignal,
): Promise<Answer<K>> {
  try {
    const res = await fetch(base + resource, {
      method: "POST",
      cache: "no-store",
      credentials: "same-origin",
      redirect: "error",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: timeoutSignal(25000, signal),
    });
    if (res.status === 401) void refreshAccount(true);
    if (!res.ok) throw new RequestError(res.status);
    return await res.json();
  } catch (error) {
    if (error instanceof RequestError) throw error;
    throw new RequestError(503);
  }
}
export const reason = (e: unknown) => (e instanceof RequestError ? e.message : "Please try again.");
export const crewClient = {
  profile: (signal?: AbortSignal) =>
    request("profiles", { action: "read" }, signal) as Promise<MemberProfile | null>,
  photo: (id: string) => request("profiles", { action: "photo", id }) as Promise<{ photo: string | null }>,
  save: (profile: ChangeProfile) => request("profiles", { action: "save", profile }) as Promise<MemberProfile>,
  board: (signal?: AbortSignal) => request("leaderboards", { action: "board" }, signal) as Promise<Standings>,
  stakes: (season: number, banner: string, previous: string) =>
    request("leaderboards", { action: "stakes", season, banner, previous }),
  entries: (after?: Entry) =>
    request("leaderboards", { action: "entries", before: after?.started_at, id: after?.id }) as Promise<Entry[]>,
  choice: (id: string, share: boolean) => request("leaderboards", { action: "choice", id, share }),
  import: (recording: Recording) =>
    request("leaderboards", { action: "import", recording }) as Promise<{ id: string }>,
  recent: (mountain?: string, signal?: AbortSignal) =>
    request("conditions", { action: "recent", mountain }, signal) as Promise<import("./league").Observation[]>,
  post: (key: string, report: CheckIn) => request("conditions", { action: "post", key, report }),
};
