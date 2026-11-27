// components/map/labelDeclutter.ts: no two kept names overlap at any zoom, the more important name wins, and a name comes back
// once the zoom makes room for it.
import { describe, expect, it } from "vitest";
import { declutter, mercX, mercY, type LabelBox } from "@/components/map/labelDeclutter";

const box = (l: LabelBox, zoom: number, pad: number) => {
  const k = 2 ** zoom, x = mercX(l.lon) * k, y = mercY(l.lat) * k;
  return [x - l.w / 2 - pad, y - l.h / 2 - pad, x + l.w / 2 + pad, y + l.h / 2 + pad];
};

describe("declutter", () => {
  const norfolk: LabelBox = { key: "Norfolk", lon: -76.280006, lat: 36.849959, w: 48, h: 16, priority: 1000 - 100 * 3, minZoom: 5.7 };
  const vb: LabelBox = { key: "Virginia Beach", lon: -75.980265, lat: 36.85516, w: 88, h: 16, priority: 1000 - 100 * 6, minZoom: 6.7 };

  it("hides the smaller town while the two would overlap, and shows both once there is room", () => {
    for (const z of [6.7, 7, 7.2]) expect([...declutter([norfolk, vb], z)]).toEqual(["Norfolk"]);
    expect(declutter([norfolk, vb], 8).has("Virginia Beach")).toBe(true);
  });

  it("never keeps two overlapping names, at any zoom", () => {
    let s = 3; const rnd = () => ((s = (s * 1103515245 + 12345) >>> 0) / 4294967296);
    const labels: LabelBox[] = Array.from({ length: 160 }, (_, i) => ({ key: `t${i}`, lon: -74 + rnd() * 8, lat: 40 + rnd() * 6, w: 30 + rnd() * 90, h: 16, priority: Math.round(rnd() * 900), minZoom: 5 + rnd() * 3 }));
    for (const z of [5, 6, 6.5, 7, 8, 9.25, 11]) {
      const kept = labels.filter((l) => declutter(labels, z, 4).has(l.key)).map((l) => box(l, z, 4));
      for (let i = 0; i < kept.length; i++) for (let j = i + 1; j < kept.length; j++) {
        const a = kept[i], b = kept[j];
        expect(a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1]).toBe(false);
      }
    }
  });

  it("keeps a name off an obstacle (a pin) and below its own minZoom", () => {
    const k = 2 ** 7, x = mercX(norfolk.lon) * k, y = mercY(norfolk.lat) * k;
    expect(declutter([norfolk], 7, 4, [[x - 5, y - 5, x + 5, y + 5]]).size).toBe(0);
    expect(declutter([norfolk], 5.6).size).toBe(0);
  });
});
