import "server-only";
import { createHmac } from "node:crypto";
import { InputError, readInput } from "@/lib/readJson.server";
import { get } from "@vercel/blob";
import type { NextRequest } from "next/server";
import type { Operation } from "@/lib/crew/contracts";
import type { Resource } from "@/lib/crew/league";
import { id, instant } from "@/lib/crew/models";
import { maxRecordingBytes } from "@/lib/crew/telemetry";
import { leagueService } from "@/lib/crew/service";
import { CrewError, postgrestDatabase, type CrewDatabase } from "@/lib/crew/database";
import { sessionCookie, verifyPrincipal } from "@/lib/crew/identity";
import { crewRepository } from "@/lib/crew/repository";

export const headers = { "Cache-Control": "private, no-store", Vary: "Cookie, Origin" };

// Even reads are POST-only: no coordinates, export filters or identity in URLs.
// Authenticate anew on every request, including each private export page.
export async function memberRequest(request: NextRequest, operation: Operation | Resource | "draft-key" | "ride") {
  try {
    const production = process.env.VERCEL_ENV === "production";
    const scheme = production ? "https:" : request.nextUrl.protocol;
    const host = request.headers.get("host");
    if (
      !host ||
      request.headers.get("origin") !== scheme + "//" + host ||
      request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json"
    )
      throw new CrewError(403);

    const token = request.cookies.get(sessionCookie(production))?.value;
    if (!token) throw new CrewError(401);
    // GPX import is bounded separately. Every other route retains the original limit.
    const body = await readInput(request, operation === "leaderboards" ? maxRecordingBytes : operation === "ride" ? 2048 : 256 * 1024);
    const principal = await verifyPrincipal(token, {
      production,
      accountSecret: process.env.NOREAST_ACCOUNT_SECRET ?? "",
      async readMember(path) {
        if (!process.env.BLOB_READ_WRITE_TOKEN) throw new CrewError(503);
        const row = await get(path, {
          access: "private",
          useCache: false,
          abortSignal: AbortSignal.timeout(7500),
        });
        if (!row) return null;
        if (row.statusCode !== 200) throw new CrewError(503);
        return new Response(row.stream).json();
      },
    });
    if (!principal) throw new CrewError(401);
    // The browser cookie is shared by tabs. A screen opened as A may still
    // have unsent work after B signs in. Never apply it to B's session.
    if (request.headers.get("X-NE-Account") !== principal.binding)
      return Response.json({ error: "Your signed-in profile changed." }, { status: 412, headers });
    const { subject } = principal;

    const db = postgrestDatabase({
      baseUrl: process.env.NOREAST_CREW_REST_URL,
      token: process.env.NOREAST_CREW_GATEWAY_JWT,
      publishableKey: process.env.NOREAST_CREW_PUBLISHABLE_KEY,
    });
    if (operation === "ride") {
      const { rideService } = await import("@/lib/crew/ride.server");
      const result = await rideService(db, subject, body, request.headers.get("X-NE-Profile"));
      return Response.json(result, { headers });
    }
    if (operation === "draft-key") {
      const mine = await crewRepository(db, subject).execute("me", {});
      if (!body || typeof body !== "object" || !("member" in body) || body.member !== mine.member_id)
        throw new CrewError(403);
      // Stable only across sessions of this enrollment. The local database
      // holds ciphertext. Neither it nor its keys enter the shared feed.
      const key = createHmac("sha256", process.env.NOREAST_ACCOUNT_SECRET!)
        .update("ski-draft:v1:" + subject + ":" + mine.member_id).digest("base64");
      return Response.json({ key }, { headers });
    }
    if (operation === "profiles" || operation === "leaderboards" || operation === "conditions") {
      // The immutable owner slot is taken only from a freshly verified cookie.
      // Only a precondition. A tab may still hold a file or a draft for an
      // enrollment that was deleted and recreated under the same account.
      const guarded: CrewDatabase = {
        request(actor, op, data) {
          if (op !== "league-profile" && op !== "league-import") return db.request(actor, op, data);
          const expected = request.headers.get("X-NE-Profile");
          const creating = op === "league-profile" && expected === "new";
          if (!creating && !id.safeParse(expected).success) throw new CrewError(412);
          const check = { ...data as object, expected_actor: expected };
          if (op !== "league-profile" || creating) return db.request(actor, op, check);
          // Preserve Postgres microseconds. Updating a photo or name from a
          // second device must not silently overwrite a more recent edit.
          const version = instant.safeParse(request.headers.get("X-NE-Revision"));
          if (!version.success) throw new CrewError(412);
          return db.request(actor, op, { ...check, expected_updated: version.data });
        },
      };
      const service = leagueService(guarded, subject, token.startsWith("0."));
      const result = await service[operation](body);
      return Response.json(result, { headers });
    }
    const repo = crewRepository(db, subject);
    // The repository validates untrusted JSON against the exact operation.
    const result = await repo.dispatch(operation, body);
    return Response.json(result, { headers });
  } catch (error) {
    const status = error instanceof CrewError || error instanceof InputError ? error.status : 503;
    return Response.json(
      { error: status === 401 ? "Sign in to use Crew." : "Crew request unavailable." },
      { status, headers },
    );
  }
}
