"use client";

import { timeoutSignal } from "@/lib/abort";
import { recheckMember } from "@/lib/stars";
import type { Answer, ChangeProfile, CheckIn, Entry, MemberProfile, Payload, Resource, SkiRun, Standings } from "./league";
import type { Recording } from "./telemetry";

// Feature-local platform adapter. Keep the shared platform and feed frozen.
// eslint-disable-next-line no-restricted-syntax -- This is the sole web transport for the isolated /crew extension.
const base = "/api/crew/";
export class RequestError extends Error {
  constructor(readonly status: number) {
    super(
      status === 412
        ? "The signed-in profile changed. Reload this page before continuing."
        : status === 401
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
type Guard = { member: string; revision?: string };
async function post(binding: string, resource: Resource | "draft-key", body: unknown, signal?: AbortSignal, guard?: Guard) {
  try {
    const res = await fetch(base + resource, {
      method: "POST",
      cache: "no-store",
      credentials: "same-origin",
      redirect: "error",
      headers: {
        "Content-Type": "application/json", "X-NE-Account": binding,
        ...(guard && { "X-NE-Profile": guard.member }),
        ...(guard?.revision && { "X-NE-Revision": guard.revision }),
      },
      body: JSON.stringify(body),
      signal: timeoutSignal(25000, signal),
    });
    if (res.status === 401 || res.status === 412) recheckMember(binding);
    if (!res.ok) throw new RequestError(res.status);
    return await res.json();
  } catch (error) {
    if (error instanceof RequestError) throw error;
    throw new RequestError(503);
  }
}
export const reason = (e: unknown) => (e instanceof RequestError ? e.message : "Please try again.");
// Bind once per mounted account. Pending file reads and GPS saves retain
// their original guard even if another tab signs in during the operation.
export function clientFor(binding: string) {
  function request<K extends Resource>(resource: K, body: Payload<K>, signal?: AbortSignal, guard?: Guard): Promise<Answer<K>> {
    return post(binding, resource, body, signal, guard);
  }
  return {
    draftKey: (member: string, signal?: AbortSignal) =>
      post(binding, "draft-key", { member }, signal) as Promise<{ key: string }>,
    profile: (signal?: AbortSignal) =>
      request("profiles", { action: "read" }, signal) as Promise<MemberProfile | null>,
    photo: (id: string) => request("profiles", { action: "photo", id }) as Promise<{ photo: string | null }>,
    save: (profile: ChangeProfile, previous: Pick<MemberProfile, "member_id" | "updated_at"> | null) =>
      request("profiles", { action: "save", profile }, undefined, {
        member: previous?.member_id ?? "new", revision: previous?.updated_at,
      }) as Promise<MemberProfile>,
    board: (signal?: AbortSignal) => request("leaderboards", { action: "board" }, signal) as Promise<Standings>,
    stakes: (season: number, banner: string, previous: string) =>
      request("leaderboards", { action: "stakes", season, banner, previous }),
    entries: (after?: Entry, signal?: AbortSignal) =>
      request("leaderboards", { action: "entries", before: after?.started_at, id: after?.id }, signal) as Promise<Entry[]>,
    splits: (id: string, signal?: AbortSignal) =>
      request("leaderboards", { action: "splits", id }, signal) as Promise<SkiRun[]>,
    choice: (id: string, share: boolean) => request("leaderboards", { action: "choice", id, share }),
    import: (recording: Recording, member: string) =>
      request("leaderboards", { action: "import", recording }, undefined, { member }) as Promise<{ id: string }>,
    recent: (mountain?: string, signal?: AbortSignal) =>
      request("conditions", { action: "recent", mountain }, signal) as Promise<import("./league").Observation[]>,
    post: (key: string, report: CheckIn) => request("conditions", { action: "post", key, report }),
  };
}
export type CrewClient = ReturnType<typeof clientFor>;
