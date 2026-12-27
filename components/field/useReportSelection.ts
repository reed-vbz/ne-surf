"use client";
import { useEffect, useRef } from "react";

/** Sharing uses the sanitized browser address. Keep it in sync after a
 * selection without a reload or a history entry per tick during a drag. */
export function useReportSelection(href: string | null) {
  const last = useRef(0);
  useEffect(() => {
    if (!href) return;
    const update = () => {
      const current = new URL(window.location.href);
      const next = new URL(href, current);
      if (current.pathname.replace(/\/$/, "") !== next.pathname) return;
      for (const key of ["t", "at", "anchor", "level", "window", "run"]) current.searchParams.delete(key);
      next.searchParams.forEach((value, key) => current.searchParams.set(key, value));
      if (current.href !== window.location.href) {
        window.history.replaceState(null, "", current);
        last.current = Date.now();
      }
    };
    if (Date.now() - last.current > 400) {
      update();
      return;
    }
    const timer = window.setTimeout(update, 150);
    return () => window.clearTimeout(timer);
  }, [href]);
}
