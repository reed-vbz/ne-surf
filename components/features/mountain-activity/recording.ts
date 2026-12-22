import { maxSamples, type Fix } from "@/lib/crew/telemetry";

const bad = "Use a GPX track with timestamped points from a single day.";
function decimal(value?: string | null) {
  if (!value || !/^-?\d+(\.\d+)?$/.test(value.trim())) throw Error(bad);
  return Number(value);
}
export async function readGpx(file: File) {
  if (file.size > 10 * 1024 * 1024) throw Error("Choose a GPX file under 10 MB.");
  const xml = await file.text();
  if (/<!DOCTYPE|<!ENTITY/i.test(xml) || !/\.gpx$/i.test(file.name)) throw Error(bad);
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  if (doc.documentElement.localName !== "gpx" || doc.querySelector("parsererror")) throw Error(bad);
  const tracks: Fix[][] = [];
  let n = 0;
  // Strip all file metadata locally. Only numeric track observations are
  // sent to the server for validation, never file names, routes or XML.
  for (const leg of Array.from(doc.getElementsByTagNameNS("*", "trkseg"))) {
    const points: Fix[] = [];
    for (const p of Array.from(leg.getElementsByTagNameNS("*", "trkpt"))) {
      if (++n > maxSamples) throw Error("Select up to 43,200 points per import.");
      const value = (tag: string) => p.getElementsByTagNameNS("*", tag)[0]?.textContent?.trim();
      const stamp = value("time"),
        height = value("ele"),
        hdop = value("hdop");
      if (!stamp || !/(Z|[+-]\d\d:\d\d)$/i.test(stamp) || !Number.isFinite(Date.parse(stamp))) throw Error(bad);
      const point: Fix = [
        Date.parse(stamp),
        decimal(p.getAttribute("lat")),
        decimal(p.getAttribute("lon")),
        height ? decimal(height) : null,
      ];
      if (hdop) point.push(decimal(hdop));
      points.push(point);
    }
    if (points.length) tracks.push(points);
  }
  if (n < 4 || tracks.length > 250) throw Error(bad);
  return tracks;
}
