/**
 * A fetch signal that gives up after `ms` (and with `parent`, when that is aborted first), from plain timers.
 * AbortSignal.any needs iOS 17.4 and AbortSignal.timeout iOS 16: on an older iPhone either one throws and the swell chart
 * or the snow forecast never loads. A timer the request outlives aborts nothing, so nothing needs clearing.
 */
export function timeoutSignal(ms: number, parent?: AbortSignal): AbortSignal {
  const c = new AbortController();
  const onParentAbort = () => { clearTimeout(timer); c.abort(parent!.reason); };
  const timer = setTimeout(() => {
    parent?.removeEventListener("abort", onParentAbort);
    if (!c.signal.aborted) c.abort(new DOMException("The operation timed out.", "TimeoutError"));
  }, ms);
  if (parent) {
    if (parent.aborted) { clearTimeout(timer); c.abort(parent.reason); }
    else parent.addEventListener("abort", onParentAbort, { once: true });
  }
  return c.signal;
}
