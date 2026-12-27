// Mac only. Neither the database password nor the signing key is an app credential.
// The three runtime variables exist only for this process and its server/test workers.
import { spawn } from "node:child_process";
import { readItem } from "./keychain.mjs";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { crewIssuer, crewProject, crewRestUrl } from "../lib/crew/project.mjs";

const mode = process.argv[2];
if (!["verify", "dev"].includes(mode) || process.argv.length !== 3 || process.platform !== "darwin" ||
    process.env.VERCEL || process.env.VERCEL_ENV || process.env.NODE_ENV === "production") {
  throw new Error("Use node supabase/crew.mjs verify or dev from a local Mac outside Vercel.");
}
process.chdir(fileURLToPath(new URL("..", import.meta.url)));
if (Object.keys(process.env).some(k => k.startsWith("NOREAST_CREW_"))) {
  throw new Error("Use a fresh shell. Refusing to mix Keychain credentials and an existing Crew environment.");
}

const token = readItem("gateway");
const key = readItem("publishable");
const claims = (() => {
  try { return JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8")); }
  catch { return null; }
})();
if (claims?.ref !== crewProject || claims.iss !== crewIssuer || claims.role !== "ne_crew_gateway" ||
    !Number.isSafeInteger(claims.exp) || !/^sb_publishable_[\w-]+$/.test(key)) {
  throw new Error("Unexpected project or credential. Crew did not start.");
}
const remaining = claims.exp * 1000 - Date.now();
if (remaining < 300000) throw new Error("Renew the restricted Crew gateway token before connecting.");
if (remaining < 14 * 86400000) console.warn("Renew the Crew gateway token before " + new Date(claims.exp * 1000).toISOString());
process.env.NOREAST_CREW_REST_URL = crewRestUrl;
process.env.NOREAST_CREW_GATEWAY_JWT = token;
process.env.NOREAST_CREW_PUBLISHABLE_KEY = key;

if (mode === "verify") {
  // Never use a live Blob token or account signing secret for a test.
  process.env.NODE_ENV = "test";
  process.env.NOREAST_ACCOUNT_SECRET = randomBytes(48).toString("hex");
  process.env.BLOB_READ_WRITE_TOKEN = "synthetic-blob-only";
  process.env.CREW_TEST_TARGET = crewProject;
  const { startVitest } = await import("vitest/node");
  const include = ["supabase/tests/hosted.test.mjs"];
  const runner = await startVitest("test", include, {
    watch: false, run: true, include, testTimeout: 120000, hookTimeout: 60000,
  });
  if (runner.state.getFiles().length !== 1 || runner.state.getCountOfFailedTests()) process.exitCode = 1;
  await runner.close();
} else {
  // Keep credentials out of the weather/radar updater processes.
  const child = spawn(process.execPath, ["node_modules/next/dist/bin/next", "dev", "--hostname", "127.0.0.1"],
    { stdio: "inherit" });
  child.on("exit", code => { process.exitCode = code ?? 1; });
}
