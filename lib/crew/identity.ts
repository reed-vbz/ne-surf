import "server-only";
import { z } from "zod";
import { bindingMessage, sessionFormat } from "../memberSlot";

// A single, uncached, read-only member lookup. Project only the fields needed
// for authentication. Never put the password digest, salt or token in Postgres.
const memberRecord = z.object({
  slot: z.string(),
  salt: z.string().regex(/^[0-9a-f]{32}$/),
  sessions: z.array(z.object({
    hash: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    until: z.number().int().positive(),
  })).max(8),
});

export interface SessionSource {
  production: boolean;
  accountSecret: string;
  readMember(path: string): Promise<unknown | null>;
}

export const sessionCookie = (production: boolean) => production ? "__Host-ne-session" : "ne-session";
const utf8 = new TextEncoder();
declare const verified: unique symbol;
export type VerifiedSubject = string & { readonly [verified]: true };

/** Mirror the Blob contract in app/api/account/route.ts. Feature
 * enrollment is separate. A failed lookup cannot provision a Crew member. */
export async function verifyPrincipal(token: string | undefined, source: SessionSource) {
  const match = token && sessionFormat.exec(token);
  if (!token || !match) return null;
  if (source.accountSecret.length < 43) throw new Error("Member verification unavailable");

  const slot = match[1];
  const key = await crypto.subtle.importKey("raw", utf8.encode(source.accountSecret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
  const sign = async (text: string) => Buffer.from(await crypto.subtle.sign("HMAC", key, utf8.encode(text)));
  const namespace = source.production ? "v1/" : "testing/" + (await sign("local")).toString("base64url").slice(0, 24) + "/";
  const row = await source.readMember(namespace + "member-" + slot + ".json");
  if (!row) return null;
  const member = memberRecord.safeParse(row);
  if (!member.success || member.data.slot !== slot) return null;

  const message = utf8.encode("session:" + token);
  for (const session of member.data.sessions) {
    if (session.until <= Date.now()) continue;
    const signature = Buffer.from(session.hash, "base64url");
    if (signature.toString("base64url") !== session.hash) continue;
    if (await crypto.subtle.verify("HMAC", key, signature, message)) {
      // Registration-specific salt handles an expired/reused test invitation.
      // Login names and rotating sessions are deliberately not identity keys.
      const subject = await sign(`crew:member:v1:${namespace}:${slot}:${member.data.salt}`);
      const context = {
        personal: slot.startsWith("p"),
        binding: (await sign(bindingMessage(slot, member.data.salt))).toString("base64url"),
      };
      // Older gateways accept 64 hex digits only. New signups must fail closed
      // on an old database, never enrolling an outsider in the friends' roster.
      const id = (context.personal ? "p:" : "") + subject.toString("hex");
      return { subject: id as VerifiedSubject, ...context };
    }
  }
  return null;
}

export async function verifySession(token: string | undefined, source: SessionSource): Promise<VerifiedSubject | null> {
  return (await verifyPrincipal(token, source))?.subject ?? null;
}
