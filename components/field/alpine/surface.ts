import type { RefObject } from "react";

type Kind = "alpine" | "map";
export type Surfaces = Partial<Record<Kind, HTMLCanvasElement>>;

// Each renderer owns a different set of WebGL options. Keep one drawing
// surface per renderer for this map's lifetime. Replacing the mountain's
// data must not allocate another context while WebKit waits for GC.
export function mountSurface(host: HTMLElement, pool: RefObject<Surfaces>, kind: Kind, name?: string) {
  const slots = pool.current;
  const canvas = (slots[kind] ??= document.createElement("canvas"));
  if (kind === "alpine") {
    canvas.dataset.role = "gl";
    canvas.className = "f-ink";
    canvas.setAttribute("role", "application");
    canvas.setAttribute(
      "aria-label",
      "3D terrain at " +
        name +
        ". Drag to rotate. Pinch or press plus and minus to zoom. Shift drag to pan. Home to reset. Double tap to measure slope.",
    );
    canvas.tabIndex = 0;
  } else {
    canvas.setAttribute("aria-hidden", "true");
  }
  host.prepend(canvas);
  return {
    canvas,
    detach(failed = false) {
      canvas.remove();
      canvas.width = canvas.height = 1;
      if (failed && slots[kind] === canvas) delete slots[kind];
    },
  };
}
