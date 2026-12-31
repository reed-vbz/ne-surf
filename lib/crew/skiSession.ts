import { localDay, type Sport } from "./competition";
import { evaluateRecording, maxSamples, type Fix, type Recording } from "./telemetry";

export type SnowSport = Exclude<Sport, "surf">;
export type Sample = { fix: Fix; split: boolean };
export type SkiSession = {
  sport: SnowSport;
  samples: Sample[];
  elapsedMs: number;
  sections: number;
  sealed: boolean;
};
export type LocationSample = {
  timestamp: number;
  coords: {
    latitude: number;
    longitude: number;
    altitude: number | null;
    accuracy: number;
    altitudeAccuracy: number | null;
  };
};
export function newSession(sport: SnowSport): SkiSession {
  return { sport, samples: [], elapsedMs: 0, sections: 0, sealed: false };
}

export function sessionLimit(session: SkiSession, time: number, startingSection = true) {
  const first = session.samples[0]?.fix[0];
  if (!first) return "";
  if (session.samples.length >= maxSamples) return "Reached the 43,200-point limit. Save this outing to start another.";
  if (time - first >= 43200000) return "Reached the 12-hour recording limit.";
  if (localDay(first) !== localDay(time)) return "A new Eastern day has started.";
  if (startingSection && session.sections >= 250) return "Reached the limit for separate track sections.";
  return "";
}

// A new section is mandatory after pause, page hide, or a long GPS outage.
// Round only far below a phone's location precision to bound the upload size.
export function addPosition(log: SkiSession, sample: LocationSample, split: boolean, now: number) {
  const { latitude, longitude, altitude, accuracy, altitudeAccuracy } = sample.coords;
  const observed = Math.trunc(sample.timestamp);
  const time = Math.min(now, observed);
  if (log.sealed || !Number.isSafeInteger(observed) || time < now - 10000 || observed > now + 1000) return "stale";
  const prev = log.samples.at(-1)?.fix;
  const section = split || !prev || time - prev[0] > 15000;
  if (sessionLimit(log, time, section)) return "limit";
  if (prev && time - prev[0] < 500) return "stale";
  if (!Number.isFinite(latitude) || Math.abs(latitude) > 90 || !Number.isFinite(longitude) || Math.abs(longitude) > 180 ||
      !Number.isFinite(accuracy) || accuracy <= 0 || accuracy > 30) return "weak";
  if (altitude === null || !Number.isFinite(altitude) || altitude < -500 || altitude > 9000 ||
      (altitudeAccuracy !== null && (!Number.isFinite(altitudeAccuracy) || altitudeAccuracy < 0 || altitudeAccuracy > 35)))
    return "height";
  const fix: Fix = [time, +latitude.toFixed(7), +longitude.toFixed(7), +altitude.toFixed(2)];
  // The quality field is a gate, not a conversion from metres to HDOP.
  // Less precise samples may support vertical but cannot validate a speed.
  if (accuracy > 10 || (altitudeAccuracy !== null && altitudeAccuracy > 20)) fix.push(5);
  if (section) log.sections++;
  else log.elapsedMs += time - prev[0];
  log.samples.push({ fix, split: section });
  return "accepted";
}

export function asRecording(log: SkiSession): Recording {
  const tracks: Fix[][] = [];
  for (const { fix, split } of log.samples) {
    if (split || !tracks.length) tracks.push([]);
    tracks[tracks.length - 1].push(fix);
  }
  // An outing starts private. Legacy Crew members can opt in per saved
  // activity. Touring requires the human-powered confirmation before Start.
  return { sport: log.sport, tracks, share: false, humanPowered: log.sport === "touring" };
}

export function summarize(log: SkiSession, now: number) {
  const result = evaluateRecording(asRecording(log), now);
  if (!result) return null;
  const downhill = result.segments.filter(s => s.kind === "downhill");
  return {
    runs: downhill.length,
    descent: downhill.reduce((sum, s) => sum + s.vertical, 0),
    uphill: result.segments.filter(s => s.kind === "uphill").reduce((sum, s) => sum + s.vertical, 0),
    speed: Math.max(0, ...downhill.map(s => s.peak ?? 0)),
  };
}

export function clockText(milliseconds: number) {
  const seconds = Math.floor(milliseconds / 1000);
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(v => String(v).padStart(2, "0")).join(":");
}
