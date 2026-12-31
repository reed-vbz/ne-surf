import { createRequire } from "node:module";
import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { beforeAll, afterAll, expect, it, vi } from "vitest";
import { postgresDatabase } from "./database";
import { crewRepository } from "./repository";
import { leagueService } from "./service";
import { standings } from "./competition";

vi.mock("server-only", () => ({}));
const dependencies = createRequire(resolve(process.env.CREW_TEST_MODULES, "package.json"));
const { PGlite } = dependencies("@electric-sql/pglite");
const { postgis } = dependencies("@electric-sql/pglite-postgis");
const db = new PGlite({ extensions: { postgis } });
const a = "1".repeat(64),
  b = "2".repeat(64),
  c = "3".repeat(64);
const database = postgresDatabase({
  async query(sql, params) {
    try {
      return await db.query(sql, params);
    } catch (e) {
      if (!e.code?.startsWith("PT")) console.warn(e.code, e.message, e.where);
      throw e;
    }
  },
});
const client = (who) => leagueService(database, who, who === a);
const repo = (who) => crewRepository(database, who);
const board = (who) => client(who).leaderboards({ action: "board" });
const details = {
  display_name: "A",
  sports: ["ski", "touring", "snowboard", "surf"],
  share: true,
  home_mountain_id: "cochran-s-ski-area-vt-2",
  home_spot_id: "rye-rocks-nh",
  off_board: false,
  equipped: null,
};
const save = (who, changes = {}) => client(who).profiles({ action: "save", profile: { ...details, ...changes } });
const report = {
  mountain: "belle-neige-qc-2",
  area: "Pines",
  band: "mid",
  trail: null,
  surface: "Powder",
  cm: 12.7,
  wind: "Light",
  sight: "Clear",
  lift: 6,
  note: "Soft snow",
};
const recent = (who) => client(who).conditions({ action: "recent", mountain: "belle-neige-qc" });
const tracks = (sport, hour, share = true) => ({
  action: "import",
  recording: {
    sport,
    share,
    humanPowered: sport === "touring",
    tracks: [
      Array.from({ length: 361 }, (_, i) => [
        Date.UTC(2025, 11, 19, hour, 0, i),
        44 + (i * (sport === "touring" ? 1.3 : sport === "surf" ? 0.8 : 21)) / 111195,
        -71,
        sport === "surf" ? null : sport === "touring" ? 200 + i * 0.4 : 1200 - i,
      ]),
    ],
  },
});
beforeAll(async () => {
  const migrations = new URL("../../supabase/migrations/", import.meta.url);
  const names = (await readdir(migrations)).filter((name) => name.endsWith(".sql")).sort();
  for (const name of names) {
    if (name.endsWith("_crew_phase_three.sql")) {
      await db.exec("set role ne_crew_gateway");
      await repo(a).enroll();
      await repo(a).execute("save-profile", { display_name: "Private before migration" });
      await db.exec("reset role");
    }
    await db.exec(await readFile(new URL(name, migrations), "utf8"));
  }
  await db.exec("set role ne_crew_gateway");
}, 60000);
afterAll(async () => {
  await db.close();
});

