import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as account } from "@/app/api/account/route";
import { POST as alias } from "@/app/api/crew/invitation/route";
import { POST as draftKey } from "@/app/api/crew/draft-key/route";
import { POST as profiles } from "@/app/api/crew/profiles/route";
import { POST as leaderboards } from "@/app/api/crew/leaderboards/route";
import { POST as conditions } from "@/app/api/crew/conditions/route";
import { shortInvite } from "@/lib/shortInvite.server";
import { resolveInvitation } from "@/lib/platform/crew";
import { POST } from "@/app/api/crew/[operation]/route";
import { crewIssuer, crewProject, crewOrigin, crewRestUrl } from "./project.mjs";
import { sessionCookie, verifySession } from "./identity";

vi.mock("server-only", () => ({}));
const blobs = vi.hoisted(() => new Map<string, string>());
vi.mock("@vercel/blob", () => ({
  BlobPreconditionFailedError: class extends Error {},
  async get(path: string, options: { useCache: boolean; access: string }) {
    expect(options).toMatchObject({ access: "private", useCache: false });
    const data = blobs.get(path);
    return data ? { statusCode: 200, stream: new Response(data).body, blob: { etag: "test" } } : null;
  },
  async put(path: string, data: string) { blobs.set(path, data); },
}));

const secret = randomBytes(48).toString("hex");
const mac = (s: string) => createHmac("sha256", secret).update(s).digest("base64url");
const prod = process.env.VERCEL_ENV === "production";
const site = "https://noreast.test";
const member = { member_id: randomUUID() };
const gateway = vi.fn(async (url: URL, options: RequestInit) => {
  expect(url.origin).toBe(crewOrigin);
  expect(options.method).toBe("POST");
  return Response.json(member);
});
function request(path: string, body: string, cookie = "", headers: Record<string, string> = {}) {
  const slot = cookie.split("=")[1]?.split(".")[0];
  const row = slot && [...blobs.entries()].find(([key]) => key.endsWith("/member-" + slot + ".json"));
  const guard = row ? mac("account-view:v1:" + slot + ":" + JSON.parse(row[1]).salt) : "";
  return new NextRequest(site + "/api/" + path, {
    method: "POST", body, headers: { host: "noreast.test", origin: site, "Content-Type": "application/json", cookie, "X-NE-Account": guard, ...headers },
  });
}
function crew(operation: string, cookie = "", body = "{}", headers?: Record<string, string>) {
  return POST(request("crew/" + operation, body, cookie, headers), { params: Promise.resolve({ operation }) });
}
const cookieOf = (r: Response) => r.headers.get("set-cookie")!.split(";")[0];
const sample = () => {
  const token = "0." + randomBytes(32).toString("base64url");
  const record = { slot: "0", salt: randomBytes(16).toString("hex"), sessions: [
    { until: Date.now() + 60000, hash: mac("session:" + token) },
  ] };
  return { token, record };
};
beforeEach(() => {
  blobs.clear();
  gateway.mockClear();
  vi.stubGlobal("fetch", gateway);
  vi.stubEnv("NOREAST_ACCOUNT_SECRET", secret);
  vi.stubEnv("BLOB_READ_WRITE_TOKEN", "fake");
  vi.stubEnv("NOREAST_CREW_REST_URL", crewRestUrl);
  vi.stubEnv("NOREAST_CREW_PUBLISHABLE_KEY", "sb_publishable_mock");
  const claims = Buffer.from(JSON.stringify({ ref: crewProject, iss: crewIssuer, role: "ne_crew_gateway", exp: Math.floor(Date.now() / 1000) + 600 }));
  vi.stubEnv("NOREAST_CREW_GATEWAY_JWT", "header." + claims.toString("base64url") + ".test");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("read-only Crew identity bridge", () => {
  it("accepts real account cookies across logins, respects logout, and never rewrites a member or feed", async () => {
    const login = { name: "crew_test", password: randomBytes(32).toString("hex") };
    const registration = { action: "register", ...login, invite: "10." + mac("invite:10"), stars: ["rye-rocks-nh"] };
    const first = cookieOf(await account(request("account", JSON.stringify(registration))));
    expect(first.startsWith(sessionCookie(prod) + "=10.")).toBe(true);
    const initial = new Map(blobs);
    const reply = await crew("enroll", first);
    expect(reply.status).toBe(200);
    expect(await reply.json()).toEqual(member);
    expect(reply.headers.get("cache-control")).toContain("no-store");
    expect(reply.headers.has("set-cookie")).toBe(false);
    expect(blobs).toEqual(initial);
    const data = JSON.parse(String(gateway.mock.calls[0][1].body));
    expect(data).toEqual({ p_op: "enroll", p_data: {}, p_subject: expect.stringMatching(/^[a-f0-9]{64}$/) });
    const second = cookieOf(await account(request("account", JSON.stringify({ action: "login", ...login }))));
    expect(second).not.toBe(first);
    expect((await crew("me", second)).status).toBe(200);
    expect(JSON.parse(String(gateway.mock.calls[1][1].body)).p_subject).toBe(data.p_subject);
    await account(request("account", '{"action":"logout"}', first));
    expect((await crew("me", first)).status).toBe(401);
    expect((await crew("me", second)).status).toBe(200);
    expect(gateway).toHaveBeenCalledTimes(3);
  }, 15000);

  it("uses the production namespace and rejects expired, malformed, mismatched and forged sessions", async () => {
    const { token, record } = sample();
    const readMember = vi.fn(async () => record);
    const source = { production: true, accountSecret: secret, readMember };
    for (const invalid of [undefined, "", "../member-0", "11." + token.split(".")[1], token + "x"]) {
      expect(await verifySession(invalid, source)).toBeNull();
    }
    expect(readMember).not.toHaveBeenCalled();
    const first = await verifySession(token, source);
    expect(first).toMatch(/^[a-f0-9]{64}$/);
    expect(readMember).toHaveBeenCalledWith("v1/member-0.json");
    expect(await verifySession(sample().token, source)).toBeNull();
    expect(await verifySession(token, { ...source, production: false })).not.toBe(first);
    expect(readMember).toHaveBeenLastCalledWith("testing/" + mac("local").slice(0,24) + "/member-0.json");
    record.salt = randomBytes(16).toString("hex");
    expect(await verifySession(token, source)).not.toBe(first);
    record.slot = "1";
    expect(await verifySession(token, source)).toBeNull();
    record.slot = "0";
    record.sessions[0].until = Date.now() - 10;
    expect(await verifySession(token, source)).toBeNull();
    expect(await verifySession(token, { ...source, readMember: async () => null })).toBeNull();
    expect(await verifySession(token, { ...source, readMember: async () => ({}) })).toBeNull();
    await expect(verifySession(token, { ...source, accountSecret: "" })).rejects.toThrow();
  });

  it("blocks cross-origin actions, missing sessions, forged owner data and unbounded requests before the gateway", async () => {
    vi.stubEnv("VERCEL_ENV", "production");
    const { token, record } = sample();
    const cookie = "__Host-ne-session=" + token;
    blobs.set("v1/member-0.json", JSON.stringify(record));
    expect((await crew("me")).status).toBe(401);
    expect((await crew("enroll", "ne-session=" + token)).status).toBe(401);
    expect((await crew("enroll", cookie, "{}", { origin: "https://other.invalid" })).status).toBe(403);
    expect((await crew("enroll", cookie, "{}", { "Content-Type": "text/plain" })).status).toBe(403);
    expect((await crew("enroll", cookie, "{")).status).toBe(400);
    expect((await crew("enroll", cookie, JSON.stringify(member))).status).toBe(400);
    expect((await crew("__proto__", cookie)).status).toBe(404);
    expect((await crew("delete", cookie, JSON.stringify(member))).status).toBe(400);
    expect((await crew("me", cookie, "{}", { "Content-Length": "9999999" })).status).toBe(413);
    expect((await crew("me", cookie, " ".repeat(262145))).status).toBe(413);
    vi.stubEnv("NOREAST_CREW_GATEWAY_JWT", "");
    const response = await crew("me", cookie);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "Crew request unavailable." });
    expect(gateway).not.toHaveBeenCalled();
  });
});

