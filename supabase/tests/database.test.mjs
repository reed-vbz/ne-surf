import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { POST } from "@/app/api/crew/[operation]/route";
import { POST as profiles } from "@/app/api/crew/profiles/route";
import { POST as ride } from "@/app/api/crew/ride/route";
import { POST as board } from "@/app/api/crew/leaderboards/route";
import { POST as keyForDraft } from "@/app/api/crew/draft-key/route";
import { postgresDatabase } from "@/lib/crew/database";
import { crewRepository } from "@/lib/crew/repository";
import { crewIssuer, crewProject, crewRestUrl } from "@/lib/crew/project.mjs";
import { bindingMessage } from "@/lib/memberSlot";
import { exportSections } from "@/lib/crew/models";

vi.mock("server-only", () => ({}));
const blobs = vi.hoisted(() => new Map());
vi.mock("@vercel/blob", () => {
  class BlobPreconditionFailedError extends Error {}
  const versions = new Map();
  return {
    BlobPreconditionFailedError,
    async get(path) {
      const row = blobs.get(path);
      return row && { statusCode: 200, stream: Response.json(row).body, blob: { etag: versions.get(path) } };
    },
    async put(path, value, options) {
      if (options.access !== "private" || options.addRandomSuffix !== false) throw Error("Unexpected storage options");
      if (blobs.has(path) ? !options.allowOverwrite || options.ifMatch !== versions.get(path) : options.ifMatch)
        throw new BlobPreconditionFailedError();
      versions.set(path, randomUUID());
      blobs.set(path, JSON.parse(value));
    },
  };
});

const fromTestDir = createRequire(resolve(process.env.CREW_TEST_MODULES, "package.json"));
const { PGlite } = fromTestDir("@electric-sql/pglite");
const { postgis } = fromTestDir("@electric-sql/pglite-postgis");
const db = new PGlite({ extensions: { postgis } });
const migrations = new URL("../migrations/", import.meta.url);

async function sql(file) {
  const text = await readFile(file, "utf8");
  try {
    await db.exec(text);
  } catch (e) {
    const line = e.position ? " line " + text.slice(0, Number(e.position) - 1).split("\n").length : "";
    throw new Error([file.pathname + line, e.code, e.message, e.detail, e.hint, e.where?.slice(-800)].filter(Boolean).join("\n"));
  }
}
beforeAll(async () => {
  await db.exec("create role anon; create role authenticated; create role service_role; create role authenticator noinherit;");
  for (const name of (await readdir(migrations)).filter(name => name.endsWith(".sql")).sort()) {
    await sql(new URL(name, migrations));
  }
  const version = await db.query("select current_setting('server_version') as postgres, extversion as postgis from pg_extension where extname='postgis'");
  console.log(version.rows[0]);
}, 60000);
afterAll(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await db.close();
});

it("enforces every SQL assertion as restricted Postgres roles and rolls back all fixtures", async () => {
  await sql(new URL("crew.sql", import.meta.url));
  expect((await db.query("select count(*)::int as members from crew.member_identities")).rows).toEqual([{ members: 0 }]);
}, 30000);

