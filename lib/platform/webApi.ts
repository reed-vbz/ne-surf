import { timeoutSignal } from "../abort";
import type { AccountAction, Platform } from "./contracts";

// Keep cookies and private writes confined to the web origin. Public forecast
// and radar data have their own versioned hosts in lib/cache.ts.
async function request(body?: AccountAction | { action: "check"; invite: string }): Promise<Record<string, unknown>> {
  const r = await fetch("/api/account", {
    method: body ? "POST" : "GET",
    cache: "no-store",
    credentials: "same-origin",
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    signal: timeoutSignal(25000),
    keepalive: true,
  });
  const data = await r.json();
  if (!r.ok || !data || typeof data !== "object") {
    throw new Error(typeof data?.error === "string" ? data.error : "Sync failed. Please try again.");
  }
  return data;
}

export const webApi: Pick<Platform, "account" | "checkInvite" | "buoys"> = {
  async account(action) {
    const { name, stars, revision, binding, personal } = await request(action);
    if (name === null && (!action || action.action === "logout")) return { name: null };
    if (action?.action === "logout" || typeof name !== "string" || !name
      || typeof personal !== "boolean" || typeof binding !== "string" || !/^[\w-]{43}$/.test(binding)
      || !Array.isArray(stars) || !stars.every(id => typeof id === "string")
      || typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0) {
      throw new Error("Couldn’t load your feed. Try again.");
    }
    return { name, stars, revision, binding, personal };
  },
  async checkInvite(invite) {
    const data = await request({ action: "check", invite });
    if (data.available !== true) throw new Error("Unable to check this invitation. Try again.");
  },
  async buoys() {
    const r = await fetch("/api/buoys", { cache: "no-cache" });
    if (!r.ok) throw new Error(String(r.status));
    return r.json();
  },
};
