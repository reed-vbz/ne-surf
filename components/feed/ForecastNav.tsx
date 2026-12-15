"use client";
import { FACES, FACE_WORD, type Face } from "@/lib/faces";
import Icon from "./Icon";

export type NavProps = {
  face: Face;
  select: (face: Face) => void;
  openFeed: () => void;
  className?: string;
  noSnow?: boolean;
  onKeyDown?: React.KeyboardEventHandler<HTMLElement>;
  inactive?: boolean;
};

export default function ForecastNav({ face, select, openFeed, className, noSnow, onKeyDown, inactive }: NavProps) {
  return (
    <nav data-current={face} inert={inactive} aria-label="Forecast" className={className ? "forecast-tabs " + className : "forecast-tabs"} onKeyDown={onKeyDown}>
      {FACES.map((f) => (
        <button
          key={f}
          type="button"
          data-face={f}
          aria-pressed={face === f}
          disabled={noSnow && f === "snow"}
          onClick={() => select(f)}
        >
          <Icon name={FACE_WORD[f] as "Surf" | "Snow" | "Weather"} />
          <span>{FACE_WORD[f]}</span>
        </button>
      ))}
      <button type="button" onClick={openFeed}>
        <Icon name="Saved" />
        <span>My feed</span>
      </button>
    </nav>
  );
}

export function openSaved(href = "/") {
  const url = new URL(href, window.location.origin);
  url.searchParams.set("saved", "1");
  window.history.pushState(null, "", url);
}
