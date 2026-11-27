/**
 * Where data/spots.json lives. `process.cwd()` is not it when the dev server is started as `next dev <dir>` from another
 * directory (the Claude preview launches it from ~/Claude), so walk up from this file's own source URL — Turbopack and webpack
 * both keep `import.meta.url` as the original file URL — to the first ancestor that contains data/spots.json.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REL = path.join("data", "spots.json");

function fromSourceUrl(): string | null {
  const url = import.meta.url;
  if (!url || !url.startsWith("file:")) return null;
  let dir = path.dirname(fileURLToPath(url));
  for (let i = 0; i < 8; i++) {
    if (existsSync(path.join(dir, REL))) return dir;
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return null;
}

let cached: string | null = null;

/** Absolute path of the project directory (the one that holds data/, public/, package.json). */
export function projectRoot(): string {
  if (cached) return cached;
  const root = fromSourceUrl() ?? (existsSync(path.join(process.cwd(), REL)) ? process.cwd() : null);
  if (!root) throw new Error(`verify-spots: cannot find ${REL} from ${import.meta.url} or ${process.cwd()}`);
  cached = root;
  return root;
}

export const spotsFile = () => path.join(projectRoot(), REL);
