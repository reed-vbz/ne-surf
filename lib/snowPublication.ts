import { timeoutSignal } from "./abort";
import {
  SNOW_ROOT, SnowDataError, parseSnowManifest, parseSnowIndex, parseSnowPoints, resolveSnowUrl,
  type SnowIndex, type SnowPoints,
} from "./snow";

export type Snapshot = { points: SnowPoints; cycle: string; index: SnowIndex; url: string };

class Temporary extends SnowDataError {}
const delays = [0, 250, 1000, 2800, 6000];

function pause(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const cancel = () => {
      clearTimeout(timer);
      reject(signal.reason ?? new DOMException("Cancelled", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", cancel);
      resolve();
    }, ms);
    signal.addEventListener("abort", cancel, { once: true });
  });
}

async function json(path: string, signal: AbortSignal, suffix: string, immutable = false) {
  try {
    const response = await fetch(path + suffix, {
      signal, cache: suffix ? "no-store" : immutable ? "default" : "no-cache",
    });
    if (!response.ok) {
      const ErrorType = [404, 410, 502, 503, 504].includes(response.status) ? Temporary : SnowDataError;
      throw new ErrorType(String(response.status));
    }
    return await response.json();
  } catch (error) {
    // A cross-origin 404 with no CORS header surfaces as a network error on Safari.
    if (!signal.aborted && error instanceof TypeError) throw new Temporary("Network unavailable");
    throw error;
  }
}

/**
 * The data deployment swaps the manifest and removes the prior run. Edge
 * caches can disagree briefly. Restart at the manifest, bypassing negative
 * cache entries, and only return an entire validated revision. A normal
 * read pays no retry cost. All attempts share the original 15s budget.
 */
export async function readSnowPublication(signal: AbortSignal, previous: Snapshot | null = null, recheck = false): Promise<Snapshot> {
  const path = SNOW_ROOT + "/manifest.json";
  const until = Date.now() + 15000;
  for (const [pass, delay] of delays.entries()) {
    if (signal.aborted) throw signal.reason ?? new DOMException("Cancelled", "AbortError");
    if (Date.now() + delay >= until) break;
    if (delay) await pause(delay, signal);
    if (signal.aborted) throw signal.reason ?? new DOMException("Cancelled", "AbortError");
    const remaining = until - Date.now();
    if (remaining <= 0) break;
    const transfer = new AbortController();
    const cancel = () => transfer.abort(signal.reason);
    signal.addEventListener("abort", cancel, { once: true });
    const attempt = timeoutSignal(remaining, transfer.signal);
    const suffix = recheck || pass ? `?sync=${Date.now()}-${pass}` : "";
    try {
      const manifest = parseSnowManifest(await json(path, attempt, suffix));
      if (previous?.index.run === manifest.revision && previous.cycle === manifest.nbm_cycle) return previous;
      const url = resolveSnowUrl(path, manifest.index);
      // The live index contract fixes the sibling name to points.json.
      const [rawIndex, data] = await Promise.all([
        json(url, attempt, suffix, true),
        json(resolveSnowUrl(url, "points.json"), attempt, suffix, true),
      ]);
      const index = parseSnowIndex(rawIndex, manifest);
      return { points: parseSnowPoints(data, index), cycle: manifest.nbm_cycle, index, url };
    } catch (error) {
      if (!(error instanceof Temporary) || pass === delays.length - 1 || globalThis.navigator?.onLine === false) throw error;
    } finally {
      signal.removeEventListener("abort", cancel);
      transfer.abort(); // clear the timeout and cancel any unfinished sibling
    }
  }
  throw new DOMException("Snow publication timed out", "TimeoutError");
}