describe("personal invitation handoff", () => {
  it("maps the owner's short code, checks the original invitation and cannot register twice", async () => {
    const owner = "0." + mac("invite:0");
    const friend = "10." + mac("invite:10");
    const code = shortInvite(owner).toLowerCase();
    const grouped = code.slice(0, 5) + "-" + code.slice(5);
    const issue = (value: string, headers?: Record<string,string>) =>
      alias(request("crew/invitation", JSON.stringify({ code: value }), "", headers));
    expect((await issue(grouped, { origin: "https://not-noreaster.test" })).status).toBe(403);
    expect((await issue(owner)).status).toBe(400);
    expect((await issue(shortInvite(friend))).status).toBe(404);
    expect((await issue("X".repeat(80))).status).toBe(400);
    const res = await issue(grouped);
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(res.headers.has("set-cookie")).toBe(false);
    expect(blobs.size).toBe(0);
    expect(gateway).not.toHaveBeenCalled();
    vi.stubGlobal("fetch", async (target: string, options: RequestInit) => {
      expect(target).toBe("/api/crew/invitation");
      expect(options.credentials).toBe("same-origin");
      expect(options.method).toBe("POST");
      return alias(request("crew/invitation", String(options.body)));
    });
    const invite = await resolveInvitation(grouped);
    expect(invite).toBe(owner);
    expect(await resolveInvitation(friend)).toBe(friend);
    expect(await resolveInvitation(shortInvite(friend))).toBe(shortInvite(friend));
    const check = (invite: string) => account(request("account", JSON.stringify({ action: "check", invite })));
    expect((await check(invite)).status).toBe(200);
    const data = { action: "register", invite, name: "crew_owner", password: randomBytes(28).toString("hex"), stars: [] };
    expect((await account(request("account", JSON.stringify(data)))).status).toBe(200);
    expect((await check(owner)).status).toBe(409);
    expect((await check(await resolveInvitation(code))).status).toBe(409);
    expect((await check(shortInvite(friend))).status).toBe(200);
  }, 15000);

  it("resolves the designated friend's code without granting owner access or creating a second redemption", async () => {
    const original = "9." + mac("invite:9");
    const code = shortInvite(original).toLowerCase();
    const grouped = code.slice(0, 5) + "-" + code.slice(5);
    vi.stubGlobal("fetch", async (_path: string, options: RequestInit) =>
      alias(request("crew/invitation", String(options.body), "", { "x-real-ip": "friend-test" })));
    const check = (invite: string) => account(request("account", JSON.stringify({ action: "check", invite }),
      "", { "x-real-ip": "friend-test" }));
    const other = shortInvite("8." + mac("invite:8"));
    expect(await resolveInvitation(other)).toBe(other);
    const invite = await resolveInvitation(grouped);
    expect(invite).toBe(original);
    expect((await check(invite)).status).toBe(200);
    expect(blobs.size).toBe(0);
    const data = { action: "register", invite, name: "crew_guest", password: randomBytes(28).toString("hex"), stars: [] };
    const created = await account(request("account", JSON.stringify(data), "", { "x-real-ip": "friend-test" }));
    expect(created.status).toBe(200);
    expect(cookieOf(created).startsWith(sessionCookie(prod) + "=9.")).toBe(true);
    expect((await check(original)).status).toBe(409);
    expect((await check(await resolveInvitation(code))).status).toBe(409);
    expect((await check("0." + mac("invite:0"))).status).toBe(200);
    expect((await check(shortInvite("10." + mac("invite:10")))).status).toBe(200);
  }, 15000);

  it("limits alias attempts and never issues an invitation if account verification is unavailable", async () => {
    const code = shortInvite("0." + mac("invite:0"));
    const attempt = () => alias(request("crew/invitation", JSON.stringify({ code }), "", { "x-real-ip": "rate-test" }));
    vi.stubEnv("NOREAST_ACCOUNT_SECRET", "");
    expect((await attempt()).status).toBe(503);
    vi.stubEnv("NOREAST_ACCOUNT_SECRET", secret);
    for (let i = 0; i < 19; i++) expect((await attempt()).status).toBe(200);
    expect((await attempt()).status).toBe(429);
  });
});