it("backfills old accounts, auto-enrolls new ones once, and preserves private profiles", async () => {
  await save(b, { display_name: "B" });
  await repo(b).enroll();
  await repo(c).enroll();
  expect((await board(b)).players.map((p) => p.name)).toEqual(["B"]);
  const me = await save(a, { avatar_rgb: "a".repeat(147456) });
  expect(me.home_mountain_id).toBe("cochran-s-ski-area-vt");
  expect(me.sports).toEqual(details.sports);
  const rs = await board(b);
  expect(rs.players.map((p) => p.name)).toEqual(["A", "B"]);
  expect(JSON.stringify(rs)).not.toContain("aaaaaa".repeat(10));
  expect((await client(b).profiles({ action: "photo", id: me.member_id })).photo).toHaveLength(147456);
  await db.exec("reset role");
  expect((await db.query("select count(*)::int n from crew_league.members")).rows[0].n).toBe(3);
  await db.exec("set role ne_crew_gateway");
});
it("uses the verified owner for stakes, checks previous text, rejects forged rewards and imported scores", async () => {
  const stake = {
    action: "stakes",
    season: (await board(a)).season,
    banner: "Winner chooses first chair",
    previous: "",
  };
  await expect(client(b).leaderboards(stake)).rejects.toMatchObject({ status: 403 });
  await client(a).leaderboards(stake);
  expect((await board(b)).stakes).toBe(stake.banner);
  await expect(client(a).leaderboards(stake)).rejects.toMatchObject({ status: 409 });
  await expect(save(b, { equipped: "speed-65" })).rejects.toMatchObject({ status: 403 });
  await expect(client(a).leaderboards({ ...tracks("ski", 14), speed: 44 })).rejects.toMatchObject({ status: 400 });
});
it("counts a retried import once and rejects overlapping sessions, lifts and anonymous score injection", async () => {
  const first = await client(a).leaderboards(tracks("ski", 14));
  // A public score never authorizes access to individual run times.
  await expect(client(b).leaderboards({ action: "splits", id: first.id })).rejects.toMatchObject({ status: 404 });
  expect(await client(a).leaderboards(tracks("ski", 14))).toEqual(first);
  await expect(client(a).leaderboards(tracks("snowboard", 14))).rejects.toMatchObject({ status: 409 });
  await client(a).leaderboards(tracks("snowboard", 15));
  await client(a).leaderboards(tracks("touring", 10));
  await client(a).leaderboards(tracks("surf", 18));
  const rs = await board(b);
  const results = standings(rs.players, "all", "descent");
  const skier = results[0].member;
  expect(skier.name).toBe("A");
  expect(skier.totals.all).toMatchObject({ days: 1, runs: 2, sessions: 1, waves: 0, water: 360, climbs: 1 });
  expect(skier.totals.all.uphill).toBeGreaterThan(140);
  expect(skier.totals.all.speed).toBeCloseTo(21, 2);
  expect(skier.badges.map((v) => v.id)).toEqual(
    expect.arrayContaining(["dawn", "winter", "earned", "crossover", "speed-45"]),
  );
  await save(a, { equipped: "speed-45" });
  expect((await board(b)).players.find((p) => p.name === "A").title).toBe("speed-45");
  expect(await client(a).leaderboards({ action: "entries" })).toHaveLength(4);
  expect(await client(b).leaderboards({ action: "entries" })).toHaveLength(0);
  await expect(client(b).leaderboards({ action: "choice", id: first.id, share: false })).rejects.toMatchObject({
    status: 404,
  });
});
it("ignores raw max speed and refuses a peak on a lift or a low-confidence segment", async () => {
  const clientId = randomUUID();
  const activity = await repo(b).execute("save-activity", {
    client_activity_id: clientId,
    sport: "ski",
    timezone: "America/New_York",
    source: "recorded",
    started_at: "2025-12-19T19:00:00Z",
    ended_at: "2025-12-19T19:10:00Z",
  });
  await db.exec("reset role");
  await db.query(
    "insert into crew.activity_metrics(activity_id,max_speed_mps,quality,algorithm_version) values ($1,42,'validated','legacy')",
    [activity.id],
  );
  for (const [kind, confidence] of [
    ["lift", 1],
    ["downhill", 0.25],
  ]) {
    await expect(
      db.query(
        `insert into crew.run_segments(activity_id,sequence,kind,started_at,ended_at,
      distance_m,vertical_m,confidence,verified_mps)
      values ($1,0,$2,'2025-12-19T19:01Z','2025-12-19T19:02Z',600,90,$3,40)`,
        [activity.id, kind, confidence],
      ),
    ).rejects.toMatchObject({ code: "23514" });
  }
  await db.exec("set role ne_crew_gateway");
  await client(b).leaderboards({ action: "choice", id: activity.id, share: true });
  const visitor = (await board(a)).players.find((p) => p.name === "B");
  expect(visitor.totals.all.speed).toBe(0);
  expect(visitor.badges).toEqual([]);
  expect((await board(b)).mine.totals.all.speed).toBe(0);
});
it("immediately removes hidden activities, titles and private scores without losing personal progress", async () => {
  const entries = await client(a).leaderboards({ action: "entries" });
  for (const row of entries.filter((r) => r.sport === "ski" || r.sport === "snowboard"))
    await client(a).leaderboards({ action: "choice", id: row.id, share: false });
  const rs = await board(b);
  expect(rs.players[0].title).toBeNull();
  expect(rs.players[0].totals.all.speed).toBe(0);
  expect(rs.players[0].totals.all.runs).toBe(0);
  expect((await board(a)).mine.totals.all.runs).toBe(2);
  expect((await board(a)).mine.bestDayM).toBeCloseTo(720, 3);
  await save(a, { off_board: true });
  expect((await board(b)).players[0].totals.all.sessions).toBe(0);
  expect((await board(a)).mine.totals.all.sessions).toBe(1);
});
it("honors canonical check-ins, six-hour expiration, bilateral blocks, owner-only GPS, exports and cascades", async () => {
  const post = { action: "post", key: randomUUID(), report };
  await client(a).conditions(post);
  await client(a).conditions(post);
  const visible = await recent(b);
  expect(visible).toHaveLength(1);
  expect(visible[0]).toMatchObject({ ...report, mountain: "belle-neige-qc" });
  expect(Date.parse(visible[0].expires_at) - Date.parse(visible[0].observed_at)).toBe(21600000);
  const me = await repo(a).execute("me", {});
  const other = await repo(b).execute("me", {});
  await repo(b).execute("block", me);
  await expect(client(b).profiles({ action: "photo", id: me.member_id })).rejects.toMatchObject({ status: 404 });
  expect((await board(a)).players.map((p) => p.name)).toEqual(["A"]);
  expect((await board(b)).players.map((p) => p.name)).toEqual(["B"]);
  expect((await board(b)).stakes).toBe("");
  expect(await recent(b)).toEqual([]);
  await repo(b).execute("unblock", me);
  expect(await recent(b)).toHaveLength(1);
  await save(a, { share: false });
  expect(await recent(b)).toEqual([]);
  await expect(client(a).conditions({ ...post, key: randomUUID() })).rejects.toMatchObject({ status: 403 });
  await save(a);
  await db.exec(
    "reset role; update crew.condition_reports set observed_at=now()-interval '6 hours',expires_at=now()",
  );
  await db.exec("set role ne_crew_runtime");
  await db.query("select set_config('ne_crew.member_id',$1,false)", [other.member_id]);
  expect((await db.query("select * from crew.condition_reports")).rows).toHaveLength(0);
  expect((await db.query("select * from crew.run_segments")).rows).toHaveLength(0);
  expect((await db.query("select * from crew.activity_metrics")).rows).toHaveLength(1);
  expect((await db.query("select max_speed_mps from crew.activity_metrics")).rows[0].max_speed_mps).toBe(42);
  await expect(
    db.query("insert into crew.activity_metrics(activity_id) values(gen_random_uuid())"),
  ).rejects.toMatchObject({ code: "42501" });
  await db.exec("reset role; set role ne_crew_judge");
  await expect(db.query("select trail_ref from crew.run_segments")).rejects.toMatchObject({ code: "42501" });
  await expect(db.query("select * from crew.track_chunks")).rejects.toMatchObject({ code: "42501" });
  await expect(db.query("select max_speed_mps from crew.activity_metrics")).rejects.toMatchObject({
    code: "42501",
  });
  await db.exec("reset role; set role ne_crew_gateway");
  expect(await recent(a)).toEqual([]);
  expect((await repo(a).execute("export", { section: "season_stakes" })).items).toHaveLength(1);
  await repo(a).deleteData({ ...me, confirm: "DELETE MY CREW DATA" });
  expect((await board(b)).stakes).toBe("");
  await db.exec("reset role");
  expect((await db.query("select count(*)::int n from crew_league.members")).rows[0].n).toBe(2);
});

