"use client";
import { useEffect, useRef, useState } from "react";
import type { Query } from "./fetchField";

let thread: Worker | undefined;
let broken = false;
let seq = 0;
const waiting = new Map<number, (result: unknown) => void>();

function connect() {
  if (!thread && !broken)
    try {
      thread = new Worker(new URL("./field.worker.ts", import.meta.url));
      thread.onmessage = ({ data }) => {
        const cb = waiting.get(data.id);
        waiting.delete(data.id);
        cb?.(data.result);
      };
      thread.onerror = () => {
        broken = true;
        thread?.terminate();
        thread = undefined;
        for (const cb of waiting.values()) cb(null);
        waiting.clear();
      };
    } catch {
      broken = true;
    }
  return thread;
}
let consumers = 0;
// Let the decoder load alongside the dynamic chart and its catalogue.
export function useFieldWorker(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    consumers++;
    connect();
    return () => {
      if (!--consumers) {
        thread?.terminate();
        thread = undefined;
        waiting.clear();
      }
    };
  }, [enabled]);
}

// A frame belongs to a particular immutable request. During playback start
// one look-ahead job only after the visible request succeeds. If the cursor
// catches that job it stays in flight. Never promote a speculative failure.
type Frame<T> = { key: string; result: T | null; retry: number; speculative: boolean };
export function useField<T>(query: Query | null, retry = 0, ahead: Query | null = null) {
  const key = query ? JSON.stringify(query) : "";
  const next = key && ahead ? JSON.stringify(ahead) : "";
  const [frames, commit] = useState<Frame<T>[]>([]);
  const visible = useRef(key);
  useEffect(() => {
    visible.current = key;
  }, [key]);
  const hit = frames.find((f) => f.key === key && f.retry === retry && !(f.speculative && f.result === null));
  const target = !hit
    ? key
    : hit.result && next && !frames.some((f) => f.key === next && f.retry === retry)
      ? next
      : "";
  useEffect(() => {
    if (!target) return;
    const job = JSON.parse(target) as Query;
    const w = connect();
    const id = ++seq;
    const finish = (result: unknown) => {
      const selected = visible.current;
      const entry = { key: target, result: result as T | null, retry, speculative: selected !== target };
      commit((list) => {
        const keep = entry.speculative ? list.find((f) => f.key === selected && f.retry === retry) : null;
        return keep ? [keep, entry] : [entry];
      });
    };
    if (!w) {
      const c = new AbortController();
      import("./fetchField")
        .then((m) => m.load(job, c.signal))
        .catch(() => null)
        .then((result) => {
          if (!c.signal.aborted) finish(result);
        });
      return () => c.abort();
    }
    waiting.set(id, finish);
    w.postMessage({ id, query: job });
    return () => {
      if (waiting.delete(id)) w.postMessage({ id });
    };
  }, [target, retry]);
  return { value: hit?.result ?? null, loading: !!key && !hit, failed: !!hit && !hit.result };
}
