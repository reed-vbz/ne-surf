const icons = {
  cam: "M4 5h10a2 2 0 012 2v10a2 2 0 01-2 2H4a2 2 0 01-2-2V7a2 2 0 012-2ZM16 10l6-4v12l-6-4Z",
  expand: "M8 3H3v5 M16 3h5v5 M3 16v5h5 M21 16v5h-5",
  tide: "M7 3v11m-4-4 4 4 4-4M17 15V4m-4 4 4-4 4 4M2 20Q4 18 7 20T12 20T17 20T22 20",
  gauge: "M4 18a10 10 0 1 1 16 0M12 13l4-5M5 12H3M21 12h-2M12 4V2M7 7 5 5M17 7l2-2",
  thermo: "M9 14V5a3 3 0 0 1 6 0v9a5 5 0 1 1-6 0M12 10v8M18 5h3M18 9h2",
  adjust: "M3 7h10M17 7h4M3 17h4M11 17h10M17 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0M11 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0",
  target: "M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0M12 1v6M12 17v6M1 12h6M17 12h6",
  layers: "M2 7l10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5",
  plus: "M12 5v14M5 12h14",

  Surf: "M2 8Q4 6 7 8T12 8T17 8T22 8M2 13Q4 11 7 13T12 13T17 13T22 13M2 18Q4 16 7 18T12 18T17 18T22 18",
  Snow: "M12 2V22M3.34 7L20.66 17M3.34 17L20.66 7M9 4L12 7L15 4M9 20L12 17L15 20M4 11L8 9L8 5M16 5V9L20 11M4 13L8 15V19M16 19V15L20 13",
  Weather:
    "M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4M19 5l-1.4 1.4M5 19l1.4-1.4M19 19l-1.4-1.4M17 12a5 5 0 1 1-10 0a5 5 0 1 1 10 0",
  Saved: "M12 2l3 6.5 7 1-5 5 .99 7-5.99-3.4-6 3.4 1-7-5-5 7-1Z",
  find: "M16 10a6.7 6.7 0 1 1-13.4 0 6.7 6.7 0 1 1 13.4 0M14.5 14.5L21 21",
  map: "M2 5l6-3 8 3 6-3v17l-6 3-8-3-6 3ZM8 2v17M16 5v17",
  down: "M5 9l7 7 7-7",
  next: "M9 5l7 7-7 7",
  close: "M5 5l14 14M5 19L19 5",
  wind: "M2 8h10a3 3 0 1 0-3-3M2 12h17a2.5 2.5 0 1 0-2.5-2.5M4 16h9a3 3 0 1 1-3 3",
  peak: "M2 20l8-16 5 9 3-5 5 12ZM7 10l3 2 2-1",
  clock: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 6v6l4 2",
  info: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 11v6M12 7v.5",
};
export default function Icon({ name }: { name: keyof typeof icons }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={icons[name]} />
    </svg>
  );
}
