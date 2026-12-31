import "server-only";
import { z } from "zod";
import { CrewError, type CrewDatabase } from "./database";
import type { VerifiedSubject } from "./identity";
import { id, place } from "./models";
import { gateCount, medalCount, type RiderProfile } from "./rider";
import catalog from "./ride-trails.json";

// This file only enters the Ride route's server bundle. Keys and lengths
// come from the same local atlas as the simulation. Allow every mapped
// section, including disconnected pieces and explicitly labelled practice.
const routes: Record<string, Record<string, number>> = catalog;
const mountain = place.refine((k) => Object.hasOwn(routes, k));
const int = (max: number) => z.int().min(0).max(max);
const sport = z.enum(["ski", "board"]);
const outfit = z.strictObject({
  sport,
  stance: z.enum(["regular", "goofy"]),
  shell: int(7),
  pants: int(5),
  helmet: int(5),
  lens: int(4),
});
const result = z
  .strictObject({
    course: z.string().regex(/^[a-z0-9]{1,8}$/),
    sport,
    mode: z.enum(["explore", "gates"]),
    gates: int(90),
    hits: int(90),
    points: int(316 * 90),
    medals: int(3),
    timeMs: z.int().min(1).max(86400000),
  })
  .refine(
    (b) =>
      b.hits <= b.gates &&
      b.medals === medalCount(b.hits, b.gates) &&
      b.points >= 100 * b.hits &&
      b.points <= 316 * b.hits &&
      (b.mode === "gates") === b.gates > 0,
  );
const request = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("load"), mountain }),
  z.strictObject({ action: z.literal("equip"), mountain, revision: int(2147483647), outfit }),
  z.strictObject({ action: z.literal("finish"), mountain, result }),
]);
const profile = z.strictObject({
  member: id,
  name: z.string(),
  revision: int(2147483647),
  outfit: outfit.nullable(),
  trails: int(2147483647),
  bests: z.array(result).max(2048),
});

// Only personal high scores. These client simulations cannot qualify as a
// recording, unlock a real-world medal, or contribute to the Crew standings.
export async function rideService(
  db: CrewDatabase,
  subject: VerifiedSubject,
  body: unknown,
  expected: string | null,
): Promise<RiderProfile> {
  const parsed = request.safeParse(body);
  if (!parsed.success) throw new CrewError(400);
  const { action, ...data } = parsed.data;
  if (action !== "load" && !id.safeParse(expected).success) throw new CrewError(412);
  if ("result" in data) {
    const b = data.result,
      lines = routes[data.mountain];
    if (!Object.hasOwn(lines, b.course)) throw new CrewError(400);
    const distance = lines[b.course];
    if (
      b.timeMs < Math.floor((1000 * distance) / 26) ||
      (b.mode === "gates" && b.gates !== gateCount(distance))
    )
      throw new CrewError(400);
  }
  const row = await db.request(
    subject,
    `ride-${action}`,
    action === "load" ? data : { ...data, expected_actor: expected },
  );
  const checked = profile.safeParse(row);
  if (!checked.success) throw new CrewError(503);
  if (action !== "load" && checked.data.member !== expected) throw new CrewError(412);
  return checked.data;
}
