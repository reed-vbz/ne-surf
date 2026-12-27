import { createHmac } from "node:crypto";

// Only the designated friend's existing invitation has an alias. Derive
// it server-side so neither form of the credential is stored in the app.
export const shortInviteSlot = "10";

export function shortInvite(signedInvite: string) {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = createHmac("sha256", signedInvite).update("noreaster:short-invite:v1").digest();
  return Array.from(bytes.subarray(0, 10), (b) => alphabet[b & 31]).join("");
}
