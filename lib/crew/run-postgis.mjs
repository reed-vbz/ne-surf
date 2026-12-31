// Uses the same isolated PGlite / PostGIS install as supabase/tests/run.mjs.
// node lib/crew/run-postgis.mjs <directory containing test-only node_modules>
import { resolve } from "node:path";
import { startVitest } from "vitest/node";
if (!process.argv[2]) throw Error("Supply the isolated PostGIS test directory");
const files = ["lib/crew/league.integration.test.mjs"];
if (process.argv[3]) files.push("lib/crew/drafts.integration.test.mjs");
const suite = await startVitest("test", files, {
  watch: false,
  run: true,
  include: files,
  env: { CREW_TEST_MODULES: resolve(process.argv[2]), SKI_TEST_MODULES: process.argv[3] ? resolve(process.argv[3]) : "" },
});
if (suite.state.getFiles().length !== files.length || suite.state.getCountOfFailedTests()) process.exitCode = 1;