it("checks the typed repository against real PostgreSQL replies with a reused connection", async () => {
  await db.exec("set role ne_crew_gateway");
  const repo = crewRepository(postgresDatabase(db), "1".repeat(64));
  const friend = crewRepository(postgresDatabase(db), "2".repeat(64));
  const third = crewRepository(postgresDatabase(db), "3".repeat(64));
  const me = await repo.enroll(), other = await friend.enroll(), owner = await third.enroll();
  expect(await repo.enroll()).toEqual(me);
  const context = await db.query("select nullif(current_setting('ne_crew.member_id',true),'') as actor, nullif(current_setting('ne_crew.subject',true),'') as subject");
  expect(context.rows).toEqual([{ actor: null, subject: null }]);
  for (const [user, target] of [[repo, other], [third, me], [third, other]]) {
    const inviter = await user.execute("me", {});
    expect((await user.execute("request-friend", target)).status).toBe("pending");
    expect((await (target === me ? repo : friend).execute("accept-friend", inviter)).status).toBe("accepted");
  }
  const group = await third.execute("create-crew", { name: "Private group" });
  const crew = { crew_id: group.id };
  for (const [user, target] of [[repo, me], [friend, other]]) {
    await third.execute("invite-to-crew", { ...crew, ...target });
    await user.execute("accept-crew", crew);
  }
  const share = { visibility: "crew", ...crew };
  const photo = randomBytes(192 * 192 * 3).toString("base64");
  const initial = { display_name: "Writer", home_spot_id: "rye-rocks-nh" };
  expect((await repo.execute("save-profile", { ...initial, avatar_rgb: photo })).avatar_rgb === photo).toBe(true);
  await expect(friend.execute("profile", me)).rejects.toMatchObject({ status: 404 });
  await repo.execute("save-profile", { ...initial, ...share });
  expect((await friend.execute("profile", me)).avatar_rgb === photo).toBe(true);
  expect((await repo.execute("export", { section: "profiles" })).items[0].avatar_rgb === photo).toBe(true);
  expect((await friend.execute("export", { section: "profiles" })).items).toEqual([]);
  await repo.execute("save-profile", { ...initial, ...share, avatar_rgb: null });
  expect((await friend.execute("profile", me)).avatar_rgb).toBeNull();
  expect((await friend.execute("profile", me)).display_name).toBe("Writer");
  const report = await repo.execute("report", { mountain_id: "belle-neige-qc-2", snow_cm: 15,
    observed_at: new Date(Date.now() - 60000).toISOString(), elevation_band: "base", surface: "powder", ...share });
  expect(report.canonical_place_id).toBe("belle-neige-qc");
  const mountain = { mountain_id: report.canonical_place_id };
  expect(await friend.execute("reports", mountain)).toEqual([report]);
  const interval = { started_at: "2026-02-19T09:00:00Z", ended_at: "2026-02-19T11:00:00Z" };
  const input = { client_activity_id: randomUUID(), place_id: "rye-rocks-nh", sport: "surf",
    timezone: "America/New_York", source: "recorded", ...interval, ...share };
  const saved = await repo.execute("save-activity", input);
  expect(await repo.execute("save-activity", input)).toEqual(saved);
  await expect(repo.execute("save-activity", { ...input, source: "manual" })).rejects.toMatchObject({ status: 409 });
  const activity = { activity_id: saved.id };
  const chunk = { ...activity, ...interval, sequence: 0, sample_count: 4, checksum: "e".repeat(64) };
  const first = await repo.execute("save-chunk", chunk);
  expect(await repo.execute("save-chunk", chunk)).toEqual(first);
  expect(first).not.toHaveProperty("object_path");
  await repo.execute("invite-participant", { ...activity, ...other });
  await friend.execute("accept-participant", activity);
  expect((await friend.execute("activity", activity)).sport).toBe("surf");
  const recording = await repo.execute("save-activity", { ...input, client_activity_id: randomUUID(),
    ended_at: undefined, visibility: "private", crew_id: undefined });
  const finish = { activity_id: recording.id, ended_at: interval.ended_at, visibility: "friends" };
  await repo.execute("save-chunk", { ...chunk, activity_id: recording.id });
  await expect(friend.execute("activity", { activity_id: recording.id })).rejects.toMatchObject({ status: 404 });
  await expect(friend.execute("finalize-activity", finish)).rejects.toMatchObject({ status: 404 });
  await expect(repo.execute("finalize-activity", { ...finish, ended_at: interval.started_at })).rejects.toMatchObject({ status: 400 });
  const closed = await repo.execute("finalize-activity", finish);
  expect(closed.state).toBe("finalized");
  expect(await repo.execute("finalize-activity", finish)).toEqual(closed);
  await expect(repo.execute("finalize-activity", { ...finish, visibility: "private" })).rejects.toMatchObject({ status: 409 });
  expect(await friend.execute("activity", { activity_id: recording.id })).toEqual(closed);
  const pin = await repo.execute("save-pin", { location: [-71, 42], category: "camp" });
  await expect(friend.execute("pin", { id: pin.id })).rejects.toMatchObject({ status: 404 });
  const route = await repo.execute("save-route", { name: "Loop", points: [[-71,42],[-71.01,42.005]], ...share });
  expect(await friend.execute("route", { id: route.id })).toEqual(route);
  // Both members remain in a third person's crew. Block must veto every audience.
  await friend.execute("block", me);
  await expect(friend.execute("profile", me)).rejects.toMatchObject({ status: 404 });
  await expect(friend.execute("activity", activity)).rejects.toMatchObject({ status: 404 });
  await expect(friend.execute("route", { id: route.id })).rejects.toMatchObject({ status: 404 });
  expect(await friend.execute("reports", mountain)).toEqual([]);
  expect(await third.execute("reports", mountain)).toEqual([report]);
  expect(await third.execute("me", {})).toEqual(owner);
  for (let i = 0; i < 25; i++) await repo.execute("save-pin", { location: [-71,42], category: "pin" + i });
  const pages = [];
  for await (const page of repo.exportData()) pages.push(page);
  expect([...new Set(pages.map(p => p.section))]).toEqual(exportSections);
  const pins = pages.filter(p => p.section === "pins").flatMap(p => p.items);
  expect(pins).toHaveLength(26);
  expect(new Set(pins.map(p => p.id))).toHaveLength(26);
  await repo.deleteData({ ...me, confirm: "DELETE MY CREW DATA" });
  await expect(repo.execute("me", {})).rejects.toMatchObject({ status: 404 });
  expect(await friend.execute("me", {})).toEqual(other);
  await db.exec("reset role");
}, 30000);

