import { pullPanel } from "./gestures";
import { useRef, type PointerEvent } from "react";

export function MapGrip({ expanded, toggle }: { expanded: boolean; toggle: () => void }) {
  const start = useRef<number | null>(null);
  const dragged = useRef(false);
  function distance(e: PointerEvent) {
    return (e.clientY - (start.current ?? e.clientY)) * (expanded ? -1 : 1);
  }
  function end(e: PointerEvent<HTMLButtonElement>) {
    if (!e.isPrimary || start.current === null) return;
    const change = e.type === "pointerup" && distance(e) >= 32;
    start.current = null;
    pullPanel(e.currentTarget);
    if (change) toggle();
  }
  return (
    <button
      className="storm-grip"
      aria-label={expanded ? "Pull up to restore forecast" : "Pull down to enlarge map"}
      aria-expanded={expanded}
      onPointerDown={(e) => {
        if (!e.isPrimary || e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        start.current = e.clientY;
        dragged.current = false;
      }}
      onPointerMove={(e) => {
        if (!e.isPrimary || start.current === null) return;
        const dy = distance(e);
        if (Math.abs(dy) > 4) dragged.current = true;
        pullPanel(e.currentTarget, dy, 32);
      }}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onClick={(e) => {
        if (!e.detail || !dragged.current) toggle();
      }}
    >
      <span />
    </button>
  );
}
