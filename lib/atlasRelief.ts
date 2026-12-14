// Derived from AWS Terrain Tiles (Terrarium, z8). Same Mercator crop on
// both surfaces, underneath the detailed terrain tiles while they arrive.
const x = 19414, y = 23508, w = 784, h = 820, world = 256 * 2 ** 8;
const lon = (px: number) => px * 360 / world - 180;
const lat = (py: number) => Math.atan(Math.sinh(Math.PI * (1 - 2 * py / world))) * 180 / Math.PI;
const bounds: [number, number, number, number] = [lon(x), lat(y + h), lon(x + w), lat(y)];
export const relief = { x, y, w, h, bounds, url: "/atlas/relief.webp" };
