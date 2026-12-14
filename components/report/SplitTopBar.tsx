"use client";
/** The split view's top bar: the name, the three faces, the Places search and the data status, on one solid strip. */
import type { ReactNode } from "react";
import { FACES, FACE_WORD, type Face } from "@/lib/faces";
import "./split.css";

export default function SplitTopBar({ face, onFace, placesOpen, onPlaces, status }: { face: Face; onFace: (f: Face) => void; placesOpen: boolean; onPlaces: () => void; status?: ReactNode }) {
  return (
    <header className="sv sv-top">
      <div className="sv-logo">NOR’EASTER</div>
      <div className="sv-tabs" role="radiogroup" aria-label="Forecast type">
        {FACES.map((f) => <button key={f} type="button" role="radio" aria-checked={f === face} onClick={() => onFace(f)}>{FACE_WORD[f].charAt(0) + FACE_WORD[f].slice(1).toLowerCase()}</button>)}
      </div>
      <button type="button" className="sv-search" aria-expanded={placesOpen} onClick={onPlaces}>
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
        <span>Search breaks and mountains</span>
      </button>
      <span className="sv-top-sp" />
      {status}
    </header>
  );
}
