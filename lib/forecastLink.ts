/** The welcome screen covers public forecast links, including ordinary links
 * pasted from the address bar. Help, diagnostics and embeds stay accessible. */
export function isForecastLink(path: string): boolean {
  return path === "/" || /^\/(spots|mountains)\/[^/]+\/?$/.test(path);
}

/** Carry only public forecast coordinates through an app launch. Never
 * forward an arbitrary destination, account token or invitation parameter. */
export function forecastDestination(url: URL) {
  if (!isForecastLink(url.pathname) || url.pathname.startsWith("//")) return null;
  const q = new URLSearchParams();
  for (const key of ["place","mode","at","map","face","spot","m","day","t","cams","snow","storm","palette","radar3d","replay","ocean","chart","window","anchor","run","level","view","layer"]) {
    const value = url.searchParams.get(key);
    if (value && value.length < 160 && /^[a-zA-Z0-9.,_:+-]+$/.test(value)) q.set(key, value);
  }
  const path = url.pathname + (q.size ? "?" + q : "");
  return path === "/" ? null : path;
}
