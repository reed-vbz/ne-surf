/** The map label of a mountain: the catalogue name without the resort boilerplate ("Loon Mountain Resort" → "Loon Mountain",
 *  "Bretton Woods Ski Area" → "Bretton Woods", "Kanc Recreation Area" → "Kanc", "Crotched Mountain Ski & Ride" → "Crotched");
 *  a name with ";" or "," keeps its first part; plain mountain names ("Cannon Mountain", "Mount Washington") stay whole. */
export function shortMountainName(name: string): string {
  let s = name.split(/[;,]/)[0].trim();
  for (let i = 0; i < 3; i++) {
    const t = s
      .replace(/\s+(?:Recreation Area|Outing Club|Ski Hill|Ski Tow|Rope Tow|Ski Slopes|Ski Bowl)$/i, "")
      .replace(
        /\s+(?:Mountain\s+)?(?:Ski\s+(?:&\s+Ride\s*)?(?:Resort|Area|Center|Centre)?|Resort|Area|Center|Centre)$/i,
        "",
      )
      .replace(/\s+at\s+.+$/i, "")
      .trim();
    if (t === s || t.length < 3) break;
    s = t;
  }
  // "Blue", "Elk", "Loon" alone say nothing: a short single word that lost its "Mountain" keeps it
  if (!s.includes(" ") && s.length <= 4 && /\sMountain\b/i.test(name)) s = `${s} Mountain`;
  return s;
}

/** On the feed, retain meaningful qualifiers (e.g. a sector or status).
 * Only collapse alternate names which duplicate the same resort. */
export function mountainTitle(name: string) {
  const [first, alternate] = name.split(/[;,]/);
  if (alternate && alternate.toLowerCase().includes(shortMountainName(first).toLowerCase()))
    return first.trim();
  return name;
}
