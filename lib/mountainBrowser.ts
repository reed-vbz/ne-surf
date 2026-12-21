export const regions: Record<string, string> = {
  CT: "Connecticut",
  ME: "Maine",
  MA: "Massachusetts",
  NH: "New Hampshire",
  RI: "Rhode Island",
  VT: "Vermont",
  NJ: "New Jersey",
  NY: "New York",
  PA: "Pennsylvania",
  NB: "New Brunswick",
  NL: "Newfoundland and Labrador",
  NS: "Nova Scotia",
  ON: "Ontario",
  PE: "Prince Edward Island",
  QC: "Quebec",
};
export function stateCode(id: string) {
  return id.match(/-([a-z]{2})(?:-\d+)?$/)?.[1].toUpperCase() ?? "";
}

export type SnowDays = 0 | 1 | 3 | 7;
export type SummitHistory = { dates: string[]; summit_in: Record<string, (number | null)[]> };
const dayMs = 86400000;
export function readHistory(input: unknown, now = Date.now()): SummitHistory | null {
  const data = input as SummitHistory;
  if (
    !Array.isArray(data?.dates) ||
    data.dates.length !== 7 ||
    !data.summit_in ||
    typeof data.summit_in !== "object"
  )
    return null;
  const times = data.dates.map((d) => Date.parse(d + "T12:00:00Z"));
  if (times.some((t, i) => !Number.isFinite(t) || t !== times[0] + i * dayMs)) return null;
  // Use a common analysis date, even if an early run has an empty final day.
  const entries = Object.entries(data.summit_in).filter(([, row]) => Array.isArray(row) && row.length === 7);
  let end = 6;
  while (end >= 0 && (times[end] > now || !entries.some(([, r]) => valid(r[end])))) end--;
  if (end < 0 || now - times[end] > 3 * dayMs) return null;
  return {
    dates: data.dates.slice(0, end + 1),
    summit_in: Object.fromEntries(entries.map(([id, r]) => [id, r.slice(0, end + 1)])),
  };
}
function valid(n: unknown): n is number {
  return typeof n === "number" && Number.isFinite(n) && n >= 0;
}
export function totals(history: SummitHistory | null | undefined, days: SnowDays) {
  const amounts = new Map<string, number>();
  if (!history || !days) return amounts;
  for (const [id, row] of Object.entries(history.summit_in)) {
    const samples = row.slice(-days);
    if (samples.length === days && samples.every(valid))
      amounts.set(id, Math.round(samples.reduce((a, b) => a + b, 0) * 10) / 10);
  }
  return amounts;
}
export function compareMountains(amounts: Map<string, number>) {
  return (a: { id: string; name: string }, b: { id: string; name: string }) =>
    (amounts.get(b.id) ?? -1) - (amounts.get(a.id) ?? -1) || a.name.localeCompare(b.name);
}
