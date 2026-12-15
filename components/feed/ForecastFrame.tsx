"use client";

import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { usePhone } from "@/lib/useMedia";
import { installedPhoneHeight } from "@/lib/install";
import ForecastNav, { type NavProps } from "./ForecastNav";

type View = "feed" | "map";
type Dock = NavProps & { view: View };
const Controls = createContext<((next: Dock) => void) | null>(null);

// Only the active view owns the dock. The feed stays painted briefly during
// entry, but must no longer respond to taps once the map takes over.
export function useDock(view: View, props: NavProps) {
  const publish = useContext(Controls);
  const current = useRef(props);
  useLayoutEffect(() => { current.current = props; });
  const { face, noSnow } = props;
  useLayoutEffect(() => {
    publish?.({
      view, face, noSnow,
      select: (value) => current.current.select(value),
      openFeed: () => current.current.openFeed(),
      onKeyDown: (event) => current.current.onKeyDown?.(event),
    });
  }, [publish, view, face, noSnow]);
}

export default function ForecastFrame({ map, feed, children }: { map: boolean; feed: ReactNode; children: ReactNode }) {
  const phone = usePhone();
  const surface = useRef<HTMLDivElement>(null);
  const [dock, publish] = useState<Dock | null>(null);
  const view = map ? "map" : "feed";
  useLayoutEffect(() => {
    const el = surface.current;
    if (!phone || !el) return;
    const sync = () => {
      // Standalone WebKit can shorten both dvh and innerHeight by the
      // status bar when the scrolling document gives way to the map.
      const top = parseFloat(getComputedStyle(el).getPropertyValue("--phone-top")) || 0;
      const height = installedPhoneHeight(
        (navigator as Navigator & { standalone?: boolean }).standalone === true,
        screen, window.innerWidth, window.innerHeight, top,
      );
      el.style.height = height ? height + "px" : "";
    };
    sync();
    window.addEventListener("resize", sync);
    window.addEventListener("pageshow", sync);
    return () => {
      window.removeEventListener("resize", sync);
      window.removeEventListener("pageshow", sync);
      el.style.height = "";
    };
  }, [phone]);

  return (
    <>
      <Controls.Provider value={phone && !map ? publish : null}>{feed}</Controls.Provider>
      <div className="forecast-frame" ref={surface}>
        <Controls.Provider value={phone && map ? publish : null}>{children}</Controls.Provider>
        {phone && dock && <ForecastNav {...dock} className={map ? "phone-dock d-tabs" : "phone-dock"} inactive={dock.view !== view} />}
      </div>
    </>
  );
}
