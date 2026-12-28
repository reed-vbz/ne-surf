import { useState, useRef, useEffect, useMemo, useLayoutEffect } from "react";
import { SNOW_ROOT } from "@/lib/snow";
import { SNOW_RAMP_BREAKS, snowChipColor } from "../map/snowColors";
import type { Job } from "./snow.worker";
import type { View } from "./field";
import type { Unit } from "@/lib/units";

export type SnowRequest = {
  run?: string;
  start: number;
  time: number;
  failed: boolean;
  onReady: (t: number) => void;
  contours: boolean;
  playing: boolean;
};
export default function SnowOverlay({
  view,
  request,
  unit,
}: {
  view: View;
  request: SnowRequest;
  unit: Unit;
}) {
  const { run, start, time, failed, onReady, contours, playing } = request;
  const [attempt, retry] = useState(0);
  const [frame, setFrame] = useState<{ key: string; view: View; failed: boolean } | null>(null);
  const worker = useRef<Worker | null>(null),
    canvas = useRef<HTMLCanvasElement>(null);
  const seq = useRef(0);
  const preloaded = useRef<{ key: string; view: View; img: ImageData } | null>(null);
  const key = [run, start, time, attempt, contours].join(":");
  const { w, h, x, y, scale } = view;
  const crop = useMemo(() => ({ x, y, w: w * 1.18, h: h * 1.18, scale }), [x, y, w, h, scale]);
  useLayoutEffect(() => {
    if (!run || !w || !h) return;
    const id = ++seq.current;
    let canceled = false;
    const fail = () => {
      if (!canceled) {
        worker.current?.terminate();
        worker.current = null;
        setFrame({ key, view: crop, failed: true });
        onReady(time);
      }
    };
    function display(img: ImageData) {
      const el = canvas.current;
      if (!el) return;
      if (el.width !== img.width || el.height !== img.height) {
        el.width = img.width;
        el.height = img.height;
      }
      el.getContext("2d")?.putImageData(img, 0, 0);
      setFrame({ key, view: crop, failed: false });
      onReady(time);
    }
    const hit = preloaded.current;
    if (hit && hit.key === key && hit.view === crop) display(hit.img);
    const timer = setTimeout(
      () => {
        try {
          const instance = (worker.current ??= new Worker(new URL("./snow.worker.ts", import.meta.url), {
            type: "module",
          }));
          instance.onmessage = ({ data }) => {
            if (data.id !== id || canceled) return;
            if (data.next) {
              preloaded.current = {
                key: [run, start, time + 10800000, attempt, contours].join(":"),
                view: crop,
                img: data.next,
              };
              return;
            }
            if (!data.img) {
              fail();
              return;
            }
            display(data.img);
          };
          instance.onerror = fail;
          instance.postMessage({
            id,
            root: SNOW_ROOT,
            view: crop,
            start,
            time,
            run,
            contours,
            playing,
          } satisfies Job);
        } catch {
          fail();
        }
      },
      playing ? 20 : 105,
    );
    return () => {
      canceled = true;
      clearTimeout(timer);
    };
  }, [crop, key, w, h, run, start, time, contours, playing, onReady, attempt]);
  useEffect(
    () => () => {
      worker.current?.terminate();
      worker.current = null;
    },
    [attempt],
  );
  const valid = frame?.key === key;
  // A transient fetch failure can otherwise leave a fresh forecast without
  // its overlay until the user changes the time or manually taps Retry.
  const retryKey = useRef<string | null>(null);
  const failedFrame = valid && frame.failed;
  useEffect(() => {
    if (!run || !failedFrame) return;
    const selection = [run, start, time, contours].join(":");
    const refresh = () => {
      if (document.hidden || navigator.onLine === false) return;
      retryKey.current = selection;
      retry(i => i + 1);
    };
    const timer = retryKey.current === selection ? undefined : setTimeout(refresh, 1500);
    window.addEventListener("online", refresh);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("online", refresh);
    };
  }, [failedFrame, run, start, time, contours]);
  const bounds = frame?.view ?? view;
  const width = (bounds.w * scale) / bounds.scale,
    height = (bounds.h * scale) / bounds.scale;
  const error = valid ? frame.failed : !run && failed;
  return (
    <>
      <canvas
        className="storm-snow"
        ref={canvas}
        style={{
          display: valid && !error ? "block" : "none",
          width,
          height,
          left: (w - width) / 2 + (bounds.x - x) * scale,
          top: (h - height) / 2 + (y - bounds.y) * scale,
        }}
      />
      <div className="storm-key snow-scale">
        {error ? (
          run ? (
            <button onClick={() => retry((i) => i + 1)}>Snow unavailable · Retry</button>
          ) : (
            "Snow data unavailable"
          )
        ) : !valid ? (
          "Mapping snow…"
        ) : (
          <>
            <strong>
              {time === start ? "Accumulation starts here" : "New snow · " + (unit === "m" ? "cm" : "in")}
            </strong>
            <div>
              {SNOW_RAMP_BREAKS.map((n, i) => (
                <span
                  key={n}
                  style={{ borderColor: "rgb(" + snowChipColor(n, true).slice(0, 3).join(",") + ")" }}
                >
                  {i === 0 ? "<" + (unit === "m" ? "2.5" : "1") : unit === "m" ? +(n * 2.54).toFixed(1) : n}
                  {i === 7 ? "+" : ""}
                </span>
              ))}
            </div>
          </>
        )}
      </div>
    </>
  );
}
