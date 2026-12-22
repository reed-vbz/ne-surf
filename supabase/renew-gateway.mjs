// Operator-only. This never changes Supabase project settings, signing keys or Vercel.
import { spawnSync } from "node:child_process";
import { createPrivateKey, randomBytes, sign } from "node:crypto";
import { itemName, readItem } from "./keychain.mjs";
import { crewIssuer, crewProject, crewRestUrl } from "../lib/crew/project.mjs";

const action = process.argv[2];
if (process.platform !== "darwin" || process.env.VERCEL || process.env.VERCEL_ENV ||
    process.env.NODE_ENV === "production" || process.argv.length !== 3 || !["--check", "--save"].includes(action)) {
  throw new Error("Run the standalone Mac operator command with --check or --save.");
}

async function issue() {
  const key = readItem("publishable");
  const jwk = JSON.parse(Buffer.from(readItem("issuer"), "base64url").toString());
  if (!/^sb_publishable_[\w-]+$/.test(key) || jwk.alg !== "ES256" || jwk.kty !== "EC" ||
      jwk.crv !== "P-256" || !jwk.kid || !jwk.d) throw new Error();
  const now = Math.floor(Date.now() / 1000);
  const exp = now + (action === "--check" ? 120 : 90 * 86400);
  const encode = data => Buffer.from(JSON.stringify(data)).toString("base64url");
  const body = encode({ alg: "ES256", typ: "JWT", kid: jwk.kid }) + "." + encode({
    iss: crewIssuer, ref: crewProject, role: "ne_crew_gateway", iat: now, exp,
  });
  const signature = sign("sha256", Buffer.from(body), {
    key: createPrivateKey({ key: jwk, format: "jwk" }), dsaEncoding: "ieee-p1363",
  });
  const token = body + "." + signature.toString("base64url");
  // A nonexistent account returns the authenticated gateway's own error. This is read-only.
  const res = await fetch(crewRestUrl + "/rpc/request", {
    method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(12000),
    headers: { apikey: key, Authorization: "Bearer " + token, "Content-Type": "application/json",
      "Content-Profile": "crew_api", "Accept-Profile": "crew_api" },
    body: JSON.stringify({ p_subject: randomBytes(32).toString("hex"), p_op: "me", p_data: {} }),
  });
  if (res.status !== 404 || (await res.json()).code !== "PT404") throw new Error();
  return { token, exp };
}

const issued = await issue().catch(() => {
  throw new Error("Crew credential validation failed. No Keychain changes were attempted.");
});
if (action === "--save") {
  // Use stdin, never argv or a file. Capture and discard all security tool output.
  const input = "add-generic-password -U -a noreaster-crew -s " + itemName("gateway") + " -w " + issued.token + "\n";
  const result = spawnSync("/usr/bin/security", ["-i"], { input, encoding: "utf8", timeout: 15000 });
  if (result.status !== 0 || readItem("gateway") !== issued.token) throw new Error("Check Crew Keychain storage.");
  console.log("Local Crew token verified and saved. Expires " + new Date(issued.exp * 1000).toISOString());
} else {
  console.log("Supabase accepted the two-minute test credential. Keychain was left unchanged.");
}
