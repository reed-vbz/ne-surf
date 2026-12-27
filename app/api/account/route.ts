import { createHmac, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { get, put, BlobPreconditionFailedError } from "@vercel/blob";
import { z } from "zod";
import mountains from "@/public/data/mountains.json";
import { shortCode } from "@/lib/invitation";
import { shortInvite, shortInviteSlot } from "@/lib/shortInvite.server";
import { SPOTS } from "@/lib/spots";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const valid = new Set([...SPOTS.map((s) => s.id), ...mountains.mountains.filter((m) => m.page).map((m) => m.id)]);
const name = z
  .string()
  .trim()
  .regex(/^[a-zA-Z0-9_-]{3,30}$/);
const password = z.string().min(15).max(128);
const favorites = z
  .array(
    z
      .string()
      .max(100)
      .refine((id) => valid.has(id)),
  )
  .max(valid.size)
  .refine((ids) => new Set(ids).size === ids.length);
const signedToken = z.string().regex(/^(?:[0-9]|10)\.[\w-]{43}$/);
const invite = z.union([signedToken, z.string().refine((value) => shortCode(value) !== null)]);
const input = z.discriminatedUnion("action", [
  z.object({ action: z.literal("register"), name, password, invite, stars: favorites }),
  z.object({ action: z.literal("check"), invite }),
  z.object({ action: z.literal("login"), name, password: z.string().min(1).max(128) }),
  z.object({ action: z.literal("logout") }),
  z.object({ action: z.literal("save"), user: name, revision: z.number().int().nonnegative(), stars: favorites }),
]);
type Member = {
  slot: string;
  name: string;
  salt: string;
  digest: string;
  sessions: { hash: string; until: number }[];
  failures: number[];
  initial: string[];
};
type Feed = { stars: string[]; revision: number };
const maxAge = 60 * 60 * 24 * 30;
const production = process.env.VERCEL_ENV === "production";
const cookie = production ? "__Host-ne-session" : "ne-session";
const prefix = () => (production ? "v1/" : "testing/" + mac("local").slice(0, 24) + "/");
// Each invitation has one create-only member record. A hashed name index
// locates the slot at login, but grants no access and never owns a feed.
const memberPath = (slot: string) => prefix() + "member-" + slot + ".json";
const namePath = (username: string) => prefix() + "names/" + mac("name:" + username.toLowerCase()) + ".json";
const slotOf = (token: string | undefined) => token && signedToken.safeParse(token).success ? token.split(".")[0] : null;
const pathFor = (m: Member) => prefix() + "feed-" + m.slot + ".json";
const ready = () => (process.env.NOREAST_ACCOUNT_SECRET?.length ?? 0) >= 43 && !!process.env.BLOB_READ_WRITE_TOKEN;
const mac = (s: string) => createHmac("sha256", process.env.NOREAST_ACCOUNT_SECRET!).update(s).digest("base64url");
const equal = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const hash = (pass: string, salt: string) =>
  new Promise<string>((resolve, reject) => {
    scrypt(mac("password:" + pass), salt, 32, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 }, (err, key) =>
      err ? reject(err) : resolve(key.toString("base64url")),
    );
  });
function response(body: object, status = 200, token?: string) {
  const res = NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store", Vary: "Cookie" } });
  if (token !== undefined)
    res.cookies.set(cookie, token, {
      httpOnly: true,
      path: "/",
      sameSite: "lax",
      secure: production || !!process.env.VERCEL,
      maxAge: token ? maxAge : 0,
    });
  return res;
}
const error = (message: string, status = 400) => response({ error: message }, status);
const expired = () => response({ error: "Sign in again to sync your feed." }, 401, "");
const unavailable = () => error("Account sync is unavailable. Please try again.", 503);

async function read<T>(path: string, fallback: T) {
  const f = await get(path, { access: "private", useCache: false, abortSignal: AbortSignal.timeout(7500) });
  if (!f) return { data: fallback, tag: undefined };
  if (f.statusCode !== 200) throw Error("Incomplete read");
  return { data: (await new Response(f.stream).json()) as T, tag: f.blob.etag };
}
// Never overwrite another device's changes. The initial write is create-only.
async function write(path: string, data: unknown, tag?: string) {
  try {
    await put(path, JSON.stringify(data), {
      access: "private",
      addRandomSuffix: false,
      ...(!production ? { ttlDays: 1 } : {}),
      contentType: "application/json",
      allowOverwrite: !!tag,
      ifMatch: tag,
      abortSignal: AbortSignal.timeout(7500),
    });
    return true;
  } catch (e) {
    if (e instanceof BlobPreconditionFailedError || (!tag && e instanceof Error && /already exists/i.test(e.message)))
      return false;
    throw e;
  }
}
const feed = (user: Member) => read<Feed>(pathFor(user), { stars: user.initial, revision: 0 });
function active(member: Member | null, token: string) {
  const key = mac("session:" + token);
  return member?.sessions.some((s) => s.until > Date.now() && equal(s.hash, key)) ? member : null;
}
export async function GET(req: NextRequest) {
  const token = req.cookies.get(cookie)?.value;
  if (!token) return response({ name: null, enabled: ready() });
  if (!ready()) return unavailable();
  try {
    const slot = slotOf(token);
    const user = slot ? active((await read<Member | null>(memberPath(slot), null)).data, token) : null;
    if (!user) return response({ name: null, enabled: true }, 200, "");
    return response({ name: user.name, ...(await feed(user)).data });
  } catch {
    return unavailable();
  }
}

