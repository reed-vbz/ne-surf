// Optional device-store test using fake-indexeddb, installed outside the app.
// node lib/crew/run-postgis.mjs <PostGIS test directory> <IndexedDB test directory>
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { openSkiDrafts } from "../platform/skiDrafts";
import { addPosition, newSession } from "./skiSession";

const dependencies = createRequire(resolve(process.env.SKI_TEST_MODULES, "package.json"));
const { IDBFactory, IDBKeyRange } = dependencies("fake-indexeddb");
const secret = () => randomBytes(32).toString("base64");
const alice = randomUUID(), bob = randomUUID(), a = secret(), b = secret();
const active = [];
async function open(id, key) {
  const store = await openSkiDrafts(id, key);
  active.push(store);
  return store;
}
function append(log, count) {
  for (let i = log.samples.length; i < count; i++) {
    const timestamp = Date.parse("2026-12-19T15:00:00Z") + i * 1000;
    addPosition(log, { timestamp, coords: {
      latitude: 44.1234567, longitude: -71.7 + i * .0001, altitude: 1200 - i * .75,
      accuracy: 4, altitudeAccuracy: 8,
    } }, i === 67, timestamp);
  }
  return log;
}
async function inspect(read) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("ne-ski-drafts-v1");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result, tx = db.transaction(["heads", "chunks"], "readwrite");
      const result = read(tx);
      tx.oncomplete = () => { db.close(); resolve(result.result); };
      tx.onabort = () => reject(tx.error);
    };
  });
}
beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
  vi.stubGlobal("navigator", {});
});
afterEach(() => {
  for (const store of active.splice(0)) store.close();
  vi.unstubAllGlobals();
});

it("recovers private encrypted chunks and gaps across a reload, preserving a sealed retry at exact chunk boundaries", async () => {
  const first = await open(alice, a);
  expect(first.draft).toBeNull();
  const log = newSession("ski"), writes = [];
  for (let i = 1; i <= 128; i++) writes.push(first.checkpoint(append(log, i)));
  await Promise.all(writes);
  first.close();
  const pieces = await inspect(tx => tx.objectStore("chunks").getAll());
  expect(pieces).toHaveLength(2);
  for (const row of pieces) {
    expect(Object.keys(row).sort()).toEqual(["bytes","iv"]);
    expect(new TextDecoder().decode(row.bytes)).not.toContain("44.1234567");
  }
  const second = await open(alice, a);
  expect(second.draft).toEqual(log);
  expect(second.draft.sections).toBe(2);
  log.sealed = true;
  await second.checkpoint(log);
  second.close();
  const third = await open(alice, a);
  expect(third.draft).toEqual(log);
  expect(append(log, 129).samples).toHaveLength(128);
  const modified = append({ ...log, sealed: false }, 129);
  await expect(third.checkpoint(modified)).rejects.toThrow(/another tab/i);
  await third.clear();
  expect((await open(alice, a)).draft).toBeNull();
  expect(await inspect(tx => tx.objectStore("chunks").count())).toBe(0);
});
it("isolates two accounts using the same device across sign-out and rejects the wrong draft key", async () => {
  const owner = await open(alice, a);
  const one = append(newSession("ski"), 65);
  await owner.checkpoint(one);
  owner.close();
  const other = await open(bob, b);
  expect(other.draft).toBeNull();
  await other.checkpoint(append(newSession("snowboard"), 20));
  await expect(open(alice, b)).rejects.toThrow();
  await other.clear();
  expect((await open(alice, a)).draft).toEqual(one);
});
it("uses transactional revisions even without Web Locks so an old tab cannot clobber, clear or revive a draft", async () => {
  const live = await open(alice, a);
  const log = append(newSession("ski"), 63);
  await live.checkpoint(log);
  const stale = await open(alice, a);
  await live.checkpoint(append(log, 66));
  await expect(stale.checkpoint(append(stale.draft, 64))).rejects.toThrow(/another tab/i);
  await expect(stale.clear()).rejects.toThrow(/another tab/i);
  expect((await open(alice, a)).draft).toEqual(log);
  await live.clear();
  await expect(stale.checkpoint(append(stale.draft, 65))).rejects.toThrow(/another tab/i);
  expect((await open(alice, a)).draft).toBeNull();
});
it("never treats a truncated journal as a completed session", async () => {
  const owner = await open(alice, a);
  await owner.checkpoint(append(newSession("touring"), 130));
  owner.close();
  const [head] = await inspect(tx => tx.objectStore("heads").getAll());
  await inspect(tx => tx.objectStore("chunks").delete([alice, head.id, 1]));
  await expect(open(alice, a)).rejects.toThrow(/Incomplete/);
});
it("keeps the second tab out during an exclusive recording and unlocks on close", async () => {
  let busy = false;
  vi.stubGlobal("navigator", { locks: { request: async (name, options, callback) => {
    if (busy) return callback(null);
    busy = true;
    try { return await callback({ name }); } finally { busy = false; }
  } } });
  const owner = await open(alice, a);
  await expect(open(alice, a)).rejects.toThrow(/another tab/i);
  owner.close();
  await vi.waitFor(() => expect(busy).toBe(false));
  expect((await open(alice, a)).draft).toBeNull();
});
