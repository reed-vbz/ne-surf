// One short-lived, non-interactive still. A normal WebGL back buffer isn't
// retained after compositing, so copy it *inside* the last unrefined frame.
// No extra GL context, terrain draw loop, or persistent second surface.
export function stillSize(width, height, compact) {
  const max = compact ? 825000 : 2260000;
  const scale = Math.min(1, Math.sqrt(max / (width * height)));
  return [Math.max(1, Math.floor(width * scale)), Math.max(1, Math.floor(height * scale))];
}

function sameView(a, b) {
  return (
    b && a.w === b.w && a.h === b.h && a.eye.every((v, i) => v === b.eye[i] && a.forward[i] === b.forward[i])
  );
}

export function ridgeReveal(surface, coarse = false) {
  let frame = null;
  function discard() {
    if (!frame) return;
    const { image, animation } = frame;
    frame = null;
    if (animation) {
      animation.onfinish = animation.oncancel = null;
      animation.cancel();
    }
    image.remove();
    image.width = image.height = 1;
  }
  function capture(view) {
    if (!view || !surface.animate || !surface.width || !surface.height) return;
    discard();
    const image = surface.ownerDocument.createElement("canvas");
    frame = { image, view, animation: null };
    try {
      [image.width, image.height] = stillSize(surface.width, surface.height, coarse || view.w < 820);
      const context = image.getContext("2d", { alpha: false });
      if (!context) return discard();
      context.drawImage(surface, 0, 0, image.width, image.height);
      image.setAttribute("aria-hidden", "true");
    } catch {
      // On constrained devices use the new survey directly.
      discard();
    }
  }
  function present(view) {
    if (!frame) return;
    if (!sameView(frame.view, view)) return discard();
    if (frame.animation) return;
    try {
      surface.after(frame.image);
      const fade = frame.image.animate([{ opacity: 1 }, { opacity: 0 }], {
        duration: 220,
        easing: "ease-in-out",
        fill: "forwards",
      });
      frame.animation = fade;
      fade.onfinish = fade.oncancel = () => {
        if (frame?.animation === fade) discard();
      };
    } catch {
      discard();
    }
  }
  return { capture, present, discard };
}