async function gateway(onWrite = () => {}) {
  const secret = randomBytes(48).toString("hex");
  const claims = Buffer.from(JSON.stringify({ ref: crewProject, iss: crewIssuer, role: "ne_crew_gateway", exp: Math.floor(Date.now()/1000)+600 }));
  vi.stubEnv("VERCEL_ENV", "production");
  vi.stubEnv("NOREAST_ACCOUNT_SECRET", secret);
  vi.stubEnv("BLOB_READ_WRITE_TOKEN", "test");
  vi.stubEnv("NOREAST_CREW_REST_URL", crewRestUrl);
  vi.stubEnv("NOREAST_CREW_GATEWAY_JWT", "test." + claims.toString("base64url") + ".test");
  vi.stubEnv("NOREAST_CREW_PUBLISHABLE_KEY", "sb_publishable_test");
  await db.exec("set role ne_crew_gateway");
  vi.stubGlobal("fetch", async (url, init) => {
    const { p_subject, p_op, p_data } = JSON.parse(init.body);
    const game=p_op.startsWith("ride-");
    expect(url.href).toBe(crewRestUrl + (game?"/rpc/ride":"/rpc/request"));
    if (p_op === "league-import") await onWrite(p_data);
    try {
      const raw = await db.query(game?"select crew_api.ride($1,$2,$3) as result":"select crew_api.request($1,$2,$3) as result", [p_subject, p_op, JSON.stringify(p_data)]);
      return Response.json(raw.rows[0].result);
    } catch (e) {
      if (!/^PT4\d\d$/.test(e.code)) throw e;
      return Response.json({ code: e.code }, { status: Number(e.code.slice(2)) });
    }
  });
  return secret;
}

