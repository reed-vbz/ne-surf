/**
 * Auto-update: every open copy of Nor’easter (a tab, or the app on a home screen) moves itself onto a new deploy, at a moment
 * nobody is using it. components/app/AppShell.tsx asks /api/version which build the server runs and compares it with the
 * build compiled into this page (next.config.ts, NEXT_PUBLIC_BUILD_ID); this file decides what to do with the answer. Pure, so
 * the rules are tested (lib/__tests__/appUpdate.test.ts).
 *
 * When the build differs:
 *  - "wake": the app was just brought back to the screen (or restored from the back-forward cache), or a part of the page
 *    failed to load because the server no longer has the old build's files ("chunk"): reload now; nobody is mid-tap yet.
 *  - "hidden": the page just went into the background: reload there, unseen; the viewer comes back to the new build.
 *  - "poll" (the 5-minute check, back online, a minute after loading) while the page is in use: wait for one of the moments
 *    above; reload anyway once nobody has touched the page for IDLE_MS (a screen left showing the map).
 * One reload per new build per GUARD_MS: if the reload still brings the old page (a cache somewhere), we don't loop.
 */
export type UpdateMoment = "wake" | "hidden" | "chunk" | "poll";
export interface ReloadGuard { to: string; at: number }

export const POLL_MS = 5 * 60_000;
export const IDLE_MS = 10 * 60_000;
export const GUARD_MS = 10 * 60_000;

export function updateAction({ running, served, moment, idleMs, guard, now }: {
  running: string; served: string | null; moment: UpdateMoment; idleMs: number; guard: ReloadGuard | null; now: number;
}): "none" | "wait" | "reload" {
  if (!served || served === running) return "none";
  if (guard && guard.to === served && now - guard.at < GUARD_MS) return "none";
  if (moment === "poll" && idleMs < IDLE_MS) return "wait";
  return "reload";
}

/** The server's answer, or null for anything unexpected (an error page, a captive portal's HTML, an old server). */
export function parseVersion(body: unknown): string | null {
  const b = body && typeof body === "object" ? (body as { build?: unknown }).build : null;
  return typeof b === "string" && b.length > 0 && b.length < 200 ? b : null;
}

/** app/error.tsx fires it when a part of the page failed to load; AppShell then asks the server at once */
export const STALE_EVENT = "nesurf-stale-build";

/** A script or route chunk that failed to load: after a deploy the old build's files are gone from the server. */
export function isChunkError(e: unknown): boolean {
  const m = e instanceof Error ? `${e.name} ${e.message}` : typeof e === "string" ? e : "";
  return /ChunkLoadError|Loading chunk [\w-]+ failed|Failed to load chunk|dynamically imported module|Importing a module script failed/i.test(m);
}
