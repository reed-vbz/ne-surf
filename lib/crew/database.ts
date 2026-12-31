import "server-only";
import { crewIssuer, crewProject, crewRestUrl } from "./project.mjs";
import type { Operation } from "./contracts";
import type { LeagueOperation } from "./service";
import type { RideOperation } from "./rider";
import type { VerifiedSubject } from "./identity";

export interface CrewDatabase {
  request(subject: VerifiedSubject, operation: Operation | LeagueOperation | RideOperation, data: unknown): Promise<unknown>;
}

export class CrewError extends Error {
  constructor(readonly status: 400 | 401 | 403 | 404 | 409 | 412 | 413 | 503) {
    super("Crew request failed");
  }
}

// Both transports make exactly one call. Postgres verifies access, resolves
// the member, and sets transaction-local context inside this function.
function databaseError(code: unknown): CrewError {
  switch (code) {
    case "PT400": case "22023": case "22007": case "23514": return new CrewError(400);
    case "PT403": return new CrewError(403);
    case "PT404": case "42501": case "23503": return new CrewError(404);
    case "PT412": return new CrewError(412);
    case "PT409": case "23505": return new CrewError(409);
    default: return new CrewError(503);
  }
}

export interface QueryExecutor {
  query(statement: string, values: string[]): Promise<{ rows: { result: unknown }[] }>;
}

/** For a separately provided server pool with only ne_crew_gateway privileges.
 * No pg driver is bundled into the web app. */
export function postgresDatabase(pool: QueryExecutor): CrewDatabase {
  return {
    async request(subject, operation, data) {
      try {
        const result = await pool.query(
          operation.startsWith("ride-")
            ? "select crew_api.ride($1::text,$2::text,$3::jsonb) as result"
            : "select crew_api.request($1::text,$2::text,$3::jsonb) as result",
          [subject, operation, JSON.stringify(data)],
        );
        if (result.rows.length !== 1) throw new CrewError(503);
        return result.rows[0].result;
      } catch (e) {
        throw databaseError(e && typeof e === "object" && "code" in e ? e.code : null);
      }
    },
  };
}

export interface GatewayConfig {
  baseUrl?: string;
  token?: string;
  publishableKey?: string;
}

/** Only accept a restricted gateway token. PostgREST is the signature
 * verifier. This local check also prevents sending an admin credential. */
function gateway(config: GatewayConfig) {
  try {
    const { token, publishableKey } = config;
    if (config.baseUrl !== crewRestUrl && config.baseUrl !== crewRestUrl + "/") throw new Error();
    if (!token || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) throw new Error();
    const claims = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
    if (claims.ref !== crewProject || claims.iss !== crewIssuer || claims.role !== "ne_crew_gateway" ||
        !Number.isSafeInteger(claims.exp) || claims.exp * 1000 <= Date.now())
      throw new Error();
    if (!publishableKey || !/^sb_publishable_[\w-]+$/.test(publishableKey)) throw new Error();
    return { url: new URL(crewRestUrl + "/rpc/request"), token, publishableKey };
  } catch {
    throw new CrewError(503);
  }
}

export function postgrestDatabase(config: GatewayConfig, send: typeof fetch = fetch): CrewDatabase {
  return {
    async request(subject, operation, data) {
      const { url, token, publishableKey } = gateway(config);
      const endpoint = operation.startsWith("ride-") ? new URL("ride",url) : url;
      const response = await send(endpoint, {
        method: "POST", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(12000),
        headers: {
          Authorization: "Bearer " + token, "Content-Type": "application/json",
          "Content-Profile": "crew_api", "Accept-Profile": "crew_api",
          ...(publishableKey ? { apikey: publishableKey } : {}),
        },
        body: JSON.stringify({ p_subject: subject, p_op: operation, p_data: data }),
      });
      const value = await response.json();
      if (!response.ok) throw databaseError(value?.code);
      return value;
    },
  };
}
