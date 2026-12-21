import { describe, expect, it } from "vitest";
import { capZoom, coarsenSmallTiles, parentsFirst, repairElevation, type TileIndex } from "../terrainTiles";

const enc = (e: number) => { const v = Math.round((e + 32768) * 256); return [(v >> 16) & 255, (v >> 8) & 255, v & 255, 255]; };
const dec = (px: Uint8ClampedArray, i: number) => px[i * 4] * 256 + px[i * 4 + 1] + px[i * 4 + 2] / 256 - 32768;
function image(w: number, h: number, f: (x: number, y: number) => number | "hi" | "lo") {
  const px = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const v = f(x, y); px.set(v === "hi" ? [255, 255, 0, 255] : v === "lo" ? [0, 0, 0, 255] : enc(v), (y * w + x) * 4); }
  return px;
}

describe("repairElevation", () => {
  it("leaves a clean tile untouched, sea floor and summits included", () => {
    const px = image(8, 8, (x, y) => (x < 4 ? -3000 + y : 1900 + x)), before = px.slice();
    expect(repairElevation(px, 8, 8)).toBe(0);
    expect(px).toEqual(before);
  });
  it("fills a block of +32767 m and −32768 m sentinels, and its resampled fringe, from the ground around it", () => {
    // the real case: blocks of 255,255,0 / 0,0,0 by Pawtuckaway Lake NH (zooms 11-15), ground around them 80-150 m,
    // with a ramp of half-way values (here 5000 m) one pixel around the block
    const inBlock = (x: number, y: number) => x >= 10 && x < 20 && y >= 12 && y < 32;
    const px = image(32, 32, (x, y) => (inBlock(x, y) ? (y % 2 ? "hi" : "lo") : inBlock(x + 1, y) || inBlock(x - 1, y) || inBlock(x, y + 1) ? 5000 : 100 + x));
    expect(repairElevation(px, 32, 32)).toBeGreaterThanOrEqual(200);
    for (let i = 0; i < 32 * 32; i++) { expect(dec(px, i)).toBeGreaterThanOrEqual(100); expect(dec(px, i)).toBeLessThanOrEqual(131); }
    expect(dec(px, 20 * 32 + 2)).toBe(102);   // measured ground away from the block is not changed
  });
  it("in a damaged inland tile, also fills the 0 m blocks; a coastal tile keeps its sea", () => {
    const inland = image(32, 32, (x, y) => (x === 0 && y === 0 ? "hi" : x >= 20 && x < 28 && y >= 20 && y < 28 ? 0 : 80));
    repairElevation(inland, 32, 32);
    for (let i = 0; i < 32 * 32; i++) expect(dec(inland, i)).toBe(80);
    const coast = image(32, 32, (x, y) => (x === 31 && y === 31 ? "hi" : x < 20 ? -5 : 30));
    repairElevation(coast, 32, 32);
    expect(dec(coast, 10 * 32 + 5)).toBe(-5);
    expect(dec(coast, 10 * 32 + 25)).toBe(30);
  });
  it("turns a tile with no valid pixel into sea level", () => {
    const px = image(4, 4, () => "hi");
    expect(repairElevation(px, 4, 4)).toBe(16);
    for (let i = 0; i < 16; i++) expect(dec(px, i)).toBe(0);
  });
});

