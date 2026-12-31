// Explicit opt-in only through the Mac launcher. No Vercel requests or real account data.
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { afterAll, expect, it, vi } from "vitest";
import { POST as account } from "@/app/api/account/route";
import { POST as crew } from "@/app/api/crew/[operation]/route";
import { crewProject, crewRestUrl } from "@/lib/crew/project.mjs";
import { commands } from "@/lib/crew/contracts";

vi.mock("server-only", () => ({}));
const blobs = vi.hoisted(() => new Map());
vi.mock("@vercel/blob", () => ({
  BlobPreconditionFailedError: class extends Error {},
  async get(path, options) {
    if (!path.startsWith("testing/") || options.access !== "private" || options.useCache !== false)
      throw new Error("Expected a private test Blob read");
    const value = blobs.get(path);
    return value ? { statusCode: 200, stream: new Response(value).body, blob: { etag: "test" } } : null;
  },
  async put(path, value) {
    if (!path.startsWith("testing/")) throw new Error("Expected an isolated test Blob write");
    blobs.set(path, value);
  },
}));

if (process.env.CREW_TEST_TARGET !== crewProject || process.env.NOREAST_CREW_REST_URL !== crewRestUrl ||
    process.env.VERCEL_ENV || process.env.BLOB_READ_WRITE_TOKEN !== "synthetic-blob-only") {
  throw new Error("Hosted test requires the explicit Nor’easter test launcher.");
}

const site = "https://noreaster.test";
const attempted = new Set();
const actors = [];
const bindings = new Map();
function request(path, data, cookie = "") {
  return new NextRequest(site + "/api/" + path, {
    method: "POST", body: JSON.stringify(data),
    headers: { "Content-Type": "application/json", host: "noreaster.test", origin: site, cookie, "X-NE-Account": bindings.get(cookie) ?? "" },
  });
}
async function accountAction(input, cookie) {
  const res = await account(request("account", input, cookie));
  expect(res.status, "account/" + input.action).toBe(200);
  const session = res.headers.get("set-cookie")?.split(";")[0];
  if (input.action !== "logout") bindings.set(session, (await res.json()).binding);
  return session;
}
async function call(actor, operation, input = {}, status = 200) {
  const res = await crew(request("crew/" + operation, input, actor.cookie), { params: Promise.resolve({ operation }) });
  expect(res.status, operation).toBe(status);
  expect(res.headers.get("cache-control")).toContain("no-store");
  expect(res.headers.has("set-cookie")).toBe(false);
  if (status === 200) attempted.add(operation);
  return res.json();
}
async function register(slot) {
  const login = { name: "crew_" + randomBytes(8).toString("hex"), password: randomBytes(32).toString("hex") };
  const sig = createHmac("sha256", process.env.NOREAST_ACCOUNT_SECRET).update("invite:" + slot).digest("base64url");
  const cookie = await accountAction({ action: "register", ...login, invite: slot + "." + sig, stars: ["rye-rocks-nh"] });
  const actor = { cookie, login };
  await call(actor, "me", {}, 404);
  // Keep the session available for cleanup even if enrollment loses its response.
  actors.push(actor);
  actor.id = await call(actor, "enroll");
  expect(await call(actor, "enroll")).toEqual(actor.id);
  return actor;
}
async function cleanup(actor) {
  const res = await crew(request("crew/me", {}, actor.cookie), { params: Promise.resolve({ operation: "me" }) });
  if (res.status === 404) return;
  expect(res.status, "cleanup identity").toBe(200);
  const id = await res.json();
  if (actor.id) expect(id.member_id === actor.id.member_id).toBe(true);
  await call(actor, "delete", { ...id, confirm: "DELETE MY CREW DATA" });
  await call(actor, "me", {}, 404);
}
afterAll(async () => {
  const outcomes = await Promise.allSettled(actors.map(cleanup));
  blobs.clear();
  expect(outcomes.filter(r => r.status === "rejected").length, "uncleaned synthetic accounts").toBe(0);
});