it("runs the private Next route through simulated Blob and HTTP transports into the real SQL gateway", async () => {
  const secret = await gateway();
  const token = "1." + randomBytes(32).toString("base64url");
  const hash = createHmac("sha256", secret).update("session:" + token).digest("base64url");
  blobs.set("v1/member-1.json", { slot: "1", salt: randomBytes(16).toString("hex"), sessions: [{ hash, until: Date.now()+60000 }] });
  const binding = createHmac("sha256", secret).update(bindingMessage("1", blobs.get("v1/member-1.json").salt)).digest("base64url");
  const send = (operation, input = {}, guard = binding) => POST(new NextRequest("https://example.test/api/crew/" + operation, {
    method: "POST", headers: { host: "example.test", origin: "https://example.test", cookie: "__Host-ne-session=" + token,
      "Content-Type": "application/json", "X-NE-Account": guard }, body: JSON.stringify(input),
  }), { params: Promise.resolve({ operation }) });
  expect((await send("enroll", {}, "another-tab")).status).toBe(412);
  const enrollment = await send("enroll");
  expect(enrollment.status).toBe(200);
  const me = await enrollment.json();
  expect(await (await send("me")).json()).toEqual(me);
  expect(await (await send("save-profile", { display_name: "Member" })).json()).toMatchObject({ ...me, visibility: "private" });
  blobs.clear();
  expect((await send("me")).status).toBe(401);
  await db.exec("reset role");
}, 10000);

