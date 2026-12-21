import { settleSheet } from "../ui/sheetMotion";
import { portrait, pullPanel } from "./gestures";
import { useRef, type MouseEvent, type PointerEvent } from "react";

// A tap still activates the control underneath. Once dragging, keep the
// gesture until release, even if the finger leaves the moving header.
export function usePanelDrag(expanded: boolean, toggle: () => void) {
  const start = useRef<{ id: number; y: number; x: number; at: number; offset: number } | null>(null);
  const dragged = useRef(false);
  function end(e: PointerEvent<HTMLElement>) {
    if (start.current?.id !== e.pointerId) return;
    const dy = (e.clientY - start.current.y) * (expanded ? -1 : 1);
    const change = e.type === "pointerup" && dragged.current && settleSheet(dy, e.timeStamp - start.current.at);
    start.current = null;
    pullPanel(e.currentTarget);
    if (change) toggle();
  }
  return {
    onPointerDown(e: PointerEvent<HTMLElement>) {
      if (!e.isPrimary || e.button !== 0 || !matchMedia(portrait).matches) return;
      dragged.current = false;
      e.currentTarget.setPointerCapture(e.pointerId);
      const fold = e.currentTarget.closest(".storm-panel")?.querySelector(".storm-fold");
      const visible = fold?.getBoundingClientRect().height ?? 0;
      const total = fold?.firstElementChild?.getBoundingClientRect().height ?? 0;
      const offset = expanded ? visible : Math.max(0, total - visible);
      if (offset > 0.5) pullPanel(e.currentTarget, offset);
      start.current = { id: e.pointerId, y: e.clientY, x: e.clientX, at: e.timeStamp, offset };
    },
    onPointerMove(e: PointerEvent<HTMLElement>) {
      const origin = start.current;
      if (origin?.id !== e.pointerId) return;
      const dy = (e.clientY - origin.y) * (expanded ? -1 : 1);
      if (Math.hypot(dy, e.clientX - origin.x) < 5 && !dragged.current) return;
      dragged.current = true;
      pullPanel(e.currentTarget, origin.offset + dy);
    },
    onPointerUp: end,
    onPointerCancel: end,
    onLostPointerCapture: end,
    onClickCapture(e: MouseEvent<HTMLElement>) {
      if (e.detail && dragged.current) {
        e.preventDefault();
        e.stopPropagation();
      }
    },
  };
}

export function MapGrip({ expanded, toggle }: { expanded: boolean; toggle: () => void }) {
  const drag = usePanelDrag(expanded, toggle);
  return (
    <button
      className="storm-grip"
      aria-label={expanded ? "Pull up to restore forecast" : "Pull down to enlarge map"}
      aria-expanded={expanded}
      {...drag}
      onClick={toggle}
    >
      <span />
    </button>
  );
}
