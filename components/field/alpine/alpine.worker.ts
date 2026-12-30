import { load, type Request } from "./decode";

self.onmessage = async ({ data }: MessageEvent<Request>) => {
  try {
    const parcel = await load(data, new AbortController().signal);
    self.postMessage(parcel, {
      transfer: [parcel.tile.bytes.buffer, ...(parcel.region ? [parcel.region.bytes.buffer] : [])],
    });
  } catch {
    self.postMessage(null);
  }
};
