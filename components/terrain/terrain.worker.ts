import { terrainMesh, type Frame } from "./mesh";

self.onmessage = async ({ data: f }: { data: Frame }) => {
  try {
    const tiles = await Promise.all(
      f.tiles.map(async (key) => {
        const res = await fetch("https://s3.amazonaws.com/elevation-tiles-prod/terrarium/" + key + ".png", {
          cache: "force-cache",
        });
        if (!res.ok) throw Error("No terrain");
        const img = await createImageBitmap(await res.blob(), { colorSpaceConversion: "none" });
        try {
          const ctx = new OffscreenCanvas(256, 256).getContext("2d");
          if (!ctx || img.width !== 256 || img.height !== 256) throw Error("Unavailable tile");
          ctx.drawImage(img, 0, 0);
          return ctx.getImageData(0, 0, 256, 256).data;
        } finally {
          img.close();
        }
      }),
    );
    const out = terrainMesh(f, tiles);
    self.postMessage(out, { transfer: [out.v.buffer, out.indices.buffer] });
  } catch {
    self.postMessage(null);
  }
};