it("rejects direct browser access and does not expose the private schema", async () => {
  for (const [schema, expected] of [["crew_api", "42501"], ["crew", "PGRST106"], ["public", "PGRST106"]]) {
    const res = await fetch(crewRestUrl + "/rpc/request", {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(12000),
      headers: { "Content-Type": "application/json", "Content-Profile": schema, "Accept-Profile": schema,
        apikey: process.env.NOREAST_CREW_PUBLISHABLE_KEY },
      body: JSON.stringify({ p_subject: randomBytes(32).toString("hex"), p_op: "me", p_data: {} }),
    });
    expect(res.ok).toBe(false);
    expect((await res.json()).code).toBe(expected);
  }
});

it("runs all Crew operations through real account cookies, Next handlers, hosted REST and PostGIS", async () => {
  await call({ cookie: "" }, "me", {}, 401);
  const a = await register("1"), b = await register("2"), c = await register("3");
  expect(new Set(actors.map(actor => actor.id.member_id)).size).toBe(3);
  const first = a.cookie;
  a.cookie = await accountAction({ action: "login", ...a.login });
  expect(await call(a, "me")).toEqual(a.id);
  await accountAction({ action: "logout" }, first);
  await call({ cookie: first }, "me", {}, 401);
  const accounts = new Map(blobs);

  const profile = { display_name: "Test skier", sports: ["ski", "surf"] };
  const avatar = randomBytes(192 * 192 * 3).toString("base64");
  const initial = await call(a, "save-profile", { ...profile, avatar_rgb: avatar });
  expect(initial.live_location).toBe(false);
  expect(initial.visibility).toBe("private");
  expect(initial.avatar_rgb === avatar).toBe(true);
  await call(a, "save-profile", { ...profile, avatar_rgb: "data:image/svg+xml,invalid" }, 400);
  await call(b, "profile", a.id, 404);
  expect((await call(a, "export", { section: "profiles" })).items[0].avatar_rgb === avatar).toBe(true);
  await call(a, "save-profile", { ...profile, visibility: "friends" });
  const mountain = { mountain_id: "belle-neige-qc" };
  const report = await call(a, "report", { mountain_id: "belle-neige-qc-2", snow_cm: 12.5,
    surface: "powder", observed_at: new Date(Date.now() - 60000).toISOString(), elevation_band: "mid", visibility: "friends" });
  expect(report.canonical_place_id).toBe(mountain.mountain_id);
  expect(await call(b, "reports", mountain)).toEqual([]);
  for (const [from, to] of [[a, b], [c, a], [c, b]]) {
    expect((await call(from, "request-friend", to.id)).status).toBe("pending");
    await call(from, "accept-friend", to.id, 404);
    if (from === a) await call(to, "profile", from.id, 404);
    expect((await call(to, "accept-friend", from.id)).status).toBe("accepted");
  }
  const shared = await call(b, "profile", a.id);
  expect(shared.display_name).toBe(profile.display_name);
  expect(shared.avatar_rgb === avatar).toBe(true);
  await call(a, "save-profile", { ...profile, avatar_rgb: null, visibility: "friends" });
  expect((await call(b, "profile", a.id)).avatar_rgb).toBeNull();
  await call(a, "save-profile", { ...profile, avatar_rgb: avatar, visibility: "friends" });
  expect(await call(b, "friends")).toHaveLength(2);
  expect(await call(b, "reports", mountain)).toEqual([report]);
  const { id } = await call(c, "create-crew", { name: "Temporary integration test" });
  const group = { crew_id: id };
  for (const actor of [a, b]) {
    expect((await call(c, "invite-to-crew", { ...actor.id, ...group })).status).toBe("pending");
    expect((await call(actor, "accept-crew", group)).status).toBe("accepted");
  }

  const scope = { visibility: "crew", ...group };
  const times = { started_at: "2026-01-20T16:00:00Z", ended_at: "2026-01-20T17:00:00Z" };
  const ski = { client_activity_id: randomUUID(), sport: "ski", source: "recorded",
    timezone: "America/New_York", place_id: "cochran-s-ski-area-vt-2", started_at: times.started_at };
  const [saved, retry] = await Promise.all([call(a, "save-activity", ski), call(a, "save-activity", ski)]);
  expect(saved).toEqual(retry);
  expect(saved.canonical_place_id).toBe("cochran-s-ski-area-vt");
  await call(a, "save-activity", { ...ski, source: "manual" }, 409);
  const activity = { activity_id: saved.id };
  const chunk = { ...activity, ...times, sequence: 0, sample_count: 2, checksum: "a".repeat(64) };
  const [part, again] = await Promise.all([call(a, "save-chunk", chunk), call(a, "save-chunk", chunk)]);
  expect(part).toEqual(again);
  expect(part).not.toHaveProperty("object_path");
  await call(a, "save-chunk", { ...chunk, sample_count: 3 }, 409);
  await call(b, "activity", activity, 404);
  const finalized = await call(a, "finalize-activity", { ...activity, ended_at: times.ended_at, ...scope });
  expect(await call(b, "activity", activity)).toEqual(finalized);
  await call(b, "save-chunk", chunk, 404);
  expect((await call(a, "invite-participant", { ...activity, ...b.id })).status).toBe("pending");
  await call(a, "accept-participant", activity, 404);
  expect((await call(b, "accept-participant", activity)).status).toBe("accepted");
  expect((await call(b, "export", { section: "track_chunks" })).items).toEqual([]);
  await call(b, "remove-participant", activity);
  const surf = await call(a, "save-activity", { ...ski, ...times, client_activity_id: randomUUID(),
    sport: "surf", place_id: "rye-rocks-nh" });
  expect(surf).toMatchObject({ sport: "surf", visibility: "private", leaderboard_opt_in: false });
  expect(await call(b, "leaderboard", { sport: "ski", from: "2026-01-20", through: "2026-01-21", ...scope })).toEqual([]);

  const points = [[-71, 43], [-71.01, 43.005]];
  const pin = await call(a, "save-pin", { location: points[0], category: "meeting" });
  expect(await call(a, "pin", { id: pin.id })).toEqual(pin);
  await call(b, "pin", { id: pin.id }, 404);
  const route = await call(a, "save-route", { name: "Test route", points, ...scope });
  expect(route.points).toEqual(points);
  expect(route.distance_m).toBeGreaterThan(900);
  expect(route.distance_m).toBeLessThan(1100);
  expect(await call(b, "route", { id: route.id })).toEqual(route);
  expect((await call(a, "export", { section: "activities" })).items).toHaveLength(2);
  const exported = (await call(a, "export", { section: "track_chunks" })).items;
  expect(exported).toHaveLength(1);
  expect(exported[0]).not.toHaveProperty("object_path");

  await call(b, "block", a.id);
  await call(b, "route", { id: route.id }, 404);
  await call(b, "profile", a.id, 404);
  await call(b, "activity", activity, 404);
  expect(await call(b, "reports", mountain)).toEqual([]);
  expect(await call(c, "route", { id: route.id })).toEqual(route);
  await call(b, "unblock", a.id);
  await call(b, "profile", a.id, 404);
  await call(b, "leave-crew", group);
  await call(b, "route", { id: route.id }, 404);
  await call(a, "remove-friend", c.id);
  await call(a, "delete", { ...c.id, confirm: "DELETE MY CREW DATA" }, 400);
  await cleanup(a);
  expect(await call(c, "me")).toEqual(c.id);
  expect(blobs.size === accounts.size && [...accounts].every(([k, v]) => blobs.get(k) === v)).toBe(true);
  expect([...attempted].sort()).toEqual(Object.keys(commands).sort());
});
