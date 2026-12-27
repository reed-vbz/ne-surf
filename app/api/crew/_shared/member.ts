import "server-only";
import { get } from "@vercel/blob";
import type { NextRequest } from "next/server";
import type { Operation } from "@/lib/crew/contracts";
import type { Resource } from "@/lib/crew/league";
import { leagueService } from "@/lib/crew/service";
import { CrewError, postgrestDatabase } from "@/lib/crew/database";
import { sessionCookie, verifySession } from "@/lib/crew/identity";
import { crewRepository } from "@/lib/crew/repository";

export const headers = { "Cache-Control": "private, no-store", Vary: "Cookie, Origin" };

async function readInput(request: NextRequest, maxBytes: number): Promise<unknown> {
  if (Number(request.headers.get("content-length")) > maxBytes) throw new CrewError(413);
  const reader = request.body?.getReader();
  if (!reader) throw new CrewError(400);
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0,
    text = "";
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new CrewError(413);
      }
      text += decoder.decode(part.value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } catch (error) {
    if (error instanceof CrewError) throw error;
    throw new CrewError(400);
  } finally {
    reader.releaseLock();
  }
}

// Even reads are POST-only: no coordinates, export filters or identity in URLs.
// Authenticate anew on every request, including each private export page.
export async function memberRequest(request: NextRequest, operation: Operation | Resource) {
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
    const body = await readInput(request, operation === "leaderboards" ? 3 * 1024 * 1024 : 256 * 1024);
    const subject = await verifySession(token, {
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
    if (!subject) throw new CrewError(401);

    const db = postgrestDatabase({
      baseUrl: process.env.NOREAST_CREW_REST_URL,
      token: process.env.NOREAST_CREW_GATEWAY_JWT,
      publishableKey: process.env.NOREAST_CREW_PUBLISHABLE_KEY,
    });
    if (operation === "profiles" || operation === "leaderboards" || operation === "conditions") {
      // The immutable owner slot is taken only from a freshly verified cookie.
      const service = leagueService(db, subject, token.startsWith("0."));
      const result = await service[operation](body);
      return Response.json(result, { headers });
    }
    const repo = crewRepository(db, subject);
    // The repository validates untrusted JSON against the exact operation.
    const result = await repo.dispatch(operation, body);
    return Response.json(result, { headers });
  } catch (error) {
    const status = error instanceof CrewError ? error.status : 503;
    return Response.json(
      { error: status === 401 ? "Sign in to use Crew." : "Crew request unavailable." },
      { status, headers },
    );
  }
}
