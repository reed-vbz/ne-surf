import { load, type Query } from "./fetchField";

const pending = new Map<number, AbortController>();
self.onmessage = ({ data }: { data: { id: number; query?: Query } }) => {
  const { id, query } = data;
  if (!query) {
    pending.get(id)?.abort();
    return;
  }
  const job = new AbortController();
  pending.set(id, job);
  load(query, job.signal)
    .then((result) => {
      if (job.signal.aborted) return;
      const transfer =
        "land" in result
          ? [result.land.values.buffer]
          : "heights" in result
            ? [
                result.heights.buffer,
                ...(result.water?.depth instanceof Float32Array ? [result.water.depth.buffer] : []),
              ]
            : "planes" in result
              ? [result.planes.buffer]
              : [result.values.buffer];
      self.postMessage({ id, result }, { transfer });
    })
    .catch(() => {
      if (!job.signal.aborted) self.postMessage({ id, result: null });
    })
    .finally(() => pending.delete(id));
};
