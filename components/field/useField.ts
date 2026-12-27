"use client";
import { useEffect, useState } from "react";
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
export function useFieldWorker() {
  useEffect(() => {
    consumers++;
    return () => {
      if (!--consumers) {
        thread?.terminate();
        thread = undefined;
        waiting.clear();
      }
    };
  }, []);
}

// A late frame cannot paint under a new timestamp, even for one React render.
export function useField<T>(query: Query | null, retry = 0) {
  const key = query ? JSON.stringify(query) : "";
  const [last, commit] = useState<{ key: string; result: T | null; retry: number }>();
  useEffect(() => {
    if (!key) return;
    const job = JSON.parse(key) as Query;
    const w = connect();
    const id = ++seq;
    const finish = (result: unknown) => commit({ key, result: result as T | null, retry });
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
  }, [key, retry]);
  const ready = key && last?.key === key && last.retry === retry;
  return { value: ready ? last.result : null, loading: !!key && !ready, failed: !!ready && !last.result };
}
