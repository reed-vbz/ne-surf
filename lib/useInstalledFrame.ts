"use client";

import { useLayoutEffect, type RefObject } from "react";
import { platform } from "./platform";
import { installedPhoneHeight } from "./install";

// A home-screen WebKit window can lose the status-bar height when navigating
// from a scrolling page to a fixed screen. Never stretch a keyboard resize.
export function useInstalledFrame(surface: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const el = surface.current;
    if (platform.host !== "web" || !el || !(navigator as Navigator & { standalone?: boolean }).standalone) return;
    const sync = () => {
      const top = parseFloat(getComputedStyle(el).getPropertyValue("--phone-top")) || 0;
      const height = installedPhoneHeight(true, screen, window.innerWidth, window.innerHeight, top);
      if (height) el.style.setProperty("--installed-height", height + "px");
      else el.style.removeProperty("--installed-height");
    };
    sync();
    window.addEventListener("resize", sync);
    window.addEventListener("pageshow", sync);
    return () => {
      window.removeEventListener("resize", sync);
      window.removeEventListener("pageshow", sync);
      el.style.removeProperty("--installed-height");
    };
  }, [surface]);
}
