import { maxRecordingBytes, maxSamples, type Fix } from "@/lib/crew/telemetry";

const bad = "Use a GPX track with timestamped points from a single day.";
function decimal(value?: string | null) {
  if (!value || !/^-?\d+(\.\d+)?$/.test(value.trim())) throw Error(bad);
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw Error(bad);
  return parsed;
}

// Some watches export 15+ decimal places on every measurement. Trim only
// oversized numeric payloads. Existing accepted files must retry with their
// original precision so the idempotency check sees the very same segments.
export function fitGpxUpload(tracks: Fix[][]) {
  const count = tracks.reduce((n, points) => n + points.length, 0);
  // Tuples contain only numbers and null, so JSON code units equal bytes.
  if (count < 20000 || JSON.stringify(tracks).length <= maxRecordingBytes - 256) return tracks;
  for (const points of tracks) {
    for (const point of points) {
      const [, lat, lon, alt, hdop] = point;
      if (Math.abs(lat) > 90 || Math.abs(lon) > 180 || (alt !== null && (alt < -500 || alt > 9000)) ||
          (hdop !== undefined && hdop <= 0)) throw Error(bad);
      point[1] = +lat.toFixed(7);
      point[2] = +lon.toFixed(7);
      if (alt !== null) point[3] = +alt.toFixed(2);
      // Never improve the reported precision or move a sample through a speed gate.
      if (hdop !== undefined) point[4] = hdop > 8 ? 9 : Math.ceil(hdop * 1000) / 1000;
    }
  }
  return tracks;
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
    for (let p = leg.firstElementChild; p; p = p.nextElementSibling) {
      if (p.localName !== "trkpt") continue;
      if (++n > maxSamples) throw Error("Select up to 43,200 points per import.");
      // Let long imports yield to scrolling and input. Ignore nested
      // extensions and match only the GPX track point's own observations.
      if (n % 2048 === 0) await new Promise(resolve => setTimeout(resolve, 0));
      let stamp, height, hdop;
      for (let el = p.firstElementChild; el; el = el.nextElementSibling) {
        if (el.localName === "time") stamp = el.textContent?.trim();
        if (el.localName === "ele") height = el.textContent?.trim();
        if (el.localName === "hdop") hdop = el.textContent?.trim();
      }
      if (!stamp || !/(Z|[+-]\d\d:\d\d)$/i.test(stamp)) throw Error(bad);
      const time = Date.parse(stamp);
      if (!Number.isFinite(time)) throw Error(bad);
      const point: Fix = [
        time,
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
  return fitGpxUpload(tracks);
}
