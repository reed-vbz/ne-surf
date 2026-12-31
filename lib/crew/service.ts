import "server-only";
import { z } from "zod";
import type { VerifiedSubject } from "./identity";
import { CrewError, type CrewDatabase } from "./database";
import { mountain, saveProfile } from "./contracts";
import { id, instant, place, profile, report, sport, thumbnail } from "./models";
import { BADGES, localDay, score, seasonOf } from "./competition";
import { SIGHT, SURFACES, WINDS, type Answer, type Resource, type Standings } from "./league";
import { evaluateRecording, maxSamples } from "./telemetry";

// Internal SQL operation names are intentionally outside the dynamic API's
// operation whitelist. Browser input can never stand in for a computed result.
export type LeagueOperation =
  | "league-snapshot"
  | "league-photo"
  | "league-profile"
  | "league-entries"
  | "league-splits"
  | "league-stakes"
  | "league-choice"
  | "league-import"
  | "league-reports"
  | "league-checkin";

const ok = z.object({ ok: z.literal(true) });
const n = z.number().nonnegative();
const count = z.int().nonnegative();
const text = (limit: number) =>
  z
    .string()
    .trim()
    .max(limit)
    .refine((value) => !value.includes("\0"));
const title = z
  .string()
  .refine((value) => BADGES.some((b) => b.id === value))
  .nullable();
const myProfile = profile.extend({ off_board: z.boolean(), equipped: title });
const photo = z.object({ photo: thumbnail });
const profiles = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("read") }),
  z.strictObject({ action: z.literal("photo"), id }),
  z.strictObject({
    action: z.literal("save"),
    profile: z.strictObject({
      display_name: saveProfile.shape.display_name,
      sports: saveProfile.shape.sports,
      bio: saveProfile.shape.bio,
      avatar_rgb: saveProfile.shape.avatar_rgb,
      home_mountain_id: saveProfile.shape.home_mountain_id,
      home_spot_id: saveProfile.shape.home_spot_id,
      share: z.boolean(),
      off_board: z.boolean(),
      equipped: title,
    }),
  }),
]);
const snapshot = z.object({
  now: instant,
  self: id,
  stakes: text(140),
  profiles: z.array(
    z.object({
      id,
      name: z.string(),
      sports: z.array(sport),
      photo: z.boolean(),
      title,
      shared: z.boolean(),
      competing: z.boolean(),
      mountain: place.nullable(),
      spot: place.nullable(),
    }),
  ),
  days: z.array(
    z.object({
      member_id: id,
      day: z.iso.date(),
      personal: z.boolean(),
      descent: n,
      speed: n.max(45),
      runs: count,
      uphill: n,
      dawn: z.boolean(),
      sessions: count,
      waves: count,
      water: count,
    }),
  ),
});
const entries = z
  .array(
    z.object({
      id,
      sport,
      started_at: instant,
      ended_at: instant,
      distance_m: n.nullable(),
      max_speed_mps: n.max(45).nullable(),
      peak_elevation_m: z.number().min(-500).max(9000).nullable(),
      shared: z.boolean(),
      quality: z.enum(["validated", "rejected", "unverified"]),
      vertical_down_m: n.nullable(),
      vertical_up_m: n.nullable(),
      run_count: count.nullable(),
      waves: count.nullable(),
      moving_seconds: count.nullable(),
    }),
  )
  .max(25);
const splits = z.array(z.object({
  kind: z.enum(["downhill", "uphill"]),
  started_at: instant, seconds: z.int().nonnegative(),
  vertical_m: n, distance_m: n, verified_mps: n.max(45).nullable(),
})).max(500);
const fix = z.tuple([z.int(), z.number(), z.number(), z.number().nullable(), z.number().optional()]);
const importData = z.strictObject({
  sport,
  share: z.boolean(),
  humanPowered: z.boolean().optional(),
  tracks: z.array(z.array(fix).min(1).max(maxSamples)).min(1).max(250),
});
const boards = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("board") }),
  z.strictObject({ action: z.literal("splits"), id }),
  z.strictObject({ action: z.literal("import"), recording: importData }),
  z.strictObject({ action: z.literal("choice"), id, share: z.boolean() }),
  z
    .strictObject({ action: z.literal("entries"), before: instant.optional(), id: id.optional() })
    .refine((p) => !!p.before === !!p.id),
  z.strictObject({ action: z.literal("stakes"), season: z.int(), banner: text(140), previous: text(140) }),
]);
const observation = z.strictObject({
  mountain,
  area: text(80).pipe(z.string().min(1)).nullable(),
  band: report.shape.elevation_band,
  trail: text(120).pipe(z.string().min(1)).nullable(),
  surface: z.enum(SURFACES),
  cm: n.max(2000).nullable(),
  wind: z.enum(WINDS).nullable(),
  sight: z.enum(SIGHT).nullable(),
  lift: count.max(240).nullable(),
  note: text(500),
});
const reports = z
  .array(observation.extend({ id, author_id: id, observed_at: instant, expires_at: instant }))
  .max(100);