it("isolates two open signups from one another and legacy Crew with the same RPC and RLS", async () => {
  const one = "p:" + "4".repeat(64), two = "p:" + "5".repeat(64);
  const privateProfile = { share: false, off_board: true };
  await db.exec("reset role; set role ne_crew_gateway");
  const roster = await board(b);
  await expect(save(one)).rejects.toMatchObject({ status: 403 });
  await expect(database.request(one, "league-profile", { ...details, ...privateProfile, avatar_rgb: "bad" }))
    .rejects.toMatchObject({ status: 400 });
  await expect(repo(one).execute("me", {})).rejects.toMatchObject({ status: 404 });
  const alice = await save(one, { ...privateProfile, display_name: "One", avatar_rgb: "a".repeat(147456) });
  const bob = await save(two, { ...privateProfile, display_name: "Two" });
  expect(alice.member_id).not.toBe(bob.member_id);
  expect(alice.visibility).toBe("private");
  expect((await client(one).profiles({ action: "read" })).avatar_rgb).toHaveLength(147456);
  expect((await client(two).profiles({ action: "read" })).display_name).toBe("Two");
  for (const [who, own] of [[one, alice], [two, bob]]) {
    const view = await board(who);
    expect(view.players.map((p) => p.id)).toEqual([own.member_id]);
    expect(view.shared).toBe(false);
    expect(view.stakes).toBe("");
    await expect(database.request(who.slice(2), "me", {})).rejects.toMatchObject({ status: 404 });
    await expect(database.request(who, "league-reports", {})).rejects.toMatchObject({ status: 403 });
    await expect(database.request(who, "league-stakes", {})).rejects.toMatchObject({ status: 403 });
    await expect(database.request(who, "league-profile", details)).rejects.toMatchObject({ status: 403 });
    await expect(database.request(who, "league-import", { share: true })).rejects.toMatchObject({ status: 403 });
    await expect(database.request(who, "save-profile", { ...details, visibility: "roster" })).rejects.toMatchObject({ status: 403 });
    await expect(database.request(who, "request-friend", { member_id: roster.self })).rejects.toMatchObject({ status: 403 });
  }
  for (const [viewer, target] of [[one, bob.member_id], [two, alice.member_id], [one, roster.self], [b, alice.member_id]]) {
    await expect(client(viewer).profiles({ action: "photo", id: target })).rejects.toMatchObject({ status: 404 });
    await expect(repo(viewer).execute("profile", { member_id: target })).rejects.toMatchObject({ status: 404 });
  }
  const upload = tracks("ski", 14, false);
  const attempts = await Promise.all([client(one).leaderboards(upload), client(one).leaderboards(upload)]);
  expect(attempts[0].id).toEqual(attempts[1].id);
  expect((await board(one)).mine.totals.all).toMatchObject({ days: 1, runs: 1, descent: 360 });
  expect((await board(two)).mine.totals.all.runs).toBe(0);
  const detail = { action: "splits", id: attempts[0].id };
  const splits = await client(one).leaderboards(detail);
  expect(splits).toMatchObject([{ kind: "downhill", vertical_m: 360, seconds: 360 }]);
  expect(splits[0].distance_m).toBeCloseTo(7560, 0);
  expect(splits[0].verified_mps).toBeCloseTo(21, 2);
  expect(Object.keys(splits[0]).sort()).toEqual(["distance_m","kind","seconds","started_at","verified_mps","vertical_m"]);
  for (const viewer of [two, a, b])
    await expect(client(viewer).leaderboards(detail)).rejects.toMatchObject({ status: 404 });
  const shifted = structuredClone(upload);
  shifted.recording.tracks[0].forEach((p) => { p[3] += 10; });
  await expect(client(one).leaderboards(shifted)).rejects.toMatchObject({ status: 409 });
  const changed = structuredClone(upload);
  changed.recording.tracks[0].forEach((p, i) => { p[3] -= i * .2; });
  await expect(client(one).leaderboards(changed)).rejects.toMatchObject({ status: 409 });
  await expect(client(one).leaderboards(tracks("ski", 15, true))).rejects.toMatchObject({ status: 403 });
  expect((await client(two).leaderboards(changed)).id).not.toBe(attempts[0].id);
  for (const [who, vert] of [[one, 360], [two, 432]]) {
    const history = await client(who).leaderboards({ action: "entries" });
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ quality: "validated", shared: false, run_count: 1 });
    expect(history[0].vertical_down_m).toBeCloseTo(vert, 6);
    expect(history[0].peak_elevation_m).toBe(1200);
    expect(history[0].distance_m).toBeCloseTo(7560, 0);
    expect(history[0].max_speed_mps).toBeCloseTo(21, 2);
    expect((await repo(who).execute("export", { section: "activities" })).items.map(v => v.id)).toEqual([history[0].id]);
    await expect(database.request(who, "league-choice", { id: history[0].id, share: true })).rejects.toMatchObject({ status: 403 });
  }
  expect((await board(b)).players).toEqual(roster.players);
  await db.exec("reset role");
  expect((await db.query("select count(*)::int n from crew_league.members m join crew.member_identities u on u.id=m.member_id where u.personal")).rows[0].n).toBe(0);
  await db.exec("set role ne_crew_gateway");
  await repo(one).deleteData({ member_id: alice.member_id, confirm: "DELETE MY CREW DATA" });
  expect(await client(one).profiles({ action: "read" })).toBeNull();
  await expect(client(one).leaderboards(detail)).rejects.toMatchObject({ status: 404 });
  expect((await client(two).leaderboards({ action: "entries" }))[0].vertical_down_m).toBeCloseTo(432, 6);
  const replacement = await save(one, { ...privateProfile, display_name: "Re-enrolled" });
  expect(replacement.member_id).not.toBe(alice.member_id);
  for (const expected_actor of [alice.member_id, bob.member_id, "new"]) {
    await expect(database.request(one, "league-profile", { ...details, ...privateProfile, expected_actor }))
      .rejects.toMatchObject({ status: 412 });
    await expect(database.request(one, "league-import", { share: false, expected_actor }))
      .rejects.toMatchObject({ status: 412 });
  }
  expect((await client(one).profiles({ action: "read" })).display_name).toBe("Re-enrolled");
  expect(await client(one).leaderboards({ action: "entries" })).toHaveLength(0);
  await db.exec("reset role");
}, 30000);