describe("Private Crew endpoints", () => {
  const routes = { profiles, leaderboards, conditions };
  it.each(Object.keys(routes) as (keyof typeof routes)[])("requires same-origin membership and no-store at %s", async (key) => {
    const send = routes[key], path = "crew/" + key;
    const unauthorized = await send(request(path,"{}"));
    expect(unauthorized.status).toBe(401);
    expect(unauthorized.headers.get("cache-control")).toContain("no-store");
    expect((await send(request(path,"{}", "",{ origin:"https://other.test" }))).status).toBe(403);
    expect((await send(request(path,"{}", "",{ "Content-Type":"text/plain" }))).status).toBe(403);
    expect(gateway).not.toHaveBeenCalled();
  });

  it("blocks direct score operations, forged ownership, invalid titles and revoked sessions", async () => {
    const response = await account(request("account", JSON.stringify({
      action:"register", name:"snowguest", password:randomBytes(32).toString("hex"), stars:[], invite:"3."+mac("invite:3"),
    })));
    const cookie = cookieOf(response);
    for (const op of ["league-import","league-snapshot","league-choice","league-stakes"]) {
      expect((await crew(op,cookie)).status).toBe(404);
    }
    const send = (body:unknown) => leaderboards(request("crew/leaderboards",JSON.stringify(body),cookie));
    const banner = { action:"stakes", season:2026, banner:"Breakfast",previous:"" };
    expect((await send(banner)).status).toBe(403);
    expect((await send({...banner,owner:true})).status).toBe(400);
    expect((await send({action:"import",recording:{sport:"ski", share:true, tracks:[], speed:30}})).status).toBe(400);
    expect((await send({action:"board",member_id:member.member_id})).status).toBe(400);
    expect((await profiles(request("crew/profiles",JSON.stringify({action:"save",
      profile:{display_name:"Snow",share:true,off_board:false,equipped:"made-up-title"}}),cookie))).status).toBe(400);
    expect((await conditions(request("crew/conditions",JSON.stringify({
      action:"post", author_id:member.member_id, report:{}, key:randomUUID(),
    }),cookie))).status).toBe(400);
    expect((await profiles(request("crew/profiles","{}",cookie,{"content-length":String(256*1024+1)}))).status).toBe(413);
    expect((await leaderboards(request("crew/leaderboards","{}",cookie,{"content-length":String(3*1024*1024+1)}))).status).toBe(413);
    await account(request("account",'{"action":"logout"}',cookie));
    expect((await send({action:"board"})).status).toBe(401);
    expect(gateway).not.toHaveBeenCalled();
  },15000);
});

