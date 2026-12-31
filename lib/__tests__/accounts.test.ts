import { createHmac, randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { NextRequest } from "next/server";
import { shortInvite } from "../shortInvite.server";
import { GET, POST } from "@/app/api/account/route";

const files = vi.hoisted(() => new Map<string, { etag: string; value: string }>());
vi.mock("@vercel/blob", () => {
  class BlobPreconditionFailedError extends Error {}
  return {
    BlobPreconditionFailedError,
    get: async (path: string, opts: { access: string; useCache: boolean }) => {
      expect(opts.access).toBe("private");
      expect(opts.useCache).toBe(false);
      const f = files.get(path);
      return f ? { stream: new Response(f.value).body, statusCode: 200, blob: { etag: f.etag } } : null;
    },
    put: async (path: string, value: string, opts: { ifMatch?: string; access: string; allowOverwrite: boolean }) => {
      expect(opts.access).toBe("private");
      const f = files.get(path);
      if (f?.etag !== opts.ifMatch || (f && !opts.allowOverwrite)) throw new BlobPreconditionFailedError();
      files.set(path, { value, etag: randomBytes(8).toString("hex") });
    },
  };
});
vi.mock("server-only", () => ({}));
const site = "https://ne-surf.vercel.app";
const pass = () => randomBytes(20).toString("hex");
const secret = pass() + pass();
function join(slot: number) {
  return (
    slot +
    "." +
    createHmac("sha256", secret)
      .update("invite:" + slot)
      .digest("base64url")
  );
}
function send(body?: object, cookie = "", origin = site, ip = "local") {
  const req = new NextRequest(site + "/api/account", {
    method: body ? "POST" : "GET",
    headers: { host: "ne-surf.vercel.app", "Content-Type": "application/json", origin, cookie, "x-real-ip": ip },
    body: body ? JSON.stringify(body) : undefined,
  });
  return body ? POST(req) : GET(req);
}
const register = (slot: number) => ({
  action: "register",
  name: "tester" + slot,
  password: pass(),
  invite: join(slot),
  stars: ["rye-rocks-nh"],
});
const session = (res: Response) => res.headers.get("set-cookie")!.split(";")[0];
beforeEach(() => {
  vi.stubEnv("NOREAST_ACCOUNT_SECRET", secret);
  vi.stubEnv("BLOB_READ_WRITE_TOKEN", "fake");
  files.clear();
});
afterEach(() => vi.unstubAllEnvs());
describe("private feeds", () => {
  it("validates legacy invitations and requires same-origin requests", async () => {
    const a = register(0);
    expect((await send(a, "", "https://other.invalid")).status).toBe(403);
    expect((await send(register(11))).status).toBe(400);
    expect((await send({ ...a, invite: join(1).replace("1.", "0.") })).status).toBe(403);
    expect((await send({ ...a, password: "short" })).status).toBe(400);
    expect((await send({ ...a, stars: ["invalid"] })).status).toBe(400);
    expect(files.size).toBe(0);
    expect((await send(a)).status).toBe(200);
    expect((await send({ ...a, name: "different" })).status).toBe(409);
    expect((await send({ ...register(1), name: a.name.toUpperCase() })).status).toBe(409);
    expect(Array.from(files.values()).some((f) => f.value.includes(a.password) || f.value.includes(a.invite))).toBe(
      false,
    );
  });
  it("accepts the short code only for its designated slot and shares one redemption", async () => {
    const alias = shortInvite(join(10));
    const typed = alias.slice(0, 5).toLowerCase() + "-" + alias.slice(5);
    const check = (invite: string) => send({ action: "check", invite });
    expect((await check(shortInvite(join(0)))).status).toBe(403);
    expect((await check(typed)).status).toBe(200);
    expect(files.size).toBe(0);
    const res = await send({ ...register(10), invite: typed });
    expect(res.status).toBe(200);
    expect((await (await send(undefined, session(res))).json()).name).toBe("tester10");
    expect((await check(join(10))).status).toBe(409);
    expect((await send({ ...register(10), invite: alias })).status).toBe(409);
    expect((await check(join(9))).status).toBe(200);
  });
  it("rejects the short code after the original link is used", async () => {
    expect((await send(register(10))).status).toBe(200);
    expect((await send({ ...register(10), invite: shortInvite(join(10)) })).status).toBe(409);
  });
  it("isolates feeds and revokes just the signed-out session", async () => {
    const a = register(1),
      b = register(2);
    const first = await send(a),
      second = await send(b),
      c = session(first);
    expect(first.headers.get("set-cookie")).toMatch(/HttpOnly/i);
    expect(first.headers.get("cache-control")).toContain("no-store");
    const save = { action: "save", user: a.name, stars: ["cannon-mountain-nh", "rye-rocks-nh"], revision: 0 };
    expect((await send(save)).status).toBe(401);
    expect((await send(save, session(second))).status).toBe(409);
    expect((await send(save, c)).status).toBe(200);
    expect((await send(save, c)).status).toBe(409);
    expect((await (await send(undefined, session(second))).json()).stars).toEqual(b.stars);
    const login = { action: "login", name: a.name, password: a.password };
    expect((await send({ ...login, password: b.password })).status).toBe(401);
    const other = await send(login);
    expect(await other.json()).toEqual({ name: a.name, stars: save.stars, revision: 1, personal: false, binding: expect.any(String) });
    await send({ action: "logout" }, c);
    expect((await (await send(undefined, c)).json()).name).toBeNull();
    expect((await (await send(undefined, session(other))).json()).name).toBe(a.name);
  });
  it("allows all eleven slots to enroll concurrently with distinct records", async () => {
    const people = Array.from({ length: 11 }, (_, slot) => register(slot));
    const results = await Promise.all(people.map((person) => send(person)));
    expect(results.map((r) => r.status)).toEqual(people.map(() => 200));
    const signedIn = await Promise.all(results.map((r) => send(undefined, session(r)).then((s) => s.json())));
    expect(signedIn.map((user) => user.name)).toEqual(people.map((person) => person.name));
  }, 20000);
});

describe("open profiles", () => {
  const person = (name: string) => ({ action: "register", name, password: pass(), stars: ["rye-rocks-nh"] });
  it("creates independent accounts without invitation slots, preserves favorites and persists the same identity", async () => {
    const a = person("snow_one"), b = person("snow_two");
    const first = await send(a), second = await send(b);
    expect(first.status).toBe(200);
    expect(session(first)).toMatch(/=p[0-9a-f]{32}\./);
    const view = await first.json(), other = await second.json();
    expect(view.personal).toBe(true);
    expect(view.binding).not.toEqual(other.binding);
    expect((await send({ ...b, name: a.name.toUpperCase() })).status).toBe(409);
    expect((await send({ ...register(2), name: a.name })).status).toBe(409);
    expect((await send({ ...b, personal: false })).status).toBe(400);
    const change = { action: "save", user: a.name, revision: 0, stars: ["cannon-mountain-nh"] };
    expect((await send(change, session(second))).status).toBe(409);
    expect((await send(change, session(first))).status).toBe(200);
    expect((await send({ action: "logout", binding: view.binding }, session(second))).status).toBe(409);
    expect(await (await send(undefined, session(second))).json()).toEqual(other);
    expect((await send({ action: "logout" }, session(first))).status).toBe(200);
    expect((await (await send(undefined, session(first))).json()).name).toBeNull();
    const again = await send({ action: "login", name: a.name.toUpperCase(), password: a.password });
    expect(await again.json()).toEqual({ ...view, stars: change.stars, revision: 1 });
  }, 15000);
  it("has one winner for concurrent, case-insensitive signup and recovers an interrupted name reservation", async () => {
    const a = person("FirstChair");
    const attempts = await Promise.all([send(a), send(person("firstchair"))]);
    expect(attempts.map(v=>v.status).sort()).toEqual([200,409]);
    const [path] = [...files.keys()].filter(k=>k.includes("/member-"));
    expect([...files.keys()].filter(k=>k.includes("/member-"))).toHaveLength(1);
    // Simulate the first member put never reaching storage after reserving the name.
    files.delete(path);
    expect((await send(a)).status).toBe(200);
    expect(files.has(path)).toBe(true);
  }, 15000);
  it("a recycled signup cannot inherit an orphaned feed or be signed out by an old response", async () => {
    const a = person("RidgeTrack");
    const signup = () => send(a, "", site, "192.0.2.43");
    const original = await signup();
    const oldCookie = session(original), oldBinding = (await original.json()).binding;
    const change = { action: "save", user: a.name, binding: oldBinding, stars: ["cannon-mountain-nh"], revision: 0 };
    expect((await send(change, oldCookie)).status).toBe(200);
    // Mimic independently expiring account and feed records in preview storage.
    files.delete([...files.keys()].find(k => k.includes("/member-"))!);
    const replacement = await signup();
    const current = session(replacement);
    expect((await replacement.json()).binding).not.toBe(oldBinding);
    expect(await (await send(undefined, current)).json()).toMatchObject({ stars: a.stars, revision: 0 });
    expect((await send(change, current)).status).toBe(409);
    for (const response of [await send(undefined, oldCookie), await send(change, oldCookie)]) {
      expect(response.headers.has("set-cookie")).toBe(false);
      expect((await response.json()).name).toBeFalsy();
    }
  });
});

it("caps streamed signup bytes and limits repeated public registrations without locking out sign-in", async () => {
  const body = { action: "register", stars: [], name: "PrivateTest", password: pass() };
  expect((await send({ ...body, extra: "🌎".repeat(9000) })).status).toBe(413);
  const fromTestIp = (payload: object) => send(payload, "", site, "192.0.2.42");
  expect((await fromTestIp(body)).status).toBe(200);
  for (let i = 1; i < 8; i++) expect((await fromTestIp(body)).status).toBe(409);
  expect((await fromTestIp(body)).status).toBe(429);
  expect((await fromTestIp({ ...body, action: "login" })).status).toBe(200);
});
