import { newSession, type Sample, type SkiSession, type SnowSport } from "../crew/skiSession";
import { maxSamples } from "../crew/telemetry";

const CHUNK = 64;
type Head = { id: string; revision: number; size: number; sealed: boolean };
type Chunk = { iv: Uint8Array<ArrayBuffer>; bytes: ArrayBuffer };
const encode = new TextEncoder();

function open() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("ne-ski-drafts-v1", 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("heads");
      request.result.createObjectStore("chunks");
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(Error("Close the other ski log and retry."));
    request.onsuccess = () => resolve(request.result);
  });
}
const keyRange = (member: string, id: string) => IDBKeyRange.bound([member, id, 0], [member, id, maxSamples]);
const chunks = (size: number) => Math.max(1, Math.ceil(size / CHUNK));
const conflict = () => Error("Another tab changed this recording. Reopen your ski log.");
async function exclusive(member: string): Promise<() => void> {
  // The IndexedDB revision check below also applies when Web Locks is unavailable.
  if (!navigator.locks) return () => {};
  return new Promise((resolve, reject) => {
    void navigator.locks.request("ne-ski-" + member, { ifAvailable: true }, (lock) => {
      if (!lock) { reject(Error("Your ski log is open in another tab. Close it there, then retry.")); return; }
      return new Promise<void>(release => resolve(release));
    }).catch(reject);
  });
}

export async function openSkiDrafts(member: string, secret: string) {
  // The server releases this key only to the matching, signed-in enrollment.
  // Neither the key nor the raw fixes ever go into localStorage or a URL.
  const key = await crypto.subtle.importKey("raw", Uint8Array.from(atob(secret), c => c.charCodeAt(0)),
    "AES-GCM", false, ["encrypt", "decrypt"]);
  const release = await exclusive(member);
  const db = await open().catch((error) => { release(); throw error; });
  db.onversionchange = () => db.close();
  let head: Head | undefined;
  let pending = Promise.resolve();
  let closed = false;
  const aad = (h: Head, i: number) => encode.encode(["ski1", member, h.id, i,
    i === chunks(h.size) - 1 && h.sealed ? "sealed" : "open"].join("/"));

  async function restore() {
    const saved = await new Promise<{ meta: Head; pieces: Chunk[] } | null>((resolve, reject) => {
      const tx = db.transaction(["heads", "chunks"]);
      const check = tx.objectStore("heads").get(member);
      tx.onabort = () => reject(tx.error);
      check.onsuccess = () => {
        const meta: Head | undefined = check.result;
        if (!meta) { resolve(null); return; }
        if (!Number.isInteger(meta.size) || meta.size < 0 || meta.size > maxSamples || typeof meta.id !== "string") {
          reject(Error("Invalid local ski log."));
          return;
        }
        const read = tx.objectStore("chunks").getAll(keyRange(member, meta.id), chunks(meta.size) + 1);
        read.onsuccess = () => resolve({ meta, pieces: read.result });
      };
    });
    if (!saved) return null;
    const { meta, pieces } = saved;
    if (pieces.length !== chunks(meta.size)) throw Error("Incomplete local recording.");
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let log: SkiSession | undefined;
    for (const [i, { iv, bytes }] of pieces.entries()) {
      const buffer = await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: aad(meta, i) }, key, bytes);
      const data = JSON.parse(decoder.decode(buffer)) as { sport: SnowSport; samples: Sample[] };
      if (!log) log = newSession(data.sport);
      if (data.sport !== log.sport || data.samples.length !== Math.min(CHUNK, meta.size - i * CHUNK))
        throw Error("Inconsistent recording.");
      for (const sample of data.samples) {
        const prev = log.samples.at(-1);
        if (!prev || sample.split) log.sections++;
        else log.elapsedMs += sample.fix[0] - prev.fix[0];
        log.samples.push(sample);
      }
    }
    if (!log) throw Error("Recording unavailable.");
    log.sealed = meta.sealed;
    head = meta;
    return log;
  }

  // Do all encryption before opening a write transaction. Both the head and
  // its changed chunks commit together, including on Safari. A stale tab
  // cannot overwrite or delete someone else's newer recording.
  function commit(next?: Head, changes?: Map<number, Chunk>) {
    return new Promise<void>((resolve, reject) => {
      const tx = db.transaction(["heads", "chunks"], "readwrite");
      const heads = tx.objectStore("heads"), data = tx.objectStore("chunks");
      const read = heads.get(member);
      let mismatch = false;
      read.onsuccess = () => {
        const active = read.result as Head | undefined;
        if (active?.id !== head?.id || active?.revision !== head?.revision) {
          mismatch = true;
          tx.abort();
          return;
        }
        if (next) {
          changes?.forEach((value, i) => data.put(value, [member, next.id, i]));
          heads.put(next, member);
        } else if (head) {
          data.delete(keyRange(member, head.id));
          heads.delete(member);
        }
      };
      tx.oncomplete = () => { head = next; resolve(); };
      tx.onabort = () => reject(mismatch ? conflict() : tx.error);
    });
  }
  function queue(work: () => Promise<void>) {
    if (closed) return Promise.reject(Error("Ski log closed."));
    const result = pending.then(work);
    pending = result.catch(() => {});
    return result;
  }
  function checkpoint(log: SkiSession) {
    const size = log.samples.length, sealed = log.sealed;
    return queue(async () => {
      if (head && size === head.size && head.sealed === sealed) return;
      if (head && (head.sealed || size < head.size)) throw conflict();
      const next = { id: head?.id ?? crypto.randomUUID(), revision: (head?.revision ?? 0) + 1, size, sealed };
      const changes = new Map<number, Chunk>();
      // Usually only the last 1–64 samples change. Retry any uncommitted
      // tail after a quota or transient transaction failure.
      const first = Math.min(chunks(size) - 1, Math.floor((head?.size ?? 0) / CHUNK));
      for (let i = first; i < chunks(size); i++) {
        const samples = log.samples.slice(i * CHUNK, Math.min(size, (i + 1) * CHUNK));
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const bytes = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad(next, i) }, key,
          encode.encode(JSON.stringify({ sport: log.sport, samples })));
        changes.set(i, { iv, bytes });
      }
      await commit(next, changes);
    });
  }
  function close() {
    if (closed) return;
    closed = true;
    void pending.then(() => { db.close(); release(); });
  }
  try {
    return { draft: await restore(), checkpoint, clear: () => queue(() => commit()), close };
  } catch (error) {
    close();
    throw error;
  }
}