it("keeps a pending ski save with its original private owner while a second rider signs in", async () => {
  let markSent, release;
  const sending = new Promise(done => { markSent = done; });
  const resume = new Promise(done => { release = done; });
  const requests = [];
  await gateway(async data => {
    requests.push(data);
    markSent();
    await resume;
  });
  const { POST: account } = await import("@/app/api/account/route");
  const send = (route, data, { cookie, binding, id, revision } = {}) => route(new NextRequest("https://example.test/api/" +
    (route === account ? "account" : "crew/" + (route === profiles ? "profiles" : route === board ? "leaderboards" : route === ride ? "ride" : "draft-key")), {
    method: "POST", headers: {
      host: "example.test", origin: "https://example.test", "Content-Type": "application/json",
      ...(cookie && { cookie }), ...(binding && { "X-NE-Account": binding }), ...(id && { "X-NE-Profile": id }),
      ...(revision && { "X-NE-Revision": revision }),
    }, body: JSON.stringify(data),
  }));
  async function ok(reply) {
    const response = await reply;
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    return response.json();
  }
  const auth = async (action, name, password) => {
    const reply = await send(account, { action, name, password, stars: [] });
    const { binding, personal } = await ok(reply);
    expect(personal).toBe(true);
    return { cookie: reply.headers.get("set-cookie").split(";")[0], binding };
  };
  async function join(name, password) {
    const user = await auth("register", name, password);
    const profile = { display_name: name, sports: ["ski"], share: false, off_board: true, equipped: null };
    const { member_id, updated_at } = await ok(send(profiles, { action: "save", profile }, { ...user, id: "new" }));
    const editor = { ...user, id: member_id, revision: updated_at };
    const update = { action: "save", profile: { ...profile, bio: "My latest bio" } };
    expect((await send(profiles, update, { ...editor, revision: undefined })).status).toBe(412);
    const changed = await ok(send(profiles, update, editor));
    expect(changed.updated_at).not.toBe(updated_at);
    expect((await send(profiles, { action: "save", profile }, editor)).status).toBe(409);
    expect((await ok(send(profiles, { action: "read" }, editor))).bio).toBe("My latest bio");
    return { ...editor, revision: changed.updated_at };
  }
  const credentials = ["RidgeOne", randomBytes(24).toString("hex")];
  const first = await join(...credentials);
  const initialKey = await ok(send(keyForDraft, { member: first.id }, first));
  const mountain="cannon-mountain-nh";
  const loadGame={action:"load", mountain};
  const outfit={sport:"board",stance:"goofy",helmet:3,shell:1,pants:2,lens:0};
  const gear={action:"equip",mountain,revision:0,outfit};
  const lap={action:"finish",mountain,result:{
    course:"1t0d5m8", sport:"board",mode:"gates",medals:2,points:3150,hits:21,gates:27,timeMs:102000,
  }};
  expect((await send(ride,loadGame)).status).toBe(401);
  expect(await ok(send(ride,loadGame,first))).toEqual({
    member:first.id,name:credentials[0],revision:0,outfit:null,bests:[],trails:0
  });
  for(const bad of [
    {...loadGame,member:first.id},{...loadGame,mountain:"unknown"},
    {...gear,outfit:{...outfit,lens:45}},{...lap,result:{...lap.result,timeMs:2}},
    {...lap,result:{...lap.result,course:"junk"}},{...lap,result:{...lap.result,medals:3}},
    {...lap,result:{...lap.result,points:9800}},{...lap,result:{...lap.result,gates:28}},
    {...lap,result:{...lap.result,latitude:42}},
  ]) expect((await send(ride,bad,first)).status).toBe(400);
  expect((await send(ride,gear,{...first,id:undefined})).status).toBe(412);
  for(let repeat=0;repeat<2;repeat++)expect(await ok(send(ride,gear,first))).toMatchObject({outfit,revision:1});
  expect((await send(ride,{...gear,outfit:{...outfit,shell:5}},first)).status).toBe(409);
  for(const timeMs of [105000,102000,102000,113000]){
    const game=await ok(send(ride,{...lap,result:{...lap.result,timeMs}},first));
    expect(game.bests).toEqual([{...lap.result,timeMs:timeMs===105000?timeMs:102000}]);
    expect(game.trails).toBe(1);
  }
  expect(await ok(send(ride,{...loadGame,mountain:"saddleback-mountain-me"},first)))
    .toMatchObject({bests:[],outfit,trails:1});
  expect(await ok(send(board,{action:"entries"},first))).toEqual([]);
  const track = Array.from({ length: 101 }, (_, i) =>
    [Date.UTC(2025, 0, 2, 16, 0, i), 44 + i * 11 / 111195, -71.7, 1100 - 2 * i]);
  const upload = { action: "import", recording: { sport: "ski", tracks: [track], share: false } };
  const pending = send(board, upload, first);
  // Pause after session verification, before the server writes any scores.
  await Promise.race([sending, pending.then(r => { throw Error("Upload rejected before storage: " + r.status); })]);
  let second;
  try {
    await ok(send(account, { action: "logout", binding: first.binding }, first));
    second = await join("RidgeTwo", randomBytes(24).toString("hex"));
    expect(second.id).not.toEqual(first.id);
    expect((await send(board, upload, first)).status).toBe(401);
    expect((await send(board, upload, { ...first, cookie: second.cookie })).status).toBe(412);
    expect((await send(keyForDraft, { member: first.id }, second)).status).toBe(403);
    expect((await send(ride,lap,{...second,id:first.id})).status).toBe(412);
    expect((await send(ride,gear,{...first,cookie:second.cookie})).status).toBe(412);
    expect(await ok(send(ride,loadGame,second))).toMatchObject({member:second.id,outfit:null,bests:[],trails:0});
    expect(requests).toHaveLength(1);
    expect(JSON.stringify(requests[0])).not.toMatch(/"tracks"|"latitude"|"longitude"|-71\.7/);
  } finally {
    release();
  }
  const receipt = await ok(pending);
  const entries = user => ok(send(board, { action: "entries" }, user));
  expect(await entries(second)).toEqual([]);
  expect((await ok(send(board, { action: "board" }, second))).mine.totals.all.runs).toBe(0);
  await ok(send(account, { action: "logout", binding: second.binding }, second));
  const back = { ...await auth("login", ...credentials), id: first.id };
  expect(await ok(send(ride,loadGame,back))).toMatchObject({outfit,revision:1,bests:[lap.result]});
  expect(await ok(send(keyForDraft, { member: first.id }, back))).toEqual(initialKey);
  expect(await ok(send(board, upload, back))).toEqual(receipt);
  expect(await entries(back)).toMatchObject([{ id: receipt.id, shared: false, run_count: 1, vertical_down_m: 200 }]);
  const standings = await ok(send(board, { action: "board" }, back));
  expect(standings.players.map(player => player.id)).toEqual([first.id]);
  expect(standings.mine.totals.all).toMatchObject({ runs: 1, descent: 200 });
  blobs.clear();
  await db.exec("reset role");
}, 20000);
