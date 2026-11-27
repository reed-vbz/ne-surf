/**
 * GET /api/version — the build this server runs (next.config.ts NEXT_PUBLIC_BUILD_ID). Open copies of the app ask it when they
 * wake, every few minutes while open, and when a part of the page fails to load, and reload themselves onto a new deploy
 * (components/app/AppShell.tsx, lib/appUpdate.ts). Answered fresh every time and never cached: it is the one answer that must
 * always be the newest.
 */

export const dynamic = "force-dynamic";

export function GET() {
  return Response.json({ build: process.env.NEXT_PUBLIC_BUILD_ID ?? null }, { headers: { "Cache-Control": "no-store, max-age=0" } });
}
