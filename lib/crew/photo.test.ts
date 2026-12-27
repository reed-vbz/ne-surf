import { describe, expect, it, vi } from "vitest";
import { cropWindow, decodePhoto, encodePhoto, initialFrame, photoLength } from "./photo";
import { saveProfile } from "./contracts";

vi.mock("server-only", () => ({}));

describe("profile thumbnails", () => {
  it("keeps RGB only and fits even the complete photo update within the 256 KiB request budget", () => {
    const source = Uint8ClampedArray.from({ length: photoLength }, (_, i) => i % 256);
    const rgb = encodePhoto(source);
    const payload = saveProfile.parse({ display_name: "A member", avatar_rgb: rgb, bio: "☃".repeat(400) });
    expect(Buffer.byteLength(JSON.stringify(payload))).toBeLessThan(256 * 1024);
    const actual = decodePhoto(rgb);
    expect(actual.every((v, i) => v === (i % 4 === 3 ? 255 : source[i]))).toBe(true);
    expect(() => encodePhoto(source.slice(4))).toThrow();
    expect(() => decodePhoto(rgb.slice(1))).toThrow();
  });
  it("rejects paths, URLs, image containers and malformed pixel data", () => {
    const input = { display_name: "A" };
    expect(saveProfile.safeParse({ ...input, avatar_path: "/avatar.png" }).success).toBe(false);
    for (const value of ["https://example.com/avatar", "data:image/png;base64,AA==", "a".repeat(photoLength + 1),
      "/".repeat(photoLength - 1) + "!", 0]) {
      expect(saveProfile.safeParse({ ...input, avatar_rgb: value }).success).toBe(false);
    }
    expect(saveProfile.safeParse({ ...input, avatar_rgb: null }).success).toBe(true);
  });
  it("keeps all zoom and pan edges inside portrait and landscape camera photos", () => {
    expect(cropWindow(900, 600, initialFrame)).toEqual({ left: 150, top: 0, size: 600 });
    for (const [w, h] of [[600,900],[900,600],[500,500]]) {
      for (const pos of [-50,0,50]) {
        const { left, top, size } = cropWindow(w, h, { zoom: 2, x: pos, y: -pos });
        expect(left >= 0 && top >= 0 && left + size <= w && top + size <= h).toBe(true);
      }
    }
  });
});
