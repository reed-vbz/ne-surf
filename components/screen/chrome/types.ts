import type { ReactNode } from "react";
import type { ScreenHandlers, ScreenModel } from "../OverviewScreen";
import type { Face } from "@/lib/faces";
import type { SnowCard } from "./SnowCardBody";

/**
 * Everything a top-chrome layout gets. A layout owns only the top of the screen; the map rail (right), the webcam viewer, the
 * forecast drawer and the bottom panels are shared and are placed from --nesurf-top, which is set from the BOTTOM edge of the
 * element given `topRef` (so attach it to whatever the rest of the screen must clear).
 */
export interface ChromeProps {
  /** days[i]: name ("TUE"), range ("~5 ft", the day's best surf), ft, tp/dp (dominant swell period, direction it comes from),
   *  rating, meta ("8 s E swell"), tierColor (rating colour), filled (has data), active; selectedIndex = the chosen day;
   *  dateLabel ("TUE, SEPT 29") */
  m: ScreenModel;
  feedHref?: string;
  localPlace?: { name: string; value: string };
  /** onPrev / onNext / onPickDay(i) choose the day; onForecast toggles the spot forecast drawer; onStar stars the break */
  h: ScreenHandlers;
  /** the selected time as a <details className="nesurf-status"> pill whose popover holds the data details (render it once, anywhere) */
  status?: ReactNode;
  /** the day cards (DayCards), shown beside or under the card on wide screens; absent on phones (the week sheet has them) and in reference mode */
  timeline?: ReactNode;
  /** there is a week to show (on a phone it opens as a sheet through onWeek) */
  hasWeek: boolean;
  phone: boolean;
  weekOpen: boolean;
  onWeek: () => void;
  graphOpen: boolean;
  toggleGraph: () => void;
  forecastOpen: boolean;
  /** data or an hour's grids are loading: show a quiet progress hint */
  loading: boolean;
  topRef: (el: HTMLElement | null) => void;
  /** swell chart colour option (a PALETTES id from components/map/swellChartLook: SWELL_THEMES lists the offered ones; hsCss(ft, palette)
   *  gives the exact colour the map paints a wave height); onPalette recolours the map and the widget together */
  palette: string;
  onPalette: (id: string) => void;
  /** the app's face (lib/faces.ts): Surf · Snow · Weather, a row of text tabs under the header; onFace switches it (the map
   *  applies the face's layers; the camera, the places and the clock never move) */
  face: Face;
  onFace: (f: Face) => void;
  /** on the Snow face: the card's body becomes the snow headline (SnowCardBody.tsx); null = the surf body on every face */
  snow?: SnowCard | null;
}
