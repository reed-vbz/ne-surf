import {
  useEffect,
  useRef,
  useState,
  type PointerEvent,
  type MouseEvent,
  type Dispatch,
  type SetStateAction,
} from "react";
import {
  portrait,
  snapDistance,
  pullPanel,
  moveCamera,
  navigate,
  type Camera,
  type Point,
} from "./gestures";

type Contact = PointerEvent<HTMLDivElement>;
export function useMapTouch(
  setCamera: Dispatch<SetStateAction<Camera>>,
  scale: number,
  expanded: boolean,
  toggle: () => void,
) {
  const points = useRef(new Map<number, Point>());
  const center = useRef<Point>([0, 0]);
  const previousTap = useRef<{ time: number; p: Point } | null>(null);
  const active = useRef<"tap" | "move" | "pull">("tap");
  const pull = useRef(false);
  const lastPull = useRef<Point>([0, 0]);
  const frame = useRef(0);
  const pending = useRef<Array<(c: Camera) => Camera>>([]);
  const [moving, setMoving] = useState(false);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  function commit() {
    frame.current = 0;
    // A new pointer event can arrive after RAF but before React commits the
    // previous frame. Compose from React's latest state, never a render snapshot.
    const batch = pending.current;
    pending.current = [];
    if (batch.length)
      setCamera((c) => batch.reduce((current, step) => step(current), c));
  }
  function schedule(step: (c: Camera) => Camera) {
    pending.current.push(step);
    if (!frame.current) frame.current = requestAnimationFrame(commit);
  }
  function zoom(factor: number, p: Point = [0, 0]) {
    schedule((c) => navigate(c, scale, p, p, factor));
  }
  function position(e: Contact): Point {
    return [e.clientX - center.current[0], e.clientY - center.current[1]];
  }
  function down(e: Contact) {
    if (e.button !== 0 || (e.target as Element).closest(".storm-key button"))
      return;
    const pts = points.current;
    if (pts.size >= 2) return;
    if (!pts.size) {
      const box = e.currentTarget.parentElement!.getBoundingClientRect();
      center.current = [box.left + box.width / 2, box.top + box.height / 2];
      active.current = "tap";
      pull.current =
        !expanded &&
        e.pointerType === "touch" &&
        matchMedia(portrait).matches &&
        e.clientY > box.bottom - 44 &&
        !(e.target as Element).closest("button");
    } else {
      if (active.current === "pull") {
        // A second contact converts the pull into a pinch at the finger's current position.
        for (const id of pts.keys()) pts.set(id, lastPull.current);
      }
      active.current = "move";
      previousTap.current = null;
      pullPanel(e.currentTarget);
      // Capture on the permanent surface, even if the first finger began on
      // a marker which is about to disappear from the collision layout.
      for (const id of pts.keys()) e.currentTarget.setPointerCapture(id);
    }
    pts.set(e.pointerId, position(e));
    if (!(e.target as Element).closest("button") || pts.size > 1)
      e.currentTarget.setPointerCapture(e.pointerId);
  }
  function move(e: Contact) {
    const pts = points.current,
      old = pts.get(e.pointerId);
    if (!old) return;
    const next = position(e);
    const dx = next[0] - old[0],
      dy = next[1] - old[1];
    if (active.current === "tap") {
      if (Math.hypot(dx, dy) < 5) return;
      active.current =
        pull.current && dy > Math.abs(dx) * 1.8 ? "pull" : "move";
      previousTap.current = null;
      e.currentTarget.setPointerCapture(e.pointerId);
    }
    if (active.current === "pull") {
      lastPull.current = next;
      pullPanel(e.currentTarget, dy);
      return;
    }
    const other =
      pts.size === 2
        ? [...pts].find(([id]) => id !== e.pointerId)?.[1]
        : undefined;
    pts.set(e.pointerId, next);
    setMoving(true);
    schedule((c) => moveCamera(c, scale, old, next, other));
  }
  function finish(e: Contact) {
    const pts = points.current,
      old = pts.get(e.pointerId);
    if (
      !old ||
      (e.type === "lostpointercapture" && e.target !== e.currentTarget)
    )
      return;
    pts.delete(e.pointerId);
    if (pts.size) return;
    cancelAnimationFrame(frame.current);
    commit();
    setMoving(false);
    const released = e.type === "pointerup";
    if (active.current === "pull") {
      pullPanel(e.currentTarget);
      if (released && position(e)[1] - old[1] >= snapDistance) toggle();
    }
    if (
      active.current === "tap" &&
      released &&
      !(e.target as Element).closest("button")
    ) {
      const last = previousTap.current;
      if (
        last &&
        e.timeStamp - last.time < 330 &&
        Math.hypot(last.p[0] - old[0], last.p[1] - old[1]) < 28
      ) {
        zoom(1.8, old);
        previousTap.current = null;
      } else previousTap.current = { time: e.timeStamp, p: old };
    } else previousTap.current = null;
  }
  function click(e: MouseEvent) {
    if (active.current !== "tap" && e.detail) e.stopPropagation();
  }
  return {
    moving,
    zoom,
    handlers: {
      onPointerDown: down,
      onPointerMove: move,
      onPointerUp: finish,
      onLostPointerCapture: finish,
      onPointerCancel: finish,
      onClickCapture: click,
    },
  };
}
