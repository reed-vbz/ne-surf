/**
 * Byte-preserving edit of one spot in data/spots.json.
 *
 * JSON.parse + JSON.stringify would rewrite the whole file: `124.0` becomes `124`, key spacing and the `_readme` would be
 * re-serialised. Instead a small position-aware scanner records the source span of every value, and only three spans inside
 * the chosen spot are replaced: `location`, `confidence` and `verification` (inserted after `confidence` when missing).
 * Everything else — other spots, number formatting, the trailing newline — is copied through untouched. Indentation is the
 * file's own: the unit is read from the first indented line, the member indent from the whitespace before the edited key.
 */

export interface SpliceInput {
  id: string;
  lat: number;
  lon: number;
  /** ISO date (YYYY-MM-DD) written into verification.date */
  date: string;
  method: string;
}

export interface SpliceResult {
  text: string;
  /** the spot as it now reads from the new text */
  spot: Record<string, unknown>;
  /** metres between the saved and the new position */
  movedM: number;
}

type Member = { key: string; keyStart: number; value: Node };
type Node = { start: number; end: number } & ({ kind: "object"; members: Member[] } | { kind: "array"; items: Node[] } | { kind: "scalar" });

/** Recursive-descent JSON scanner that keeps source offsets. Throws on malformed input. */
function scan(text: string): Node {
  let i = 0;
  const ws = () => { while (i < text.length && /[ \t\r\n]/.test(text[i])) i++; };
  const fail = (what: string): never => { throw new Error(`spots.json: ${what} at offset ${i}`); };
  const str = (): string => {
    const start = i;
    if (text[i] !== '"') fail("expected string");
    i++;
    while (i < text.length) {
      const c = text[i];
      if (c === "\\") { i += 2; continue; }
      if (c === '"') { i++; return JSON.parse(text.slice(start, i)) as string; }
      i++;
    }
    return fail("unterminated string");
  };
  const value = (): Node => {
    ws();
    const start = i;
    const c = text[i];
    if (c === "{") {
      i++;
      const members: Member[] = [];
      ws();
      if (text[i] === "}") { i++; return { kind: "object", start, end: i, members }; }
      for (;;) {
        ws();
        const keyStart = i;
        const key = str();
        ws();
        if (text[i] !== ":") fail("expected ':'");
        i++;
        const v = value();
        members.push({ key, keyStart, value: v });
        ws();
        if (text[i] === ",") { i++; continue; }
        if (text[i] === "}") { i++; return { kind: "object", start, end: i, members }; }
        fail("expected ',' or '}'");
      }
    }
    if (c === "[") {
      i++;
      const items: Node[] = [];
      ws();
      if (text[i] === "]") { i++; return { kind: "array", start, end: i, items }; }
      for (;;) {
        items.push(value());
        ws();
        if (text[i] === ",") { i++; continue; }
        if (text[i] === "]") { i++; return { kind: "array", start, end: i, items }; }
        fail("expected ',' or ']'");
      }
    }
    if (c === '"') { str(); return { kind: "scalar", start, end: i }; }
    const m = /^(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)/.exec(text.slice(i, i + 40));
    if (!m) fail("unexpected token");
    i += m![0].length;
    return { kind: "scalar", start, end: i };
  };
  const root = value();
  ws();
  if (i !== text.length) fail("trailing characters");
  return root;
}

const member = (n: Node, key: string): Member | undefined => (n.kind === "object" ? n.members.find((m) => m.key === key) : undefined);
const slice = (text: string, n: Node) => text.slice(n.start, n.end);

/** The file's indent unit: leading whitespace of the first indented line ("  " for spots.json). */
export function detectIndent(text: string): string {
  const m = /\n([ \t]+)\S/.exec(text);
  return m ? m[1] : "  ";
}

/** Whitespace between the start of the key's line and the key. */
const lineIndent = (text: string, offset: number) => {
  const nl = text.lastIndexOf("\n", offset - 1);
  const lead = text.slice(nl + 1, offset);
  return /^[ \t]*$/.test(lead) ? lead : "";
};

/** Shortest round-trip decimal, at most 6 places (~0.1 m). `41.2432` stays `41.2432`. */
export const fmtCoord = (n: number) => String(Number(n.toFixed(6)));

export function metresBetween(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const R = 6371008.8, r = Math.PI / 180;
  const dLat = (b.lat - a.lat) * r, dLon = (b.lon - a.lon) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Rewrites one spot's location / confidence / verification in the raw file text. Returns null when the id is unknown. */
export function spliceSpot(text: string, input: SpliceInput): SpliceResult | null {
  const root = scan(text);
  const spots = member(root, "spots")?.value;
  if (!spots || spots.kind !== "array") throw new Error("spots.json: no spots array");
  const spot = spots.items.find((it) => { const id = member(it, "id")?.value; return id && JSON.parse(slice(text, id)) === input.id; });
  if (!spot || spot.kind !== "object") return null;

  const loc = member(spot, "location"), conf = member(spot, "confidence"), ver = member(spot, "verification");
  if (!loc || loc.value.kind !== "object") throw new Error(`spots.json: ${input.id} has no location object`);
  if (!conf) throw new Error(`spots.json: ${input.id} has no confidence`);

  const unit = detectIndent(text);
  const memberIndent = lineIndent(text, loc.keyStart);
  const inner = memberIndent + unit;
  const saved = JSON.parse(slice(text, loc.value)) as { lat: number; lon: number };
  const movedM = metresBetween(saved, { lat: input.lat, lon: input.lon });
  const where = movedM < 0.5 ? "kept" : `moved ${Math.round(movedM)} m`;

  const locationText = `{\n${inner}"lat": ${fmtCoord(input.lat)},\n${inner}"lon": ${fmtCoord(input.lon)}\n${memberIndent}}`;

  // verification: existing members in their order, the three written keys replaced (or appended), other values verbatim
  const overrides: Record<string, string> = { date: input.date, method: input.method, location: where };
  const lines: string[] = [];
  const seen = new Set<string>();
  if (ver && ver.value.kind === "object") {
    for (const m of ver.value.members) {
      seen.add(m.key);
      lines.push(`${inner}${JSON.stringify(m.key)}: ${m.key in overrides ? JSON.stringify(overrides[m.key]) : slice(text, m.value)}`);
    }
  }
  for (const k of Object.keys(overrides)) if (!seen.has(k)) lines.push(`${inner}${JSON.stringify(k)}: ${JSON.stringify(overrides[k])}`);
  const verificationText = `{\n${lines.join(",\n")}\n${memberIndent}}`;

  const edits: Array<{ start: number; end: number; text: string }> = [
    { start: loc.value.start, end: loc.value.end, text: locationText },
    { start: conf.value.start, end: conf.value.end, text: '"verified"' },
    ver
      ? { start: ver.value.start, end: ver.value.end, text: verificationText }
      : { start: conf.value.end, end: conf.value.end, text: `,\n${memberIndent}"verification": ${verificationText}` },
  ].sort((a, b) => b.start - a.start);

  let out = text;
  for (const e of edits) out = out.slice(0, e.start) + e.text + out.slice(e.end);

  // the result must still be JSON that holds the spot we meant to write
  const parsed = JSON.parse(out) as { spots: Array<Record<string, unknown>> };
  const written = parsed.spots.find((s) => s.id === input.id);
  if (!written || written.confidence !== "verified") throw new Error("spots.json: rewrite did not take");
  return { text: out, spot: written, movedM };
}