// This small in-process burst guard supplements the account lockout shared across instances.
const bursts = new Map<string, number[]>();
function frequent(req: NextRequest) {
  const ip = req.headers.get("x-vercel-forwarded-for") ?? req.headers.get("x-real-ip") ?? "local";
  const now = Date.now(),
    hits = (bursts.get(ip) ?? []).filter((t) => now - t < 60000);
  if (hits.length >= 40) return true;
  if (bursts.size > 1500) bursts.delete(bursts.keys().next().value!);
  bursts.set(ip, [...hits, now]);
  return false;
}
export async function POST(req: NextRequest) {
  const origin = req.headers.get("origin");
  const scheme = production ? "https:" : req.nextUrl.protocol;
  if (
    !origin ||
    origin !== scheme + "//" + req.headers.get("host") ||
    req.headers.get("content-type")?.split(";")[0] !== "application/json"
  )
    return error("Please open Nor’easter directly.", 403);
  if (!ready()) return unavailable();
  if (Number(req.headers.get("content-length")) > 32768) return error("Request too large.", 413);
  const raw = await req.text();
  if (raw.length > 32768) return error("Request too large.", 413);
  let body;
  try {
    body = input.parse(JSON.parse(raw));
  } catch {
    return error("Check your username, password and saved places.");
  }
  const token = req.cookies.get(cookie)?.value;
  if (body.action === "save" && !token) return expired();
  if (body.action === "logout" && !token) return response({ name: null }, 200, "");
  if ((body.action === "login" || "invite" in body) && frequent(req))
    return error("Too many attempts. Wait a minute.", 429);
  let inviteSlot: string | null = null;
  if ("invite" in body) {
    const alias = shortCode(body.invite);
    const [slot, signature] = alias ? [shortInviteSlot, alias] : body.invite.split(".");
    const signed = mac("invite:" + slot);
    const expected = alias ? shortInvite(slot + "." + signed) : signed;
    if (!equal(signature, expected)) return error("This invitation is invalid.", 403);
    inviteSlot = slot;
  }
  const denied = () => error("Check your username and password.", 401);
  const spent = () => error("This invitation was already used. Sign in with your username.", 409);
  const conflict = () => error("Your feed changed elsewhere. Reload to see those changes.", 409);
  try {
    let computed: string | undefined;
    const salt = randomBytes(16).toString("hex");
    const slot = "invite" in body ? inviteSlot : body.action === "login"
      ? (await read<string | null>(namePath(body.name), null)).data : slotOf(token);
    if (!slot) {
      if (body.action === "login") { await hash(body.password, salt); return denied(); }
      return expired();
    }
    const path = memberPath(slot);
    for (let attempt = 0; attempt < 4; attempt++) {
      if (attempt) await new Promise((r) => setTimeout(r, Math.random() * attempt * 100));
      const { data: existing, tag } = await read<Member | null>(path, null);
      if (body.action === "logout" || body.action === "save") {
        const user = active(existing, token!);
        if (body.action === "logout") {
          if (user) {
            user.sessions = user.sessions.filter((s) => s.hash !== mac("session:" + token));
            if (!(await write(path, user, tag))) continue;
          }
          return response({ name: null }, 200, "");
        }
        if (!user) return expired();
        if (user.name !== body.user) return conflict();
        const current = await feed(user);
        if (current.data.revision !== body.revision) return conflict();
        const next = { stars: body.stars, revision: body.revision + 1 };
        if (!(await write(pathFor(user), next, current.tag))) return conflict();
        return response({ name: user.name, ...next });
      }
      if ("invite" in body) {
        if (existing) return spent();
        if (body.action === "check") return response({ available: true });
      }
      const username = body.name;
      let user = existing;
      if (body.action === "register") {
        const index = namePath(username);
        const owner = (await read<string | null>(index, null)).data;
        if (owner !== slot && (owner !== null || !(await write(index, slot))))
          return error("That username is taken. Try another.", 409);
        computed ??= await hash(body.password, salt);
        user = {
          slot,
          name: username,
          salt,
          digest: computed,
          initial: body.stars,
          failures: [],
          sessions: [],
        };

      } else {
        const failed = (user?.failures ?? []).filter((t) => Date.now() - t < 15 * 60000);
        if (failed.length >= 8) return error("Wait 15 minutes before trying again.", 429);
        if (!user || user.name.toLowerCase() !== username.toLowerCase()) {
          await hash(body.password, salt);
          return denied();
        }
        computed ??= await hash(body.password, user.salt);
        if (!equal(computed, user.digest)) {
          user.failures = [...failed, Date.now()];
          if (!(await write(path, user, tag))) continue;
          return denied();
        }
      }
      user.failures = [];
      const session = slot + "." + randomBytes(32).toString("base64url");
      user.sessions = [
        ...user.sessions.filter((s) => s.until > Date.now()).slice(-7),
        { hash: mac("session:" + session), until: Date.now() + maxAge * 1000 },
      ];
      const state = body.action === "register" ? { stars: user.initial, revision: 0 } : (await feed(user)).data;
      if (!(await write(path, user, tag))) continue;
      return response({ name: user.name, ...state }, 200, session);
    }
    return error("Your account changed on another device. Please retry.", 503);
  } catch {
    return unavailable();
  }
}
