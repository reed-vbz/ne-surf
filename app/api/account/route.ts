import { createHmac, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { get, put, BlobPreconditionFailedError } from "@vercel/blob";
import { z } from "zod";
import mountains from "@/public/data/mountains.json";
import { InputError, readInput } from "@/lib/readJson.server";
import { shortCode } from "@/lib/invitation";
import { shortInvite, shortInviteSlot } from "@/lib/shortInvite.server";
import { sessionFormat, slotMessage, bindingMessage } from "@/lib/memberSlot";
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
  z.strictObject({ action: z.literal("register"), name, password, invite: invite.optional(), stars: favorites }),
  z.object({ action: z.literal("check"), invite }),
  z.object({ action: z.literal("login"), name, password: z.string().min(1).max(128) }),
  z.object({ action: z.literal("logout"), binding: z.string().optional() }),
  z.object({ action: z.literal("save"), user: name, binding: z.string().optional(), revision: z.number().int().nonnegative(), stars: favorites }),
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
// Each account has one create-only member record. A hashed name index
// locates the slot at login, but grants no access and never owns a feed.
const memberPath = (slot: string) => prefix() + "member-" + slot + ".json";
const namePath = (username: string) => prefix() + "names/" + mac("name:" + username.toLowerCase()) + ".json";
const slotOf = (token: string | undefined) => token ? sessionFormat.exec(token)?.[1] ?? null : null;
const identity = (user: Member) => ({
  name: user.name, personal: user.slot.startsWith("p"), binding: mac(bindingMessage(user.slot, user.salt)),
});
// A new registration with a recycled name must not inherit a previous
// person's favorites, even if the old feed outlives its account record.
// Existing invited accounts keep their original private Blob path.
const pathFor = (m: Member) => prefix() + "feed-" +
  (m.slot.startsWith("p") ? mac("personal-feed:v1:" + m.slot + ":" + m.salt) : m.slot) + ".json";
const ready = () => (process.env.NOREAST_ACCOUNT_SECRET?.length ?? 0) >= 43 && !!process.env.BLOB_READ_WRITE_TOKEN;
const mac = (s: string) => createHmac("sha256", process.env.NOREAST_ACCOUNT_SECRET!).update(s).digest("base64url");
const personalSlot = (name: string) =>
  "p" + createHmac("sha256", process.env.NOREAST_ACCOUNT_SECRET!).update(slotMessage(name)).digest("hex").slice(0, 32);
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
// An expired GET or save can arrive after a different tab signs in.
// Only explicit authentication actions should replace the shared cookie.
const expired = () => response({ error: "Sign in again to sync your feed." }, 401);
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
  return member && member.slot === slotOf(token) && member.sessions.some((s) => s.until > Date.now() && equal(s.hash, key)) ? member : null;
}
export async function GET(req: NextRequest) {
  const token = req.cookies.get(cookie)?.value;
  if (!token) return response({ name: null, enabled: ready() });
  if (!ready()) return unavailable();
  try {
    const slot = slotOf(token);
    const user = slot ? active((await read<Member | null>(memberPath(slot), null)).data, token) : null;
    if (!user) return response({ name: null, enabled: true });
    return response({ ...identity(user), ...(await feed(user)).data });
  } catch {
    return unavailable();
  }
}

// This small in-process burst guard supplements the account lockout shared across instances.
const bursts = new Map<string, number[]>();
function frequent(req: NextRequest, signup = false) {
  const ip = req.headers.get("x-vercel-forwarded-for") ?? req.headers.get("x-real-ip") ?? "local";
  const key = (signup ? "join:" : "auth:") + ip.slice(0, 128);
  const now = Date.now(),
    hits = (bursts.get(key) ?? []).filter((t) => now - t < 60000);
  if (hits.length >= (signup ? 8 : 40)) return true;
  if (bursts.size > 1500) bursts.delete(bursts.keys().next().value!);
  bursts.set(key, [...hits, now]);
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
  let body;
  try {
    body = input.parse(await readInput(req, 32768));
  } catch (failure) {
    if (failure instanceof InputError && failure.status === 413) return error("Request too large.", 413);
    return error("Check your username, password and saved places.");
  }
  const token = req.cookies.get(cookie)?.value;
  if (body.action === "save" && !token) return expired();
  if (body.action === "logout" && !token) return response({ name: null }, 200, "");
  if ((body.action === "login" || body.action === "check" || body.action === "register") && frequent(req))
    return error("Too many attempts. Wait a minute.", 429);
  if (body.action === "register" && !body.invite && frequent(req, true))
    return error("Too many registrations. Wait a minute.", 429);
  let inviteSlot: string | null = null;
  if ("invite" in body && body.invite) {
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
    const slot = body.action === "register"
      ? inviteSlot ?? personalSlot(body.name)
      : body.action === "check" ? inviteSlot
      : body.action === "login" ? (await read<string | null>(namePath(body.name), null)).data
      : slotOf(token);
    if (!slot) {
      if (body.action === "login") { await hash(body.password, salt); return denied(); }
      return expired();
    }
    if (typeof slot !== "string" || !/^(?:[0-9]|10|p[0-9a-f]{32})$/.test(slot)) return unavailable();
    const path = memberPath(slot);
    for (let attempt = 0; attempt < 4; attempt++) {
      if (attempt) await new Promise((r) => setTimeout(r, Math.random() * attempt * 100));
      const { data: existing, tag } = await read<Member | null>(path, null);
      if (existing && existing.slot !== slot) return unavailable();
      if (body.action === "logout" || body.action === "save") {
        const user = active(existing, token!);
        if (body.action === "logout") {
          if (user) {
            if (body.binding && identity(user).binding !== body.binding)
              return error("The signed-in account changed. Reload and try again.", 409);
            user.sessions = user.sessions.filter((s) => s.hash !== mac("session:" + token));
            if (!(await write(path, user, tag))) continue;
          }
          return response({ name: null }, 200, "");
        }
        if (!user) return expired();
        if (user.name !== body.user || (body.binding && identity(user).binding !== body.binding)) return conflict();
        const current = await feed(user);
        if (current.data.revision !== body.revision) return conflict();
        const next = { stars: body.stars, revision: body.revision + 1 };
        if (!(await write(pathFor(user), next, current.tag))) return conflict();
        return response({ ...identity(user), ...next });
      }
      if (body.action === "check") return existing ? spent() : response({ available: true });
      const username = body.name;
      let user = existing;
      if (body.action === "register") {
        // Includes retries after a competing registration won the create-only put.
        if (existing) return inviteSlot ? spent() : error("That username is taken. Sign in or try another.", 409);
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
      return response({ ...identity(user), ...state }, 200, session);
    }
    return error("Your account changed on another device. Please retry.", 503);
  } catch {
    return unavailable();
  }
}
