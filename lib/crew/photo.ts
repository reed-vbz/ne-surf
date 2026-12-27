// The server only accepts a bounded square of pixels, never the original
// photo, its metadata, an object path or arbitrary HTML/SVG.
export const photoSide = 192;
export const photoLength = photoSide * photoSide * 4;

export function encodePhoto(pixels: Uint8ClampedArray) {
  if (pixels.length !== photoLength) throw new Error("Unexpected photo size");
  const rgb = new Uint8Array(photoSide * photoSide * 3);
  for (let i = 0, j = 0; i < pixels.length; i += 4) {
    rgb[j++] = pixels[i];
    rgb[j++] = pixels[i + 1];
    rgb[j++] = pixels[i + 2];
  }
  let value = "";
  for (let i = 0; i < rgb.length; i += 8192) value += String.fromCharCode(...rgb.subarray(i, i + 8192));
  return btoa(value);
}

export function decodePhoto(photo: string) {
  if (photo.length !== photoLength) throw new Error("Unexpected photo size");
  const bytes = atob(photo);
  if (bytes.length !== photoSide * photoSide * 3) throw new Error("Unexpected pixel count");
  const pixels = new Uint8ClampedArray(photoLength);
  for (let i = 0, j = 0; i < bytes.length; i += 3) {
    pixels[j++] = bytes.charCodeAt(i);
    pixels[j++] = bytes.charCodeAt(i + 1);
    pixels[j++] = bytes.charCodeAt(i + 2);
    pixels[j++] = 255;
  }
  return pixels;
}

export interface PhotoFrame { x: number; y: number; zoom: number }
export const initialFrame: PhotoFrame = { x: 0, y: 0, zoom: 1 };

// Offsets are measured in view widths, independent of the phone's scale.
export function cropWindow(width: number, height: number, frame: PhotoFrame) {
  const side = Math.min(width, height) / frame.zoom;
  const maxX = (width - side) / 2;
  const maxY = (height - side) / 2;
  return {
    size: side,
    left: Math.max(0, Math.min(2 * maxX, maxX - frame.x * side)),
    top: Math.max(0, Math.min(2 * maxY, maxY - frame.y * side)),
  };
}
