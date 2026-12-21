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
function send(body?: object, cookie = "", origin = site) {
  const req = new NextRequest(site + "/api/account", {
    method: body ? "POST" : "GET",
    headers: { host: "ne-surf.vercel.app", "Content-Type": "application/json", origin, cookie },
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
  it("requires valid one-time invitations and same-origin requests", async () => {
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
    expect(await other.json()).toEqual({ name: a.name, stars: save.stars, revision: 1 });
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
