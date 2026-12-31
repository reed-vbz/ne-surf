// One immutable resort survey frame, also used by the road mask and roof meshes.
// Distances are plan distances to a nearby landmark, never walking directions.
export function resortPlaces(sites, span, base) {
  const points = sites.map(({ at: [u, v], name, key, kind }) => ({
    key,
    kind,
    name: name || "Parking",
    x: (u / 65535 - 0.5) * span,
    y: (0.5 - v / 65535) * span,
  }));
  const lodges = points.filter((p) => p.kind === "lodge");
  return points.map((point) => {
    const { x, y } = point;
    let anchor = { x: base[0], y: base[1], name: "base" };
    const distance = (a) => Math.hypot(x - a.x, y - a.y);
    if (point.kind === "parking")
      for (const place of lodges) {
        if (
          distance(place) < Math.min(550, distance(anchor) * 1.5) &&
          (anchor.name === "base" || distance(place) < distance(anchor))
        )
          anchor = place;
      }
    const heading = Math.round((Math.atan2(x - anchor.x, y - anchor.y) * 4) / Math.PI);
    const cardinal = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][(8 + heading) % 8];
    return { ...point, anchor: anchor.name, meters: distance(anchor), cardinal };
  });
}
