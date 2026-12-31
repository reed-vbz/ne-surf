import { z } from "zod";
import { photoLength } from "./photo";

// Wire format is also the repository contract. All distances/elevations are
// metres, speeds m/s, snow centimetres, and all instants have an offset.
export const id = z.uuid();
export const instant = z.iso.datetime({ offset: true });
export const sport = z.enum(["ski", "snowboard", "touring", "surf"]);
export const place = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,119}$/);
export const coordinate = z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)]);
export const audience = z.enum(["private", "friends", "crew"]);
const scope = { visibility: audience, crew_id: id.nullable() };
const consent = { status: z.enum(["pending", "accepted"]), accepted_at: instant.nullable() };
const metres = z.number().nonnegative();
const count = z.int().nonnegative();

export const thumbnail = z.string().length(photoLength).regex(/^[A-Za-z0-9+/]+$/).nullable();
export const profile = z.object({
  avatar_rgb: thumbnail,
  member_id: id, display_name: z.string(), avatar_path: z.string().nullable(), bio: z.string(),
  home_mountain_id: place.nullable(), home_spot_id: place.nullable(), sports: z.array(sport),
  ...scope, visibility: audience.or(z.literal("roster")), live_location: z.literal(false), updated_at: instant,
});
export const friendship = z.object({
  member_low: id, member_high: id, requested_by: id, requested_at: instant, ...consent,
});
export const crew = z.object({ id, name: z.string(), owner_id: id, created_at: instant });
export const membership = z.object({ crew_id: id, member_id: id, invited_at: instant, ...consent });
export const participant = z.object({ activity_id: id, owner_id: id, member_id: id, ...consent });
export const report = z.object({
  id, author_id: id, mountain_id: place, canonical_place_id: place, trail_ref: z.string().nullable(),
  elevation_band: z.enum(["summit", "mid", "base", "other"]), surface: z.string(),
  snow_cm: metres.nullable(), visibility_m: count.nullable(), note: z.string(),
  observed_at: instant, expires_at: instant, ...scope, visibility: audience.or(z.literal("roster")),
});
export const activity = z.object({
  id, member_id: id, sport, place_id: place.nullable(), canonical_place_id: place.nullable(),
  started_at: instant, ended_at: instant.nullable(), timezone: z.string(), local_date: z.iso.date(),
  source: z.enum(["manual", "recorded", "import"]), state: z.enum(["recording", "finalized"]),
  ...scope, leaderboard_opt_in: z.boolean(),
});
export const chunk = z.object({
  activity_id: id, sequence: count, sample_count: count, started_at: instant, ended_at: instant,
  checksum: z.string().regex(/^[0-9a-f]{64}$/),
});
export const pin = z.object({
  id, owner_id: id, place_id: place.nullable(), collection_id: id.nullable(), location: coordinate,
  category: z.string(), note: z.string(), created_at: instant, ...scope,
});
export const route = z.object({
  id, owner_id: id, place_id: place.nullable(), name: z.string(), points: z.array(coordinate),
  distance_m: metres, ascent_m: metres.nullable(), descent_m: metres.nullable(),
  revision: z.int().positive(), created_at: instant, ...scope,
});
export const standing = z.object({
  member_id: id, runs: count, distance_m: metres, vertical_down_m: metres,
  moving_seconds: count, days: count,
});
export const exportSections = [
  "profiles", "friendships", "blocks", "crews", "crew_members", "activities", "activity_metrics",
  "activity_participants", "run_segments", "track_chunks", "track_geometries", "collections",
  "pins", "routes", "route_points", "condition_reports", "daily_activity_totals", "heatmap_cells", "season_stakes",
  "ride_profiles", "ride_bests",
] as const;
export const exportPage = z.object({
  section: z.enum(exportSections), items: z.array(z.record(z.string(), z.unknown())).max(25), next: z.string().nullable(),
});

export type Profile = z.infer<typeof profile>;
export type Friendship = z.infer<typeof friendship>;
export type ConditionReport = z.infer<typeof report>;
export type Activity = z.infer<typeof activity>;
export type TrackChunk = z.infer<typeof chunk>;
export type Pin = z.infer<typeof pin>;
export type Route = z.infer<typeof route>;
export type ExportPage = z.infer<typeof exportPage>;
