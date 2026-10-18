/**
 * The one icon family for the map chrome (Reed picked "C · Cyan signal", 2026-10-13, ballot PCCKah3RoG88qkFw28BWhr): every
 * control glyph is drawn on a 24-unit grid with one 1.6 px stroke, round caps and joins, no fills except play / pause. The
 * same family sits in the top widget (15 px), the map rail (19 px), the snow and radar bars (15 px) and the dock pills (13 px),
 * so nothing on the map mixes stroke weights any more. Add a glyph here, never an inline <svg>, so the family stays one.
 */
export type GlyphName =
  | "frame" | "coast" | "near" | "plus" | "minus" | "cube" | "swell" | "radar" | "snow" | "depth" | "pause" | "play"
  | "colours" | "cards" | "panel" | "breaks" | "charts" | "wind" | "temp" | "install" | "share" | "addbox" | "more" | "kebab"
  | "account" | "star" | "bell" | "mail" | "layers" | "search" | "back" | "close" | "cloud" | "cam" | "clock" | "chevron";

const PATHS: Record<GlyphName, string> = {
  frame: "M8 3H5a2 2 0 0 0-2 2v3M21 8V5a2 2 0 0 0-2-2h-3M3 16v3a2 2 0 0 0 2 2h3M16 21h3a2 2 0 0 0 2-2v-3M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0z",
  coast: "M12 21.5s-6.5-5.6-6.5-10.8a6.5 6.5 0 0 1 13 0c0 5.2-6.5 10.8-6.5 10.8zM14.3 10.7a2.3 2.3 0 1 1-4.6 0 2.3 2.3 0 0 1 4.6 0z",
  near: "M3 11l19-9-9 19-2-8-8-2z",
  plus: "M12 5v14M5 12h14",
  minus: "M5 12h14",
  cube: "M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16zM3.3 7 12 12l8.7-5M12 22V12",
  swell: "M2 7c2 0 2.5-2 5-2s3 2 5 2 2.5-2 5-2 3 2 5 2M2 12.5c2 0 2.5-2 5-2s3 2 5 2 2.5-2 5-2 3 2 5 2M2 18c2 0 2.5-2 5-2s3 2 5 2 2.5-2 5-2 3 2 5 2",
  radar: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0zM16.5 12a4.5 4.5 0 1 1-9 0 4.5 4.5 0 0 1 9 0zM12 12l6.4-6.4M12.6 12a.6.6 0 1 1-1.2 0 .6.6 0 0 1 1.2 0z",
  snow: "M2 12h20M12 2v22M20 16l-4-4 4-4M4 8l4 4-4 4M16 4l-4 4-4-4M8 20l4-4 4 4",
  depth: "M3 5c2 1.6 4 1.6 6 0s4-1.6 6 0 4 1.6 6 0M12 9v12M8.5 13h7M8.5 17h7",
  pause: "M6 5h4v14H6zM14 5h4v14h-4z",
  play: "M8 5.5v13a1 1 0 0 0 1.5.86l10.4-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z",
  colours: "M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.9 0 1.6-.7 1.6-1.7 0-.4-.2-.8-.4-1.1-.3-.3-.4-.7-.4-1.1 0-.9.7-1.7 1.7-1.7h2c3 0 5.5-2.5 5.5-5.5C22 6 17.5 2 12 2zM13.5 6.5h.01M17.5 10.5h.01M8.5 7.5h.01M6.5 12.5h.01",
  cards: "M4 6h3.5a1.5 1.5 0 0 1 1.5 1.5v9A1.5 1.5 0 0 1 7.5 18H4a1.5 1.5 0 0 1-1.5-1.5v-9A1.5 1.5 0 0 1 4 6zM10.75 6h3.5a1.5 1.5 0 0 1 1.5 1.5v9a1.5 1.5 0 0 1-1.5 1.5h-3.5a1.5 1.5 0 0 1-1.5-1.5v-9a1.5 1.5 0 0 1 1.5-1.5zM17.5 6H21a1.5 1.5 0 0 1 1.5 1.5v9A1.5 1.5 0 0 1 21 18h-3.5a1.5 1.5 0 0 1-1.5-1.5v-9A1.5 1.5 0 0 1 17.5 6z",
  panel: "M6 4h12a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3zM15 4v16M8 9.5l3 2.5-3 2.5",
  breaks: "M4 6h16M4 12h16M4 18h10",
  charts: "M3 3v18h18M7 14l4-5 4 3 5-7",
  wind: "M3 8.5h10.5a3 3 0 1 0-3-3M3 12.5h15a3 3 0 1 1-3 3M3 16.5h7",
  temp: "M14 14.76V4.5a2 2 0 0 0-4 0v10.26a4 4 0 1 0 4 0zM12 10.5v7",
  // the Install button (components/app/InstallButton.tsx): a phone taking the app in; then the browsers' own buttons its steps name
  install: "M8.5 2h7A2.5 2.5 0 0 1 18 4.5v15a2.5 2.5 0 0 1-2.5 2.5h-7A2.5 2.5 0 0 1 6 19.5v-15A2.5 2.5 0 0 1 8.5 2zM12 6v8.2M8.9 11.2l3.1 3.1 3.1-3.1M10.5 18.5h3",
  share: "M12 14.5V2.5M8.5 6 12 2.5 15.5 6M8 9.5H6.5A1.5 1.5 0 0 0 5 11v8.5A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5V11a1.5 1.5 0 0 0-1.5-1.5H16",
  addbox: "M7 3.5h10A3.5 3.5 0 0 1 20.5 7v10a3.5 3.5 0 0 1-3.5 3.5H7A3.5 3.5 0 0 1 3.5 17V7A3.5 3.5 0 0 1 7 3.5zM12 8v8M8 12h8",
  more: "M5 12h.01M12 12h.01M19 12h.01",
  kebab: "M12 5h.01M12 12h.01M12 19h.01",
  // Sign up (components/app/AccountButton.tsx): a person, and the sheet's two promises and its email way
  account: "M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0zM4.5 20.5c.9-3.6 4-5.8 7.5-5.8s6.6 2.2 7.5 5.8",
  star: "M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z",
  bell: "M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15zM10 20.5a2 2 0 0 0 4 0",
  mail: "M4.5 5h15A1.5 1.5 0 0 1 21 6.5v11a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5v-11A1.5 1.5 0 0 1 4.5 5zM3.5 6.5l8.5 6.5 8.5-6.5",
  // the phone layout (components/d, "D · A + C", Reed 2026-10-18): the Layers button, Places search, the sheet's back and close,
  // the Weather tab, a break's webcams, the time chip, a row that opens more
  layers: "M12 3 2.5 8 12 13l9.5-5L12 3zM2.5 12.5 12 17.5l9.5-5M2.5 16.5 12 21.5l9.5-5",
  search: "M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zM20 20l-4.6-4.6",
  back: "M15 5l-7 7 7 7",
  close: "M6 6l12 12M18 6 6 18",
  cloud: "M7 18a4.5 4.5 0 0 1-.6-8.96A6 6 0 0 1 18 9.5a4.25 4.25 0 0 1-.5 8.5H7z",
  cam: "M3.5 7h10a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2h-10a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2zM15.5 10.5l5-3v9l-5-3",
  clock: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0zM12 7v5l3 2",
  chevron: "M9 6l6 6-6 6",
};
/** the two transport glyphs are solid */
const FILLED: ReadonlySet<GlyphName> = new Set(["play", "pause"]);
/** the palette's paint dots are drawn as zero-length strokes with round caps: a touch wider so they read */
const DOTTED: ReadonlySet<GlyphName> = new Set(["colours"]);
/** the menu buttons' dots (••• and ⋮) are nothing but dots: wider still */
const DOTS: ReadonlySet<GlyphName> = new Set(["more", "kebab"]);

export default function Glyph({ name, size = 18, stroke = 1.6, className }: { name: GlyphName; size?: number; stroke?: number; className?: string }) {
  const filled = FILLED.has(name);
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill={filled ? "currentColor" : "none"} stroke={filled ? "none" : "currentColor"}
      strokeWidth={DOTS.has(name) ? stroke + 2 : DOTTED.has(name) ? stroke + 0.6 : stroke} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true" focusable="false">
      <path d={PATHS[name]} />
    </svg>
  );
}