describe("personal link identity", () => {
  it("rejects stale tabs and lets only the original enrollment recover a GPS draft", async () => {
    const register = async (name: string) => {
      const body = { action: "register", name, password: randomBytes(24).toString("hex"), stars: [] };
      const res = await account(request("account", JSON.stringify(body)));
      expect(res.status).toBe(200);
      return { cookie: cookieOf(res), body, view: await res.json() };
    };
    const a = await register("alpine_a");
    const b = await register("alpine_b");
    expect(a.view.personal).toBe(true);
    expect(a.view.binding).not.toEqual(b.view.binding);
    const recording = { member: member.member_id };
    for (const guard of ["", a.view.binding]) {
      const send = (path: string, body: object) => request("crew/" + path, JSON.stringify(body), b.cookie, { "X-NE-Account": guard });
      expect((await draftKey(send("draft-key", recording))).status).toBe(412);
      expect((await profiles(send("profiles", { action: "read" }))).status).toBe(412);
      expect((await leaderboards(send("leaderboards", { action: "import", recording: {} }))).status).toBe(412);
    }
    expect(gateway).not.toHaveBeenCalled();
    const key = async (cookie: string) => {
      const res = await draftKey(request("crew/draft-key", JSON.stringify(recording), cookie));
      expect(res.headers.get("cache-control")).toContain("no-store");
      expect(res.status).toBe(200);
      return (await res.json()).key;
    };
    const first = await key(a.cookie);
    expect(first).toMatch(/^[A-Za-z0-9+/]{43}=$/);
    expect(JSON.parse(String(gateway.mock.calls[0][1].body)).p_subject).toMatch(/^p:[0-9a-f]{64}$/);
    expect(await key(b.cookie)).not.toBe(first);
    const login = { action: "login", name: a.body.name, password: a.body.password };
    const next = await account(request("account", JSON.stringify(login)));
    expect(await key(cookieOf(next))).toBe(first);
    expect((await draftKey(request("crew/draft-key", JSON.stringify({ member: randomUUID() }), b.cookie))).status).toBe(403);
    expect((await conditions(request("crew/conditions", '{"action":"recent"}', b.cookie))).status).toBe(403);
  }, 15000);
});
