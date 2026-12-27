/** Drop all map-specific flags when opening a standalone forecast player. */
export function openStorm(place?: string, at?: number) {
  const query = new URLSearchParams({ storm: "1" });
  if (place) query.set("place", place);
  if (at && Number.isFinite(at)) query.set("at", String(at));
  window.history.pushState(null, "", "/?" + query);
}
