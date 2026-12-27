// One listener per event also covers portal dialogs and map controls created
// outside React. Only decorate the control. Activation stays entirely native.
export function controlFeedback() {
  const events = new AbortController();
  const options = { capture: true, passive: true, signal: events.signal };
  let active: HTMLElement | null = null;
  let pointer: number | null = null;
  let started = 0;
  let timer: number | undefined;

  function clear() {
    if (timer !== undefined) window.clearTimeout(timer);
    timer = undefined;
    active?.removeAttribute("data-contact");
    active = null;
    pointer = null;
  }

  function press(target: EventTarget | null, id: number | null) {
    clear();
    if (!(target instanceof Element)) return;
    const control = target.closest<HTMLElement>('button, a[href], summary, [role="button"]');
    if (!control || control.matches(':disabled, [aria-disabled="true"], [aria-busy="true"], .vs-pin')) return;
    active = control;
    pointer = id;
    started = performance.now();
    control.setAttribute("data-contact", "");
  }

  function release() {
    // A quick tap can start and finish within one frame. Hold only the visual
    // state for a beat, never the click or the action it triggers.
    const remaining = 70 - (performance.now() - started);
    if (remaining > 0) timer = window.setTimeout(clear, remaining);
    else clear();
  }

  window.addEventListener("pointerdown", e => {
    if (e.isPrimary && e.button === 0) press(e.target, e.pointerId);
    else clear();
  }, options);
  window.addEventListener("pointerup", e => {
    if (pointer === e.pointerId) release();
  }, options);
  window.addEventListener("pointercancel", clear, options);
  window.addEventListener("pointerout", e => {
    // Touch also sends pointerout after release. Ignore that and moves within a button.
    if (!e.buttons || !active || pointer !== e.pointerId) return;
    if (!(e.relatedTarget instanceof Node && active.contains(e.relatedTarget))) clear();
  }, options);
  window.addEventListener("keydown", e => {
    if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "Enter" || (e.key === " " && !(e.target instanceof HTMLAnchorElement))) press(e.target, null);
  }, options);
  window.addEventListener("keyup", e => {
    if (active && pointer === null && (e.key === "Enter" || e.key === " ")) release();
  }, options);
  window.addEventListener("blur", clear, { signal: events.signal });
  document.addEventListener("visibilitychange", clear, options);
  return () => { events.abort(); clear(); };
}