describe("coarsenSmallTiles", () => {
  const kids = (x: number, y: number, z: number): TileIndex[] => [{ x: 2 * x, y: 2 * y, z: z + 1 }, { x: 2 * x + 1, y: 2 * y, z: z + 1 }, { x: 2 * x, y: 2 * y + 1, z: z + 1 }, { x: 2 * x + 1, y: 2 * y + 1, z: z + 1 }];
  const ids = (t: TileIndex[]) => t.map((i) => `${i.z}/${i.x}/${i.y}`).sort();
  it("keeps tiles that are drawn wide enough", () => {
    const t = kids(5, 5, 13);
    expect(ids(coarsenSmallTiles(t, () => 120, 115))).toEqual(ids(t));
  });
  it("swaps four small siblings for their parent, and the far rows twice", () => {
    const near = kids(5, 6, 13), far = kids(5, 4, 12).flatMap((p) => kids(p.x, p.y, p.z));
    // far: all 16 zoom-14 tiles under 12/5/4, drawn 40 px wide (their zoom-13 parents 80 px); near: 130 px
    const isFar = (t: TileIndex) => t.x >> (t.z - 12) === 5 && t.y >> (t.z - 12) === 4;
    const out = coarsenSmallTiles([...near, ...far], (t) => (isFar(t) ? 40 : 130) * 2 ** (14 - t.z), 115);
    expect(ids(out)).toEqual(ids([...near, { x: 5, y: 4, z: 12 }]));
  });
  it("does not merge when one sibling is still wide, or when it would cover finer tiles", () => {
    const t = kids(5, 5, 13);
    expect(coarsenSmallTiles(t, (i) => (i.x === 10 && i.y === 10 ? 200 : 50), 115)).toHaveLength(4);
    // 13/4/4 and 13/5/4 are small, but their parent 12/2/2 also holds zoom-14 tiles under 13/4/5
    const mixed = [{ x: 4, y: 4, z: 13 }, { x: 5, y: 4, z: 13 }, ...kids(4, 5, 13)];
    const out = coarsenSmallTiles(mixed, (i) => (i.z === 13 ? 50 : 200), 115);
    expect(ids(out)).toEqual(ids(mixed));
  });
  it("never goes below the layer's minimum zoom and never returns a tile twice", () => {
    expect(ids(coarsenSmallTiles(kids(0, 0, 0), () => 1, 115, 1))).toEqual(ids(kids(0, 0, 0)));
    const out = coarsenSmallTiles(kids(3, 3, 9), () => 1, 115, 0, 1);
    expect(ids(out)).toEqual(["9/3/3"]);
  });
});

describe("parentsFirst", () => {
  const kids = (x: number, y: number, z: number): TileIndex[] => [{ x: 2 * x, y: 2 * y, z: z + 1 }, { x: 2 * x + 1, y: 2 * y, z: z + 1 }, { x: 2 * x, y: 2 * y + 1, z: z + 1 }, { x: 2 * x + 1, y: 2 * y + 1, z: z + 1 }];
  const ids = (t: TileIndex[]) => t.map((i) => `${i.z}/${i.x}/${i.y}`).sort();
  const view = [...kids(5, 5, 13), ...kids(6, 5, 13)];
  const readyIn = (have: string[]) => (t: TileIndex) => have.includes(`${t.z}/${t.x}/${t.y}`);
  it("asks for the parents while nothing has arrived", () => {
    expect(ids(parentsFirst(view, () => false))).toEqual(["13/5/5", "13/6/5"]);
  });
  it("holds the children back until every parent is in", () => {
    expect(ids(parentsFirst(view, readyIn(["13/5/5"])))).toEqual(["13/5/5", "13/6/5"]);
  });
  it("then hands over to the children", () => {
    expect(ids(parentsFirst(view, readyIn(["13/5/5", "13/6/5"])))).toEqual(ids(view));
    // a group whose children are all in needs no parent, and does not hold the others' children back
    const have = [...ids(kids(5, 5, 13)), "13/6/5"];
    expect(ids(parentsFirst(view, readyIn(have)))).toEqual(ids(view));
  });
  it("keeps children that are already loaded", () => {
    expect(ids(parentsFirst(view, readyIn(ids(view))))).toEqual(ids(view));
  });
});

describe("capZoom", () => {
  const kids = (x: number, y: number, z: number): TileIndex[] => [{ x: 2 * x, y: 2 * y, z: z + 1 }, { x: 2 * x + 1, y: 2 * y, z: z + 1 }, { x: 2 * x, y: 2 * y + 1, z: z + 1 }, { x: 2 * x + 1, y: 2 * y + 1, z: z + 1 }];
  const ids = (t: TileIndex[]) => t.map((i) => `${i.z}/${i.x}/${i.y}`).sort();
  it("swaps tiles finer than the finest level for their parent and leaves the rest", () => {
    expect(ids(capZoom([...kids(5, 5, 14), { x: 6, y: 5, z: 14 }], 14))).toEqual(["14/5/5", "14/6/5"]);
    expect(ids(capZoom(kids(5, 5, 13), 14))).toEqual(ids(kids(5, 5, 13)));
  });
});
