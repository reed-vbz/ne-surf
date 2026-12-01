/** Outlines ready to draw (outline.worker.ts): one shared worker, one request per file. */
import type { OutlineReply, OutlineRequest } from "./outline.worker";

export type OutlineData = Extract<OutlineReply, { data: unknown }>["data"];

let worker: Worker | null = null, seq = 0;
const waiting = new Map<number, { ok: (d: OutlineData) => void; no: (e: Error) => void }>();

export function loadOutline(url: string): Promise<OutlineData> {
  if (!worker) {
    worker = new Worker(new URL("./outline.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (ev: MessageEvent<OutlineReply>) => {
      const w = waiting.get(ev.data.id); if (!w) return;
      waiting.delete(ev.data.id);
      if ("data" in ev.data) w.ok(ev.data.data); else w.no(Error(ev.data.error));
    };
  }
  const id = ++seq, req: OutlineRequest = { id, url: new URL(url, location.href).href };
  return new Promise((ok, no) => { waiting.set(id, { ok, no }); worker!.postMessage(req); });
}
