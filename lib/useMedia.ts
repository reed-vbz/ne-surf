"use client";
import { useSyncExternalStore } from "react";

/** Below 744 px the spot forecast is a bottom sheet and the week lives in one too; above it they dock to the right. */
export const PHONE_MQ = "(max-width: 743px)";
const subscribers = new Map<string, (cb: () => void) => () => void>();
const subscribeFor = (q: string) => {
  let s = subscribers.get(q);
  if (!s) { s = (cb) => { const m = window.matchMedia(q); m.addEventListener("change", cb); return () => m.removeEventListener("change", cb); }; subscribers.set(q, s); }
  return s;
};
/** Whether a media query matches; false on the server and until hydration. */
export function useMedia(query: string): boolean {
  return useSyncExternalStore(subscribeFor(query), () => window.matchMedia(query).matches, () => false);
}
export const usePhone = () => useMedia(PHONE_MQ);
