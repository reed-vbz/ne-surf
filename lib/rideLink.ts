// Only catalog keys may follow a rider across setup. There is no return URL,
// account id, outfit or score in a link shared with another player.
type Query = Pick<URLSearchParams, "get" | "size">;

function valid(mountain: string, course: string) {
  return /^[a-z0-9][a-z0-9_-]{0,119}$/.test(mountain) && /^[a-z0-9]{1,8}$/.test(course);
}

export function ridePath(mountain: string, course = "1") {
  if (!valid(mountain, course)) throw Error("Unknown ride");
  return (
    "/?" +
    new URLSearchParams({ face: "snow", map: "1", view: "terrain", window: "day", m: mountain, ride: course })
  );
}

export function isRideLaunch(q: Query) {
  return (
    q.size === 6 &&
    q.get("face") === "snow" &&
    q.get("map") === "1" &&
    q.get("view") === "terrain" &&
    q.get("window") === "day" &&
    valid(q.get("m") ?? "", q.get("ride") ?? "")
  );
}

export function setupForRide(mountain: string, course: string) {
  if (!valid(mountain, course)) return "/crew/profile";
  return "/crew/profile?" + new URLSearchParams({ m: mountain, ride: course });
}

export function resumeTrail(q: Query) {
  const mountain = q.get("m") ?? "";
  const course = q.get("ride") ?? "";
  return q.size === 2 && valid(mountain, course) ? ridePath(mountain, course) : null;
}
