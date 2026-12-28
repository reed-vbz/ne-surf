import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import type { NextRequest } from "next/server";
import { shortCode } from "@/lib/invitation";
import { shortInvite } from "@/lib/shortInvite.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const attempts = new Map<string, { until: number; count: number }>();
function limited(req: NextRequest) {
  const ip = req.headers.get("x-vercel-forwarded-for") ?? req.headers.get("x-real-ip") ?? "local";
  const now = Date.now();
  const burst = attempts.get(ip);
  if (burst && now < burst.until) return ++burst.count > 20;
  if (attempts.size >= 1500) attempts.delete(attempts.keys().next().value!);
  attempts.set(ip, { count: 1, until: now + 60000 });
  return false;
}

// Translate only designated pre-existing invitations. /api/account still
// owns availability, single-use registration and the original slot 10 alias.
const bridgeSlots = ["0", "9"] as const;
export async function POST(req: NextRequest) {
  const reply = (status: number, invite?: string) => Response.json(invite ? { invite } : {},
    { status, headers: { "Cache-Control": "private, no-store", Vary: "Origin" } });
  const scheme = process.env.VERCEL_ENV === "production" ? "https:" : req.nextUrl.protocol;
  const host = req.headers.get("host");
  if (!host || req.headers.get("origin") !== scheme + "//" + host ||
      req.headers.get("content-type")?.split(";")[0] !== "application/json") return reply(403);
  if (limited(req)) return reply(429);
  if (Number(req.headers.get("content-length")) > 64 || !req.body) return reply(400);
  const reader = req.body.getReader();
  let code: string | null = null;
  try {
    let raw = "";
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      if (raw.length + part.value.length > 64) {
        await reader.cancel();
        return reply(400);
      }
      raw += String.fromCharCode(...part.value);
    }
    const data = JSON.parse(raw);
    if (typeof data?.code === "string" && Object.keys(data).length === 1) code = shortCode(data.code);
  } catch {
    return reply(400);
  } finally {
    reader.releaseLock();
  }
  if (!code) return reply(400);
  const key = process.env.NOREAST_ACCOUNT_SECRET;
  if (!key || key.length < 43) return reply(503);
  const candidate = Buffer.from(code);
  let match: string | undefined;
  for (const slot of bridgeSlots) {
    const invite = slot + "." + createHmac("sha256", key).update("invite:" + slot).digest("base64url");
    if (timingSafeEqual(candidate, Buffer.from(shortInvite(invite)))) {
      if (match) return reply(404);
      match = invite;
    }
  }
  return match ? reply(200, match) : reply(404);
}
