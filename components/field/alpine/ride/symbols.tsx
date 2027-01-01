const lines = {
  lift: "M2 8 22 2M12 5v5m-6 2v5h11m1-4-3-3h-3l-2 4 5 1 4 4M5 21h13q3 0 4-2M9 9a1.5 1.5 0 1 0 .01 3A1.5 1.5 0 0 0 9 9Z",
  silent: "M3 9h4l5-4v14l-5-4H3zM16 9l6 6m0-6-6 6",
  sound: "M3 9h4l5-4v14l-5-4H3zM16 8a6 6 0 0 1 0 8M19 5a10.5 10.5 0 0 1 0 14",
  map: "M3 5l6-2 6 2 6-2v16l-6 2-6-2-6 2V5M9 3v16m6-14v16",
  sun: "M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4M18 18l1.4 1.4M5 19l1.4-1.4M18 6l1.4-1.4M12 7a5 5 0 1 0 .01 10A5 5 0 0 0 12 7Z",
  sunset: "M2 15h20M4 19h16M7 15a5 5 0 0 1 10 0M12 3v4M3 7l2 2m14 0 2-2",
  snow: "M12 2v20m-3-3 3-2 3 2M9 5l3 2 3-2M3.3 7l17.4 10M3.3 17 20.7 7M4 10l4-.4L7 6m0 12 1-3-4-1m16 0-4 .5 1 3.5m0-12-1 3.5 4 .5",
  flight: "M3 12 21 3 12 21l-2-8-7-1ZM10 13 21 3",
  share: "M12 3v12m-5-7 5-5 5 5M6 11H4v10h16V11h-2",
  close: "M5 5 19 19M19 5 5 19",
  back: "m14 5-7 7 7 7",
  forward: "m9 5 7 7-7 7",
  down: "m5 9 7 7 7-7",
  up: "m5 15 7-7 7 7",
  ski: "M3 15l16 6q2 .6 3-1M7 16l6-4-5-2 4-5 3 4 5 1m-5-1L5 9M18 2a1.7 1.7 0 1 0 .01 3.4A1.7 1.7 0 0 0 18 2ZM2 20l3 1",
  board:
    "M2 14q0 2 4 3.4l12 4q3 1 4-1.7M6 17l4-4-3-4 4-3 5 5 5-1M7 9l-5 1m9-4 3 6-2 2 4 6M15 2a1.7 1.7 0 1 0 .01 3.4A1.7 1.7 0 0 0 15 2Z",
  jacket: "M7 4l3-2h4l3 2 3 2 2 11-3 1-2-7v10H7V11l-2 7-3-1L4 6l3-2Zm1-1 4 4 4-4M12 7v14",
  pov: "M2 9q0-3 3-3h14q3 0 3 3v5l-2 3h-4l-3-3h-2l-3 3H4l-2-3V9Zm4 2 2-2m8 2 2-2",
  view: "M4 9V5h4m8 0h4v4m0 6v4h-4M8 19H4v-4M8 12a4 4 0 1 0 8 0 4 4 0 1 0-8 0",
  play: "M7 4v16l13-8Z",
  pause: "M8 5v14m8-14v14",
  again: "M4 10a8.5 8.5 0 1 1 1.3 7M4 5v5h5",
  flag: "M5 21V4q4-2 8 0t7 0v10q-4 2-8 0t-7 0",
  tick: "m4 12 5 5L20 6",
  route:
    "M6 5h10a3.5 3.5 0 0 1 0 7H8a3.5 3.5 0 0 0 0 7h10M6 3a2 2 0 1 0 0 4 2 2 0 0 0 0-4Zm12 14a2 2 0 1 0 0 4 2 2 0 0 0 0-4Z",
  summit: "M2 20 11 3l5 10 2-3 4 10ZM7 11l3 1 3-2 2 1",
  hop: "M5 17q5-15 14 0m-4-1 4 1 1-4M4 21h16",
  brake: "M4 9l8 6 8-6M4 4l8 6 8-6M4 20h16",
  tuck: "m4 19 8-7 8 7M4 12l8-7 8 7",
  rotate: "M3 11c0-6 18-6 18 0 0 4-10 6-16 3m3-2-3 2 2 4M12 3v18",
  star: "m12 3 3 6 6.5 1-4.7 4.6L18 21l-6-3-6 3 1.2-6.4L2.5 10 9 9Z",
  time: "M9 3h6m-3 3a7.8 7.8 0 1 0 .01 15.6A7.8 7.8 0 0 0 12 6ZM12 9v5l3 1",
};
export function Symbol({ name }: { name: keyof typeof lines }) {
  return (
    <svg
      aria-hidden="true"
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill={name === "play" ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth={name === "pause" ? 3.2 : 1.8}
      strokeLinejoin="round"
      strokeLinecap="round"
    >
      <path d={lines[name]} />
    </svg>
  );
}
