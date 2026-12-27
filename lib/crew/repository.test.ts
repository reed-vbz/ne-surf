import { describe, expect, it, vi } from "vitest";
import { commands, saveActivity, saveChunk, savePin, saveProfile, saveReport, saveRoute } from "./contracts";
import { postgresDatabase, postgrestDatabase } from "./database";
import type { VerifiedSubject } from "./identity";
import { exportSections } from "./models";
import { crewIssuer, crewProject, crewRestUrl } from "./project.mjs";
import { crewRepository } from "./repository";

vi.mock("server-only", () => ({}));
const subject = "a".repeat(64) as VerifiedSubject;
const uuid = "2e8367f0-00dc-45dd-9116-7e4d8639c612";
const identity = { member_id: uuid };
const interval = { started_at: "2026-12-21T00:00:00Z", ended_at: "2026-12-21T02:00:00Z" };
const activity = {
  client_activity_id: uuid, sport: "ski", place_id: "cochran-s-ski-area-vt-2",
  source: "recorded", timezone: "America/New_York", ...interval,
};
const chunk = { activity_id: uuid, sequence: 0, sample_count: 42, checksum: "f".repeat(64), ...interval };
const token = (role = "ne_crew_gateway", exp = Math.floor(Date.now() / 1000) + 60, ref = crewProject, iss = crewIssuer) =>
  "header." + Buffer.from(JSON.stringify({ role, exp, ref, iss })).toString("base64url") + ".test";
const gateway = { baseUrl: crewRestUrl + "/", token: token(), publishableKey: "sb_publishable_example" };

describe("Crew command validation", () => {
  it("defaults to private and prevents user-provided identities, storage paths and social approvals", () => {
    const profile = { display_name: "Skier", sports: ["ski", "surf"] };
    expect(saveProfile.parse(profile)).toMatchObject({ visibility: "private" });
    for (const spoof of [{ live_location: true }, identity, { visibility: "crew" }, { crew_id: uuid }]) {
      expect(saveProfile.safeParse({ ...profile, ...spoof }).success).toBe(false);
    }
    expect(commands["request-friend"][0].safeParse({ ...identity, status: "accepted" }).success).toBe(false);
    expect(commands["accept-participant"][0].safeParse({ activity_id: uuid, ...identity }).success).toBe(false);
    expect(saveChunk.safeParse({ ...chunk, object_path: "other-member" }).success).toBe(false);
    expect(saveChunk.safeParse({ ...chunk, sample_count: 0 }).success).toBe(false);
    expect(saveChunk.parse(chunk)).toEqual(chunk);
  });

  it("uses real ski/surf IDs, mountain timezones, chronological intervals and explicit leaderboard sharing", () => {
    expect(saveActivity.parse(activity)).toMatchObject({ visibility: "private", leaderboard_opt_in: false });
    expect(saveActivity.parse({ ...activity, sport: "surf", place_id: "rye-rocks-nh" }).sport).toBe("surf");
    expect(saveActivity.parse({ ...activity, place_id: "mont-grand-fonds-qc-2", timezone: "America/Toronto",
      leaderboard_opt_in: true, visibility: "crew", crew_id: uuid }).leaderboard_opt_in).toBe(true);
    for (const invalid of [{ sport: "surf" }, { place_id: "invalid" }, { timezone: "America/Chicago" },
      { canonical_place_id: "other" }, { ended_at: "2026-12-20T00:00:00Z" }, { leaderboard_opt_in: true },
      { ended_at: undefined, visibility: "friends", leaderboard_opt_in: true }, { vertical_down_m: 99 }]) {
      expect(saveActivity.safeParse({ ...activity, ...invalid }).success).toBe(false);
    }
  });

  it("validates coordinates, metric fields, timestamp and route limits", () => {
    const report = { mountain_id: "cannon-mountain-nh", surface: "packed", elevation_band: "mid",
      snow_cm: 12.5, visibility_m: 400, observed_at: "2020-12-21T01:00:00Z" };
    expect(saveReport.parse(report).visibility).toBe("private");
    for (const bad of [{ snow_cm: -1 }, { snow_in: 1 }, { observed_at: "2999-01-01T00:00:00Z" }, { author_id: uuid }]) {
      expect(saveReport.safeParse({ ...report, ...bad }).success).toBe(false);
    }
    expect(savePin.parse({ location: [-71, 42], category: "meet" }).visibility).toBe("private");
    expect(savePin.safeParse({ location: [-71, 92], category: "meet" }).success).toBe(false);
    expect(saveRoute.parse({ name: "A", points: [[-71, 42], [-72, 43]] }).visibility).toBe("private");
    for (const points of [[], [[0,0]], [[0,0],[0,0]], Array(4097).fill([0,0])]) {
      expect(saveRoute.safeParse({ name: "A", points }).success).toBe(false);
    }
  });
});

