"use client";
/** The live official weather for the mountain the panel or page shows (lib/mountainWeather.ts); `m` null = nothing loads. */
import { useEffect, useState } from "react";
import { loadMountainWeather, refreshPointIn, type MountainWeather } from "@/lib/mountainWeather";
import { LOADING, errMsg, type Load } from "./mountainLoad";

export function useMountainWeather(m: { id: string; lat: number; lon: number; region: string } | null): Load<MountainWeather> {
  const [wx, setWx] = useState<Load<MountainWeather>>(LOADING);
  const id = m?.id ?? null;
  const [prevId, setPrevId] = useState(id);
  if (id !== prevId) { setPrevId(id); setWx(LOADING); }   // a new mountain: back to loading before its forecast lands
  useEffect(() => {
    if (!m) return;
    // no AbortController here: the request is shared through the module cache (an aborted first mount, as React's dev
    // double-mount does, would reject the promise the second mount already holds); a stale result is just ignored
    let live = true, busy = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = async () => {
      if (!live || document.hidden || busy) return;
      clearTimeout(timer);
      busy = true;
      try {
        const data = await loadMountainWeather(m);
        if (live) {
          setWx({ state: "ok", data });
          timer = setTimeout(refresh, refreshPointIn(m.id));
        }
      } catch (e) {
        if (live) {
          setWx({ state: "error", message: errMsg(e, "Weather unavailable") });
          timer = setTimeout(refresh, 120_000);
        }
      } finally {
        busy = false;
      }
    };
    void refresh();
    document.addEventListener("visibilitychange", refresh);
    return () => {
      live = false;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the mountain is identified by its id; its lat/lon never change
  }, [id]);
  return wx;
}
