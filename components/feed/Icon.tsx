const icons = {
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
      strokeWidth="1.85"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={icons[name]} />
    </svg>
  );
}
