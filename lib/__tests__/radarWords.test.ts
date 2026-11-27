// The radar in words (lib/radarWords.ts): pixels by the key's colours, wet areas, and the sentence with the map's towns.
import { describe, expect, it } from "vitest";
import { cropFor, inNewEngland, makeClassifier, mercY, radarSentence, wetAreas, wetGrid, WORDS_BOX, type Box, type Town } from "../radarWords";

const RAMPS: Record<string, Array<[number, string]>> = {
  rain: [[5, "#65ea67"], [19.3, "#22a638"], [30.7, "#005c04"], [36.4, "#c3ca14"], [45, "#d87404"], [50.7, "#c12201"], [65, "#7e0807"]],
  snow: [[5, "#8bebf6"], [45, "#0d2f3d"]],
};
const rgb = (h: string) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];

describe("makeClassifier", () => {
  const c = makeClassifier(RAMPS);
  it("reads a key colour back as its type and dBZ", () => {
    expect(c(...(rgb("#c3ca14") as [number, number, number]), 255)).toEqual({ kind: "rain", dbz: 36.4 });
    expect(c(...(rgb("#8bebf6") as [number, number, number]), 255)).toEqual({ kind: "snow", dbz: 5 });
  });
  it("skips clear pixels and colours no ramp comes near", () => {
    expect(c(101, 234, 103, 3)).toBeNull();
    expect(c(255, 255, 255, 255)).toBeNull();
  });
});

describe("cropFor", () => {
  it("covers the New England box in the frame's Mercator rows", () => {
    const c = cropFor([-82, 35, -54, 52], 2800, 2368);
    expect(c.box.west).toBeLessThanOrEqual(WORDS_BOX.west);
    expect(c.box.east).toBeGreaterThanOrEqual(WORDS_BOX.east);
    expect(c.box.north).toBeGreaterThanOrEqual(WORDS_BOX.north);
    expect(c.box.south).toBeLessThanOrEqual(WORDS_BOX.south);
    expect(c.box.west).toBeGreaterThan(WORDS_BOX.west - 0.02);
    expect(c.box.north).toBeLessThan(WORDS_BOX.north + 0.02);
    expect(c.sw).toBe(750);
  });
});

describe("inNewEngland", () => {
  it("knows New England from New York and Quebec", () => {
    expect(inNewEngland(-71.06, 42.36)).toBe(true);    // Boston
    expect(inNewEngland(-70.25, 43.66)).toBe(true);    // Portland
    expect(inNewEngland(-73.21, 44.48)).toBe(true);    // Burlington
    expect(inNewEngland(-73.75, 42.65)).toBe(false);   // Albany
    expect(inNewEngland(-73.57, 45.5)).toBe(false);    // Montréal
  });
});

// a 200 × 240 crop over southern New Hampshire and Massachusetts
const BOX: Box = { west: -72, east: -70, south: 42, north: 44 };
const W = 200, Hh = 240;
const col = (lon: number) => Math.round(((lon - BOX.west) / (BOX.east - BOX.west)) * W);
const row = (lat: number) => Math.round(((mercY(BOX.north) - mercY(lat)) / (mercY(BOX.north) - mercY(BOX.south))) * Hh);
/** pixels with `fills`: [west, south, east, north, colour] rectangles, later ones on top */
function image(fills: Array<[number, number, number, number, string]>) {
  const px = new Uint8ClampedArray(W * Hh * 4);
  for (const [w, s, e, n, hex] of fills) {
    const [r, g, b] = rgb(hex);
    for (let y = row(n); y < row(s); y++) for (let x = col(w); x < col(e); x++) { const o = (y * W + x) * 4; px[o] = r; px[o + 1] = g; px[o + 2] = b; px[o + 3] = 255; }
  }
  return wetGrid(px, W, Hh, makeClassifier(RAMPS), 6, BOX);
}
const TOWNS: Town[] = [
  { name: "Boston", position: [-71.07, 42.33], rank: 2 },
  { name: "Concord", position: [-71.54, 43.21], rank: 6 },
  { name: "Lowell", position: [-71.32, 42.64], rank: 7 },
  { name: "Portsmouth", position: [-70.76, 43.07], rank: 7 },
];

describe("radarSentence", () => {
  it("says so when the radar is clear", () => {
    expect(radarSentence(image([]), TOWNS)).toBe("No rain or snow on the radar.");
  });
  it("names the two towns farthest apart under an area, north first", () => {
    expect(radarSentence(image([[-71.75, 42.55, -71.2, 43.35, "#22a638"]]), TOWNS)).toBe("Light rain on the radar, from Concord to Lowell.");
  });
  it("reads strength from most of the area and calls out a heavy core", () => {
    const g = image([[-71.75, 42.55, -71.2, 43.35, "#c3ca14"], [-71.55, 42.85, -71.4, 43.05, "#c12201"]]);
    const [a] = wetAreas(g);
    expect(a.strength).toBe("Moderate");
    expect(a.heavyCore).toBe(true);
    expect(radarSentence(g, TOWNS)).toBe("Moderate rain on the radar, heavy in places, from Concord to Lowell.");
  });
  it("uses one town, or a direction from the nearest, when that is all there is", () => {
    expect(radarSentence(image([[-70.9, 42.95, -70.65, 43.2, "#8bebf6"]]), TOWNS)).toBe("Light snow on the radar, around Portsmouth.");
    expect(radarSentence(image([[-70.5, 43.6, -70.2, 43.9, "#22a638"]]), TOWNS)).toBe("Light rain on the radar, northeast of Portsmouth.");
  });
  it("speaks for New England, and says when the weather is only beyond it", () => {
    // a box over Quebec's Eastern Townships, north of the border: nothing in New England
    const QC: Box = { west: -73, east: -71, south: 45.2, north: 46.6 };
    const px = new Uint8ClampedArray(W * Hh * 4);
    for (let y = 40; y < 140; y++) for (let x = 40; x < 120; x++) { const o = (y * W + x) * 4; px[o] = 0x22; px[o + 1] = 0xa6; px[o + 2] = 0x38; px[o + 3] = 255; }
    const g = wetGrid(px, W, Hh, makeClassifier(RAMPS), 6, QC);
    expect(radarSentence(g, [{ name: "Sherbrooke", position: [-71.9, 45.4], rank: 8 }, { name: "Drummondville", position: [-72.48, 45.88], rank: 8 }]))
      .toMatch(/^No rain or snow over New England; light rain (around|from|north|south|east|west)/);
  });
  it("adds the next area as a second clause and ignores specks", () => {
    const g = image([[-71.75, 42.55, -71.2, 43.35, "#22a638"], [-70.9, 42.95, -70.65, 43.2, "#8bebf6"], [-70.3, 42.2, -70.27, 42.23, "#22a638"]]);
    expect(wetAreas(g).length).toBe(2);
    expect(radarSentence(g, TOWNS)).toBe("Light rain on the radar, from Concord to Lowell; light snow around Portsmouth.");
  });
});
