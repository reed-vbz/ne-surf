import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Member } from "../platform/contracts";

const a: Member = { name: "first", revision: 0, stars: ["rye-rocks-nh"], binding: "a".repeat(43), personal: true };
const b: Member = { name: "second", revision: 0, stars: ["cannon-mountain-nh"], binding: "b".repeat(43), personal: true };
const login = { action: "login" as const, name: "test", password: "testing-only" };
function deferred<T>() {
  let resolve!: (value: T) => void;
  const reply = new Promise<T>(done => { resolve = done; });
  return { reply, resolve };
}

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("document", new EventTarget());
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("immediately removes a stale identity on rejection and ignores late responses for a different account", async () => {
  const { platform } = await import("../platform");
  const { readStars, authenticate, recheckMember } = await import("../stars");
  const { clientFor } = await import("../crew/client");
  const fresh = deferred<Member>();
  const request = vi.spyOn(platform, "account").mockResolvedValueOnce(a)
    .mockReturnValueOnce(fresh.reply).mockResolvedValueOnce(b);
  await authenticate(login);
  expect(readStars()).toEqual(a.stars);
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({}, { status: 412 })));
  await expect(clientFor(a.binding).board()).rejects.toMatchObject({ status: 412 });
  expect(readStars()).toEqual([]);
  await authenticate(login);
  fresh.resolve(a);
  await fresh.reply;
  recheckMember(a.binding);
  expect(readStars()).toEqual(b.stars);
  expect(request).toHaveBeenCalledTimes(3);
});

it("flushes the new account's favorites even if the previous member's write completes after sign-in", async () => {
  const { platform } = await import("../platform");
  const { readStars, authenticate, toggleStar } = await import("../stars");
  const prev = deferred<Member>();
  const save = vi.spyOn(platform,"account").mockResolvedValueOnce(a).mockReturnValueOnce(prev.reply)
    .mockResolvedValueOnce(b).mockResolvedValueOnce({ ...b, stars: [], revision: 1 });
  await authenticate(login);
  toggleStar(a.stars[0]);
  await authenticate(login);
  toggleStar(b.stars[0]);
  prev.resolve({ ...a, stars: [], revision: 1 });
  await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(4));
  expect(save.mock.calls[1][0]).toEqual({ action: "save", user: a.name, binding: a.binding, revision: 0, stars: [] });
  expect(save.mock.calls[3][0]).toEqual({ action: "save", user: b.name, binding: b.binding, revision: 0, stars: [] });
  expect(readStars()).toEqual([]);
});

it("binds a queued GPS upload to both account and enrollment without putting either in URLs or recording data", async () => {
  const { clientFor } = await import("../crew/client");
  const send = vi.fn<(url: string, options: RequestInit) => Promise<Response>>().mockResolvedValue(Response.json({ id: "receipt" }));
  vi.stubGlobal("fetch", send);
  const id = crypto.randomUUID();
  const recording = { sport: "ski" as const, share: false, tracks: [] };
  await clientFor(a.binding).import(recording, id);
  const [url, options] = send.mock.calls[0];
  expect(url).toBe("/api/crew/leaderboards");
  expect(options).toMatchObject({
    credentials: "same-origin", cache: "no-store", redirect: "error",
    headers: { "X-NE-Account": a.binding, "X-NE-Profile": id },
  });
  expect(JSON.parse(String(options.body))).toEqual({ action: "import", recording });
});
