import "server-only";
import { z } from "zod";
import catalog from "@/public/data/mountains.json";
import { SPOTS } from "@/lib/spots";
import * as m from "./models";

const mountains = new Map(catalog.mountains.filter(p => p.page).map(p => [p.id, p.tz]));
const breaks = new Set(SPOTS.map(p => p.id));
export const mountain = m.place.refine(p => mountains.has(p));
const spot = m.place.refine(p => breaks.has(p));
const catalogPlace = m.place.refine(p => mountains.has(p) || breaks.has(p));
const text = (max: number) => z.string().trim().min(1).max(max).refine(s => !s.includes("\0"));
const note = z.string().trim().max(500).refine(s => !s.includes("\0")).default("");
const empty = z.strictObject({});
const member = z.strictObject({ member_id: m.id });
const byId = z.strictObject({ id: m.id });
const byActivity = z.strictObject({ activity_id: m.id });
const group = z.strictObject({ crew_id: m.id });
const ok = z.object({ ok: z.literal(true) });
const sharing = { visibility: m.audience.default("private"), crew_id: m.id.optional() };
const paired = (v: { visibility: string; crew_id?: string }) => (v.visibility === "crew") === !!v.crew_id;
const ordered = (v: { started_at: string; ended_at?: string }) =>
  !v.ended_at || Date.parse(v.started_at) <= Date.parse(v.ended_at);

export const saveProfile = z.strictObject({
  avatar_rgb: m.thumbnail.optional(),
  display_name: text(60), bio: note.removeDefault().max(400).default(""),
  home_mountain_id: mountain.optional(), home_spot_id: spot.optional(),
  sports: z.array(m.sport).max(4).refine(s => new Set(s).size === s.length).default([]), ...sharing,
}).refine(paired);
export const saveReport = z.strictObject({
  mountain_id: mountain, trail_ref: text(120).optional(), elevation_band: m.report.shape.elevation_band,
  surface: text(60), snow_cm: z.number().min(0).max(2000).optional(),
  visibility_m: z.int().min(0).max(1000000).optional(), note, observed_at: m.instant, ...sharing,
}).refine(paired).refine(r => Date.parse(r.observed_at) <= Date.now());
export const saveActivity = z.strictObject({
  client_activity_id: m.id, sport: m.sport, place_id: catalogPlace.optional(),
  started_at: m.instant, ended_at: m.instant.optional(), source: m.activity.shape.source,
  timezone: text(64).refine(tz => {
    try { new Intl.DateTimeFormat("en", { timeZone: tz }); return true; }
    catch { return false; }
  }), ...sharing, leaderboard_opt_in: z.boolean().default(false),
}).refine(paired).refine(ordered).refine(a => !!a.ended_at || a.visibility === "private")
  .refine(a => !a.leaderboard_opt_in || (!!a.ended_at && a.visibility !== "private"))
  .refine(a => !a.place_id || (a.sport !== "surf" ? mountains.get(a.place_id) === a.timezone :
    breaks.has(a.place_id) && a.timezone === "America/New_York"));
export const finalizeActivity = byActivity.extend({
  ended_at: m.instant, ...sharing, leaderboard_opt_in: z.boolean().default(false),
}).refine(paired).refine(a => !a.leaderboard_opt_in || a.visibility !== "private");
export const saveChunk = m.chunk.strict().extend({
  sample_count: z.int().min(1).max(10000), sequence: z.int().min(0).max(2147483647),
}).refine(ordered);
export const savePin = z.strictObject({
  place_id: catalogPlace.optional(), collection_id: m.id.optional(), location: m.coordinate,
  category: text(40), note, ...sharing,
}).refine(paired);
export const saveRoute = z.strictObject({
  place_id: catalogPlace.optional(), name: text(100), points: z.array(m.coordinate).min(2).max(4096),
  ascent_m: z.number().nonnegative().optional(), descent_m: z.number().nonnegative().optional(), ...sharing,
}).refine(paired).refine(r => r.points.some(([x,y]) => x !== r.points[0][0] || y !== r.points[0][1]));
const board = z.strictObject({
  sport: m.sport, from: z.iso.date(), through: z.iso.date(), visibility: z.enum(["friends","crew"]),
  crew_id: m.id.optional(), place_id: catalogPlace.optional(),
}).refine(paired).refine(v => v.from <= v.through);
const page = z.strictObject({ section: z.enum(m.exportSections), after: text(200).optional() });
const deletion = member.extend({ confirm: z.literal("DELETE MY CREW DATA") });

// Closed operation set. Strict inputs prevent a client supplying owner IDs,
// canonical places, a storage path, a score, or approval on someone else's behalf.
export const commands = {
  enroll: [empty, member],
  me: [empty, member],
  profile: [member.partial(), m.profile],
  "save-profile": [saveProfile, m.profile],
  friends: [empty, z.array(m.friendship)],
  "request-friend": [member, m.friendship],
  "accept-friend": [member, m.friendship],
  "remove-friend": [member, ok],
  block: [member, ok],
  unblock: [member, ok],
  "create-crew": [z.strictObject({ name: text(60) }), m.crew],
  "invite-to-crew": [group.extend(member.shape), m.membership],
  "accept-crew": [group, m.membership],
  "leave-crew": [group.extend(member.partial().shape), ok],
  report: [saveReport, m.report],
  reports: [z.strictObject({ mountain_id: mountain }), z.array(m.report)],
  "save-activity": [saveActivity, m.activity.extend({ client_activity_id: m.id })],
  activity: [byActivity, m.activity],
  "finalize-activity": [finalizeActivity, m.activity],
  "save-chunk": [saveChunk, m.chunk],
  "invite-participant": [byActivity.extend(member.shape), m.participant],
  "accept-participant": [byActivity, m.participant],
  "remove-participant": [byActivity.extend(member.partial().shape), ok],
  "save-pin": [savePin, m.pin],
  pin: [byId, m.pin],
  "save-route": [saveRoute, m.route],
  route: [byId, m.route],
  leaderboard: [board, z.array(m.standing)],
  export: [page, m.exportPage],
  delete: [deletion, ok],
} as const;
export type Operation = keyof typeof commands;
export type Input<K extends Operation> = z.input<(typeof commands)[K][0]>;
export type Output<K extends Operation> = z.output<(typeof commands)[K][1]>;
export function isOperation(value: string): value is Operation {
  return Object.hasOwn(commands, value);
}
