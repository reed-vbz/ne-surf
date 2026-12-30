import { load, mosaic, type RidgeRequest, type Request } from "./decode";

self.onmessage = async ({ data }: MessageEvent<Request | RidgeRequest>) => {
  try {
    const signal = new AbortController().signal;
    if ("ridge" in data) {
      const region = await mosaic(data.frame, data.span, signal, true);
      self.postMessage(region, { transfer: [region.bytes.buffer] });
      return;
    }
    const parcel = await load(data, signal);
    self.postMessage(parcel, {
      transfer: [parcel.tile.bytes.buffer, ...(parcel.region ? [parcel.region.bytes.buffer] : [])],
    });
  } catch {
    self.postMessage(null);
  }
};
