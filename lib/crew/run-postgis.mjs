// Uses the same isolated PGlite / PostGIS install as supabase/tests/run.mjs.
// node lib/crew/run-postgis.mjs <directory containing test-only node_modules>
import { resolve } from "node:path";
import { startVitest } from "vitest/node";
if (!process.argv[2]) throw Error("Supply the isolated PostGIS test directory");
const file = "lib/crew/league.integration.test.mjs";
const suite = await startVitest("test", [file], {
  watch: false,
  run: true,
  include: [file],
  env: { CREW_TEST_MODULES: resolve(process.argv[2]) },
});
if (!suite.state.getFiles().length || suite.state.getCountOfFailedTests()) process.exitCode = 1;
