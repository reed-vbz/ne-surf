"use client";
import { platform, type AuthAction, type Member } from "./platform";
import { useSyncExternalStore } from "react";

// Anonymous favorites stay on this device. A member's feed only lives in
// memory and in their private server record, never in the shared guest key.
const KEY = "ne-surf-stars",
  EVENT = "ne-surf-stars",
  CHANGED = "ne-account-change";
const EMPTY: string[] = [];
let cache: { raw: string | null; ids: string[] } = { raw: null, ids: EMPTY };
export function guestStars(): string[] {
  const raw = platform.preferences.get(KEY);
  if (raw === undefined) return EMPTY;
  if (raw === cache.raw) return cache.ids;
  let ids: string[] = [];
  try {
    const v = JSON.parse(raw ?? "[]");
    if (Array.isArray(v)) ids = [...new Set(v.filter((x): x is string => typeof x === "string"))];
  } catch {
    /* malformed browser data */
  }
  cache = { raw, ids };
  return ids;
}
type Account = { user: Member | null; status: "checking" | "idle" | "saving" | "error"; error?: string };
const initial: Account = { user: null, status: "checking" };
let state = initial;
let requestId = 0;
let writing = false;
const change = (next: Account) => {
  state = next;
  window.dispatchEvent(new Event(EVENT));
};
const notifyTabs = () => {
  try {
    platform.preferences.set(CHANGED, crypto.randomUUID());
  } catch {}
};
const subscribe = (cb: () => void) => {
  window.addEventListener(EVENT, cb);
  const stop = platform.preferences.onExternalChange(KEY, cb);
  return () => {
    window.removeEventListener(EVENT, cb);
    stop();
  };
};
export const useAccount = () =>
  useSyncExternalStore(
    subscribe,
    () => state,
    () => initial,
  );
export function readStars() {
  return state.user?.stars ?? guestStars();
}
export const useStars = () => useSyncExternalStore(subscribe, readStars, () => EMPTY);
const message = (e: unknown) =>
  e instanceof Error && e.name === "Error" ? e.message : "Couldn’t reach Nor’easter. Try again.";
export async function refreshAccount(force = false) {
  if (!force && (writing || (state.status === "error" && state.user))) return;
  const id = ++requestId;
  try {
    const data = await platform.account();
    if (id === requestId) change({ user: data.name !== null ? data : null, status: "idle" });
  } catch (e) {
    if (id === requestId) change({ ...state, status: "error", error: message(e) });
  }
}
export function followAccount() {
  void refreshAccount();
  const focus = () => {
    if (!document.hidden) void refreshAccount();
  };
  const stop = platform.preferences.onExternalChange(CHANGED, () => void refreshAccount());
  document.addEventListener("visibilitychange", focus);
  return () => {
    requestId++;
    document.removeEventListener("visibilitychange", focus);
    stop();
  };
}
export async function authenticate(body: AuthAction) {
  ++requestId;
  const data = await platform.account(body);
  ++requestId;
  change({ user: data.name !== null ? data : null, status: "idle" });
  notifyTabs();
}
async function flush() {
  if (writing || !state.user) return;
  const id = ++requestId;
  writing = true;
  try {
    while (state.user && id === requestId) {
      const { stars, revision, name } = state.user;
      const data = await platform.account({ action: "save", user: name, revision, stars });
      if (id !== requestId || !state.user || !data.name) break;
      const latest = state.user.stars;
      const done = latest === stars;
      change({ user: { name, stars: latest, revision: data.revision }, status: done ? "idle" : "saving" });
      if (done) {
        notifyTabs();
        break;
      }
    }
  } catch (e) {
    if (id === requestId) change({ ...state, status: "error", error: message(e) });
  } finally {
    writing = false;
  }
}
export function retrySave() {
  if (state.user) {
    change({ ...state, status: "saving" });
    void flush();
  } else void refreshAccount(true);
}
function writeStars(next: string[]) {
  if (state.user) {
    change({ user: { ...state.user, stars: next }, status: "saving" });
    void flush();
  } else {
    if (!platform.preferences.set(KEY, JSON.stringify(next))) {
      change({ ...state, status: "error", error: "This browser blocked saving." });
      return;
    }
    window.dispatchEvent(new Event(EVENT));
  }
}
export function toggleStar(id: string) {
  const ids = readStars();
  writeStars(ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]);
}
export function moveStar(id: string, direction: -1 | 1) {
  const next = readStars().slice(),
    i = next.indexOf(id),
    j = i + direction;
  if (i < 0 || j < 0 || j >= next.length) return;
  [next[i], next[j]] = [next[j], next[i]];
  writeStars(next);
}