describe("server-only Crew adapters", () => {
  it("uses one parameterized database statement and a server-verified subject", async () => {
    const query = vi.fn(async () => ({ rows: [{ result: identity }] }));
    const repo = crewRepository(postgresDatabase({ query }), subject);
    await expect(repo.enroll()).resolves.toEqual(identity);
    expect(query).toHaveBeenCalledWith("select crew_api.request($1::text,$2::text,$3::jsonb) as result",
      [subject, "enroll", "{}"]);
    await expect(repo.dispatch("enroll", { member_id: uuid })).rejects.toMatchObject({ status: 400 });
    expect(query).toHaveBeenCalledTimes(1);
    query.mockRejectedValueOnce({ code: "PT409", detail: "not public" });
    await expect(repo.enroll()).rejects.toMatchObject({ status: 409, message: "Crew request failed" });
    await expect(crewRepository({ request: async () => ({ token: "wrong" }) }, subject).enroll())
      .rejects.toMatchObject({ status: 503 });
  });

  it("sets both schema headers, refuses redirects and expired, unprivileged or administrative credentials", async () => {
    const send = vi.fn(async () => Response.json(identity));
    await expect(crewRepository(postgrestDatabase(gateway, send), subject).enroll()).resolves.toEqual(identity);
    expect(send).toHaveBeenCalledWith(new URL(crewRestUrl + "/rpc/request"),
      expect.objectContaining({ cache: "no-store", redirect: "error", method: "POST",
        headers: expect.objectContaining({ "Content-Profile": "crew_api", "Accept-Profile": "crew_api",
          apikey: gateway.publishableKey, Authorization: "Bearer " + gateway.token }),
        body: JSON.stringify({ p_subject: subject, p_op: "enroll", p_data: {} }) }));
    for (const bad of [{ token: token("service_role") }, { token: token("authenticated") },
      { token: token("ne_crew_gateway", 1) }, { token: "invalid" }, { baseUrl: "http://gateway.test" },
      { baseUrl: "https://other.supabase.co/rest/v1" }, { baseUrl: "https://elsewhere.invalid" },
      { baseUrl: crewRestUrl + "?target=other" }, { token: token(undefined, undefined, "other") },
      { token: token(undefined, undefined, crewProject, "https://other.supabase.co/auth/v1") },
      { publishableKey: "sb_secret_test" }, { publishableKey: undefined }]) {
      await expect(postgrestDatabase({ ...gateway, ...bad }, send).request(subject, "me", {}))
        .rejects.toMatchObject({ status: 503 });
    }
    expect(send).toHaveBeenCalledTimes(1);
    send.mockResolvedValueOnce(Response.json({ code: "42501", details: "sensitive" }, { status: 403 }));
    await expect(postgrestDatabase(gateway, send).request(subject, "me", {}))
      .rejects.toMatchObject({ status: 404, message: "Crew request failed" });
  });

  it("exports owned pages in sequence and requires a separate exact deletion confirmation", async () => {
    const request = vi.fn(async (user: string, op: string, payload: unknown) => {
      expect(user).toBe(subject);
      if (op === "delete") return { ok: true };
      const { section, after } = commands.export[0].parse(payload);
      return { section, items: [], next: section === "routes" && !after ? uuid : null };
    });
    const repo = crewRepository({ request }, subject);
    const sections = [];
    for await (const page of repo.exportData()) sections.push(page.section);
    expect(sections.filter(s => s === "routes")).toHaveLength(2);
    expect([...new Set(sections)]).toEqual(exportSections);
    await expect(repo.dispatch("delete", identity)).rejects.toMatchObject({ status: 400 });
    await repo.deleteData({ ...identity, confirm: "DELETE MY CREW DATA" });
    expect(request).toHaveBeenLastCalledWith(subject, "delete", { ...identity, confirm: "DELETE MY CREW DATA" });
    const loop = crewRepository({ request: async () => ({ section: "profiles", items: [], next: "same" }) }, subject);
    const pages = loop.exportData();
    await pages.next();
    await expect(pages.next()).rejects.toMatchObject({ status: 503 });
  });
});