const conditions = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("recent"), mountain: mountain.optional() }),
  z.strictObject({ action: z.literal("post"), key: id, report: observation }),
]);
function parse<T extends z.ZodType>(schema: T, raw: unknown, status: 400 | 503 = 400): z.output<T> {
  const r = schema.safeParse(raw);
  if (!r.success) throw new CrewError(status);
  return r.data;
}

export function buildBoard(raw: unknown, editable: boolean): Standings {
  const { now, self, profiles, days, stakes } = parse(snapshot, raw, 503);
  const today = localDay(now);
  const personal = days.filter((d) => d.personal && d.member_id === self && d.day <= today);
  const mine = { ...score(personal, today), bestDayM: personal.reduce((m, d) => Math.max(m, d.descent), 0) };
  const players = profiles
    .filter((m) => m.shared || m.id === self)
    .map((m) => {
      // Even when viewing my own row, a private activity cannot affect a
      // comparison, public title, unlocked badge feed or crown.
      const results = score(m.competing ? days.filter((d) => !d.personal && d.member_id === m.id) : [], today);
      return { ...m, ...results, title: results.badges.some((b) => b.id === m.title) ? m.title : null };
    });
  return {
    now,
    self,
    mine,
    players,
    stakes,
    editable,
    season: seasonOf(today),
    shared: profiles.some((p) => p.id === self && p.shared),
  };
}

async function recordingKey(sport: string, start: string, end: string) {
  // Deterministic member-scoped replay key. No coordinate or filename hash.
  const bytes = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode([sport, start, end].join("|"))),
  );
  bytes[6] = (bytes[6] & 15) | 80;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes.slice(0, 16), (b) => b.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}

export function leagueService(db: CrewDatabase, subject: VerifiedSubject, owner: boolean) {
  const personal = subject.startsWith("p:");
  const call = async <T extends z.ZodType>(op: LeagueOperation | "profile", data: unknown, schema: T) =>
    parse(schema, await db.request(subject, op, data), 503);
  async function current() {
    return buildBoard(await db.request(subject, "league-snapshot", {}), owner);
  }
  return {
    async profiles(body: unknown): Promise<Answer<"profiles">> {
      const input = parse(profiles, body);
      if (input.action === "photo") return call("league-photo", { id: input.id }, photo);
      if (input.action === "read") {
        try {
          return await call("profile", {}, myProfile);
        } catch (err) {
          if (err instanceof CrewError && err.status === 404) return null;
          throw err;
        }
      }
      const details = input.profile;
      if (personal && (details.share || !details.off_board)) throw new CrewError(403);
      if (details.equipped) {
        const results = await current();
        if (!results.mine.badges.some((b) => b.id === details.equipped)) throw new CrewError(403);
      }
      // The profile upsert and first enrollment are one database transaction.
      return call("league-profile", details, myProfile);
    },
    async leaderboards(body: unknown): Promise<Answer<"leaderboards">> {
      const input = parse(boards, body);
      if (personal && (input.action === "choice" || input.action === "stakes" ||
        (input.action === "import" && input.recording.share))) throw new CrewError(403);
      switch (input.action) {
        case "board":
          return current();
        case "stakes":
          if (!owner) throw new CrewError(403);
          return call("league-stakes", input, ok);
        case "choice":
          return call("league-choice", input, ok);
        case "splits":
          return call("league-splits", { id: input.id }, splits);
        case "entries":
          return call("league-entries", input, entries);
        case "import": {
          const result = evaluateRecording(input.recording, Date.now());
          if (!result) throw new CrewError(400);
          const key = await recordingKey(result.sport, result.start, result.end);
          return call("league-import", { ...result, key }, z.object({ id }));
        }
      }
    },
    async conditions(body: unknown): Promise<Answer<"conditions">> {
      if (personal) throw new CrewError(403);
      const input = parse(conditions, body);
      if (input.action === "post") return call("league-checkin", { ...input.report, key: input.key }, ok);
      return call("league-reports", input, reports);
    },
  } satisfies Record<Resource, (input: unknown) => Promise<unknown>>;
}
