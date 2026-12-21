import type { NextConfig } from "next";
import { execSync } from "node:child_process";

/** One id per build: the commit and the build's start time. The same in every worker the build starts (they inherit this
 *  process's environment, so a worker that loads this file again keeps the id). Compiled into the page and into /api/version:
 *  open copies of the app compare the two and move themselves onto a new deploy (components/app/AppShell.tsx). */
const commit = () => {
  try { return (process.env.VERCEL_GIT_COMMIT_SHA || execSync("git rev-parse HEAD", { stdio: ["ignore", "pipe", "ignore"] }).toString()).trim().slice(0, 7); }
  catch { return "local"; }
};
const BUILD = (process.env.NESURF_BUILD ||= `${commit()}-${Date.now().toString(36)}`);

const PREVIEW = process.env.VERCEL_ENV === "preview" || !!process.env.NESURF_SOURCEMAPS;

const nextConfig: NextConfig = {
  devIndicators: false, // the dev badge would sit inside the legend region and break the pixel diff
  // preview builds carry source maps and allow the JS Self-Profiling API, so a slow frame can be traced to its line on a real
  // device; production ships neither
  productionBrowserSourceMaps: PREVIEW,
  env: { NEXT_PUBLIC_BUILD_ID: BUILD },
  async headers() {
    // the service worker is checked against the server on every visit (and the browser keeps no other copy): a fixed worker
    // ships everywhere at once (public/sw.js)
    return [{ source: "/sw.js", headers: [{ key: "Cache-Control", value: "no-cache" }, { key: "Content-Type", value: "application/javascript; charset=utf-8" }] },
      ...(PREVIEW ? [{ source: "/:path*", headers: [{ key: "Document-Policy", value: "js-profiling" }] }] : [])];
  },
};

export default nextConfig;
