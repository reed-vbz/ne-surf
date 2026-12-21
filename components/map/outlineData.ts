/** Outlines ready to draw and the ribbon's shore chunks (outline.worker.ts): one shared worker, one request per file. */
import type { OutlineReply, OutlineRequest } from "./outline.worker";
import type { RibbonChunk } from "./shoreChunks";

export type OutlineData = Extract<OutlineReply, { data: unknown }>["data"];

let worker: Worker | null = null, seq = 0;
const waiting = new Map<number, { ok: (r: OutlineReply) => void; no: (e: Error) => void }>();

function ask(req: Omit<OutlineRequest, "id">): Promise<OutlineReply> {
  if (!worker) {
    worker = new Worker(new URL("./outline.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (ev: MessageEvent<OutlineReply>) => {
      const w = waiting.get(ev.data.id); if (!w) return;
      waiting.delete(ev.data.id);
      if ("error" in ev.data) w.no(Error(ev.data.error)); else w.ok(ev.data);
    };
    // a worker that failed to load or died: fail what is waiting (callers fall back or retry) and start a new one next time
    worker.onerror = worker.onmessageerror = () => { for (const w of waiting.values()) w.no(Error("outline worker")); waiting.clear(); worker?.terminate(); worker = null; };
  }
  const id = ++seq;
  return new Promise((ok, no) => { waiting.set(id, { ok, no }); worker!.postMessage({ id, ...req }); });
}
const abs = (url: string) => new URL(url, location.href).href;
export const loadOutline = (url: string): Promise<OutlineData> => ask({ url: abs(url) }).then((r) => { if ("data" in r) return r.data; throw Error("outline"); });
export const loadShore = (ocean: string, paths: string): Promise<RibbonChunk[]> => ask({ url: abs(ocean), paths: abs(paths) }).then((r) => { if ("chunks" in r) return r.chunks; throw Error("shore"); });
