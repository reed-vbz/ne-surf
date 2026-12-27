// Use only test-local PostgreSQL binaries. The deployed app needs no SQL dependencies.
import { resolve } from "node:path";
import { startVitest } from "vitest/node";

if (!process.argv[2]) throw new Error("Pass the isolated dependency directory described in supabase/README.md");
const tests = await startVitest("test", ["supabase/tests/database.test.mjs"], {
  watch: false,
  run: true,
  include: ["supabase/tests/database.test.mjs"],
  env: { CREW_TEST_MODULES: resolve(process.argv[2]) },
});
if (!tests.state.getFiles().length || tests.state.getCountOfFailedTests()) process.exitCode = 1;
