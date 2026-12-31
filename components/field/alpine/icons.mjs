// Nor'easter-style monochrome strokes. The orange section of each symbol
// highlights the corresponding part of a mountain even at small sizes.
const strokes = {
  ride: "M4 15.5 19.3 21a3 3 0 0 0 3.3-.9M7 16.6l5.8-4-4.6-2.3 4-5.2 2.6 4.4 4.2 1.2m-3.6-1L5 9.2M18 2.1a1.65 1.65 0 1 0 .01 3.3A1.65 1.65 0 0 0 18 2.1M2 20.8l3.2 1.1",
  mountain: "M2 20 9.5 5l4.2 7 3.1-4.4L22 20ZM7.2 9.7l2.5 1.7 2.3-2.1",
  range: "M2 19 10 4l5.7 9 2.2-3.5L22 19ZM8 19l5.3-9.7M7.2 9.6l2.5 1.9 2.6-2.8",
  peak: "M3 19 12 4l9 15ZM8.5 10l3.5 2 3.4-2",
  arrow: "M5 19 19 5M7 5h12v12",
  down: "m5 9 7 7 7-7",
  info: "M12 11v6m0-10v.25M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0",
  ice: "M12 2v20M3.34 7l17.32 10M3.34 17 20.66 7M9 4l3 3 3-3M9 20l3-3 3 3M3.6 10.2l3.7-1L6 5.5m12 13-1.3-3.7 3.7-1m-16.8 0 3.7 1L6 18.5m12-13-1.3 3.7 3.7 1",
  contour:
    "M3 16C1 10 8 3 15 3s8 10 6 14-15 7-18-1Zm3.1-1.5C5 10 11 6 15.6 6s4.8 7 2.5 9.2S7.1 18.8 6.1 14.5Zm4-1.6c.2-1.9 3.1-4.1 4.5-3.4s1.5 4.2-.7 4.6-4 .2-3.8-1.2Z",
  aerial: "M2.5 5.5 9 3l6 3 6.5-2.5v15L15 21l-6-3-6.5 2.5zM9 3v15m6 3V6",
  route:
    "M6 18h10.5a3.5 3.5 0 0 0 0-7H8a3 3 0 0 1 0-6h8m-9 13a2.2 2.2 0 1 1-4.4 0 2.2 2.2 0 1 1 4.4 0M20.5 5a2.2 2.2 0 1 1-4.4 0 2.2 2.2 0 1 1 4.4 0",
  stack: "m2.5 7 9.5-5 9.5 5-9.5 5zM3 12l9 5 9-5M3 17l9 5 9-5",
  plus: "M12 4v16M4 12h16",
  minus: "M4 12h16",
  close: "M5 5l14 14M5 19 19 5",
  expand: "M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6",
  shrink: "M3 9h6V3m6 0v6h6m0 6h-6v6m-6 0v-6H3",
  undo: "m8 5-5 5 5 5m-5-5h12a5 5 0 1 1 0 10h-3",
  bearing: "M2.5 5 9 3l6 2 6.5-2v16L15 21l-6-2-6.5 2ZM9 3v4m6-2v3M9 16v3m6-2v4M12 8l3.6 7-3.6-1.6L8.4 15Z",
  check: "m4 12 5 5 11-11",
  fly: "M3 11 21 3l-8 18-2-8-8-2Zm8 2L21 3",
  move: "M2 12h20M12 2v20M5 9l-3 3 3 3M9 5l3-3 3 3m4 4 3 3-3 3m-4 4-3 3-3-3",
  focus: "M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0M12 2v5m0 10v5M2 12h5m10 0h5",
  lock: "M5 10h14v11H5zM8 10V7a4 4 0 1 1 8 0v3m-4 4v3",
  unlock: "M5 10h14v11H5zm3 0V7a4 4 0 0 1 8-1m-4 8v3",
  orbit:
    "M2.5 12c0-3.3 4.2-6 9.5-6s9.5 2.7 9.5 6-4.2 6-9.5 6H8m3-3-3.7 3 3.7 3M5 16c-1.6-1-2.5-2.4-2.5-4m7 0h5m-2.5-2.5v5",
  play: "M6 3.8 20.5 12 6 20.2Z",
  pause: "M9 5v14m6-14v14",
  sun: "M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5",
  eye: "M2 12C7 3 17 3 22 12 17 21 7 21 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
  plusSmall: "M7 12h10M12 7v10",
  next: "m9 5 7 7-7 7",
};
const bands = {
  summit: "M7 10.5 12 2l5 8.5-5-1.9Z",
  mid: "M6.9 11.6 12 10l5.1 1.6 2.7 4.6L12 14l-7.8 2.2Z",
  base: "M3.4 17.6 12 15.4l8.6 2.2 1.9 3.4h-21Z",
};
export function icon(k) {
  const s = bands[k]
    ? '<path d="M1.5 21 12 2l10.5 19ZM8 10l4-1.5 4 1.5M4.7 16l7.3-2 7.3 2"/><path class="band" d="' +
      bands[k] +
      '"/>'
    : '<path d="' + strokes[k] + '"/>';
  return (
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="' +
    (bands[k] ? "1.15" : "1.7") +
    '" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">' +
    s +
    "</svg>"
  );
}
