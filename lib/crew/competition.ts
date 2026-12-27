import type { Unit } from "@/lib/units";
import type { Profile } from "./models";

export type Sport = Profile["sports"][number];
export const sportName = { ski: "Ski", snowboard: "Snowboard", touring: "Touring", surf: "Surf" } as const;
export const PERIODS = { day: "Day", week: "Week", season: "Season", all: "All-time" } as const;
export type Period = keyof typeof PERIODS;
export const GROUPS = {
  snow: { label: "Ski / ride", events: ["descent", "speed", "runs", "days"] },
  touring: { label: "Touring", events: ["uphill", "climbs"] },
  surf: { label: "Surf", events: ["sessions", "waves", "water"] },
} as const;
export const EVENTS = {
  descent: ["Vert", "Most vertical descent"],
  speed: ["Top speed", "Validated top speed"],
  runs: ["Runs", "Downhill runs"],
  days: ["Days", "Most days out"],
  uphill: ["Earned vert", "Earned uphill vert"],
  climbs: ["Climb days", "Climb days"],
  sessions: ["Sessions", "Surf sessions"],
  waves: ["Waves", "Waves caught"],
  water: ["Water time", "Time in the water"],
} as const;
export type EventKey = keyof typeof EVENTS;
export type Totals = Record<EventKey, number>;

// SI throughout the score engine. Use only the displayed units for labels.
export const FOOT = 0.3048;
export const MPH = 0.44704;
export const WASHINGTON_M = 4300 * FOOT;
export const LEVELS = [10000, 25000, 50000, 100000, 250000, 500000, 1000000];
export const compactFeet = (ft: number) => (ft === 1000000 ? "1M" : ft / 1000 + "k");
const rounded = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
export const lengthText = (m: number, u: Unit) => rounded.format(u === "ft" ? m / FOOT : m) + " " + u;
export const speedText = (mps: number, u: Unit) =>
  (u === "ft" ? mps / MPH : mps * 3.6).toFixed(1) + (u === "ft" ? " mph" : " km/h");
export const snowUnit = (unit: Unit) => (unit === "ft" ? "in" : "cm");
export const toCm = (value: number, unit: Unit) => Math.round(value * (unit === "ft" ? 2.54 : 1) * 100) / 100;
export const fromCm = (cm: number, unit: Unit) => Math.round((cm / (unit === "ft" ? 2.54 : 1)) * 10) / 10;
export function valueText(key: EventKey, value: number, unit: Unit) {
  if (!value) return "—";
  if (key === "descent" || key === "uphill") return lengthText(value, unit);
  if (key === "speed") return speedText(value, unit);
  if (key === "water") {
    const minutes = Math.floor(value / 60);
    return minutes >= 60
      ? Math.floor(minutes / 60) + "h " + (minutes % 60) + "m"
      : minutes > 0
        ? minutes + " min"
        : value + "s";
  }
  return rounded.format(value);
}

// Use New England civil dates even when viewing from elsewhere. Arithmetic on
// date keys in UTC avoids adding a fixed duration across DST on the East Coast.
const eastern = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/New_York",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
export function localDay(instant: number | string) {
  const parts = eastern.formatToParts(new Date(instant));
  return ["year", "month", "day"].map((name) => parts.find((p) => p.type === name)!.value).join("-");
}
export function seasonOf(day: string) {
  return Number(day.slice(0, 4)) - (day.slice(5, 7) < "07" ? 1 : 0);
}
export function monday(day: string) {
  const date = new Date(day + "T00:00:00Z");
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  return date.toISOString().slice(0, 10);
}
export function starts(today: string) {
  return { all: "", season: seasonOf(today) + "-07-01", week: monday(today), day: today };
}

export type Day = {
  day: string;
  descent: number;
  speed: number;
  runs: number;
  uphill: number;
  dawn: boolean;
  sessions: number;
  waves: number;
  water: number;
};
const zero = (): Totals => ({
  descent: 0,
  speed: 0,
  runs: 0,
  days: 0,
  uphill: 0,
  climbs: 0,
  sessions: 0,
  waves: 0,
  water: 0,
});
function add(total: Totals, day: Day) {
  total.descent += day.descent;
  total.speed = Math.max(total.speed, day.speed);
  total.runs += day.runs;
  total.days += Number(day.runs > 0 || day.descent > 0);
  total.uphill += day.uphill;
  total.climbs += Number(day.uphill > 0);
  total.sessions += day.sessions;
  total.waves += day.waves;
  total.water += day.water;
}
export function levels(m: number) {
  const completed = LEVELS.filter((ft) => reaches(m, ft * FOOT));
  const next = LEVELS[completed.length] ?? null;
  return {
    currentFt: completed.at(-1) ?? 0,
    nextFt: next,
    remainingM: next ? Math.max(0, next * FOOT - m) : 0,
    ratio: next ? Math.min(1, m / (next * FOOT)) : 1,
    climbs: m / WASHINGTON_M,
  };
}

type Rule = {
  id: string;
  group: "Vertical" | "Hammer" | "Speed" | "Touring" | "Surf";
  name: string;
  requirement: string;
  elite?: boolean;
};
export const BADGES: Rule[] = [
  ...LEVELS.map((ft, i) => ({
    id: "vert-" + ft,
    group: "Vertical" as const,
    name: ["First tracks", "Ridgeline", "High country", "Centurion", "Alpine ace", "Summit guard", "Million club"][
      i
    ],
    requirement: compactFeet(ft) + " ft in a season",
    elite: ft >= 250000,
  })),
  ...[10000, 20000, 30000].map((ft, i) => ({
    id: "hammer-" + ft,
    group: "Hammer" as const,
    name: ["Day hammer", "Double hammer", "Triple hammer"][i],
    requirement: compactFeet(ft) + " ft in one day",
    elite: i === 2,
  })),
  ...[35, 45, 55, 65].map((mph, i) => ({
    id: "speed-" + mph,
    group: "Speed" as const,
    name: ["Slipstream", "Jetstream", "Mach line", "Sonic"][i],
    requirement: mph + " mph validated downhill",
    elite: i >= 2,
  })),
  { id: "earned", group: "Touring", name: "First earned turns", requirement: "Log an uphill climb" },
  { id: "washington", group: "Touring", name: "Mt. Washington", requirement: "Climb 4,300 ft in one day" },
  { id: "skin-25000", group: "Touring", name: "Skin tracker", requirement: "25k ft uphill in a season" },
  {
    id: "skin-50000",
    group: "Touring",
    name: "Range runner",
    requirement: "50k ft uphill in a season",
    elite: true,
  },
  { id: "dawn", group: "Touring", name: "Dawn patrol", requirement: "Start climbing before 7 AM ET" },
  {
    id: "winter",
    group: "Surf",
    name: "Winter swell rider",
    requirement: "Surf in December, January or February",
  },
  { id: "storm", group: "Surf", name: "Storm chaser", requirement: "Surf on 3 different winter days in a season" },
  {
    id: "crossover",
    group: "Surf",
    name: "Sea-to-summit",
    requirement: "Surf and ski or ride in one Monday–Sunday week",
    elite: true,
  },
];
export const badgeById = new Map(BADGES.map((b) => [b.id, b]));
export type Unlock = { id: string; date: string };
export type Scores = { totals: Record<Period, Totals>; badges: Unlock[] };
const reaches = (value: number, threshold: number) => value + 1e-8 >= threshold;

// Input is one validated aggregate per Eastern day, with lifts and private
// entries excluded in SQL. Replaying it also handles edits and revoked scores.
export function score(days: Day[], today: string): Scores {
  const start = starts(today);
  const totals = { day: zero(), week: zero(), season: zero(), all: zero() };
  const unlocked = new Map<string, string>();
  let season = "",
    week = "",
    seasonTotals = zero(),
    winterDays = 0,
    rode = false,
    surfed = false;
  for (const day of [...days].sort((a, b) => a.day.localeCompare(b.day))) {
    if (day.day > today) continue;
    const unlock = (id: string) => {
      if (!unlocked.has(id)) unlocked.set(id, day.day);
    };
    const key = String(seasonOf(day.day));
    if (key !== season) {
      season = key;
      seasonTotals = zero();
      winterDays = 0;
    }
    const w = monday(day.day);
    if (w !== week) {
      week = w;
      rode = false;
      surfed = false;
    }
    for (const p of Object.keys(start) as Period[]) if (day.day >= start[p]) add(totals[p], day);
    add(seasonTotals, day);
    for (const ft of LEVELS) if (reaches(seasonTotals.descent, ft * FOOT)) unlock("vert-" + ft);
    for (const ft of [10000, 20000, 30000]) if (reaches(day.descent, ft * FOOT)) unlock("hammer-" + ft);
    for (const mph of [35, 45, 55, 65]) if (reaches(day.speed, mph * MPH)) unlock("speed-" + mph);
    if (day.uphill > 0) {
      unlock("earned");
      if (day.dawn) unlock("dawn");
      if (reaches(day.uphill, WASHINGTON_M)) unlock("washington");
      for (const ft of [25000, 50000]) if (reaches(seasonTotals.uphill, ft * FOOT)) unlock("skin-" + ft);
    }
    if (day.sessions && ["12", "01", "02"].includes(day.day.slice(5, 7))) {
      unlock("winter");
      if (++winterDays >= 3) unlock("storm");
    }
    rode ||= day.descent > 0 || day.runs > 0;
    surfed ||= day.sessions > 0;
    if (rode && surfed) unlock("crossover");
  }
  return { totals, badges: Array.from(unlocked, ([id, date]) => ({ id, date })).reverse() };
}

export type Player = Scores & {
  id: string;
  name: string;
  title: string | null;
  sports: Sport[];
  competing: boolean;
  mountain: string | null;
  spot: string | null;
  photo: boolean;
};
export function standings(players: Player[], p: Period, event: EventKey) {
  const rows = players
    .filter((m) => m.competing)
    .map((member) => ({ member, value: member.totals[p][event] }))
    .sort(
      (a, b) =>
        b.value - a.value ||
        a.member.name.localeCompare(b.member.name, "en") ||
        a.member.id.localeCompare(b.member.id),
    );
  let rank = 0;
  return rows.map(({ member, value }, i) => {
    if (i === 0 || rows[i - 1].value !== value) rank = i + 1;
    return { member, value, rank: value > 0 ? rank : null };
  });
}
export function crowns(players: Player[], id: string) {
  return (["descent", "speed"] as const).filter((k) =>
    standings(players, "season", k).some((row) => row.rank === 1 && row.member.id === id),
  );
}
export function activeReport(observed: string, expires: string, now: number) {
  const start = Date.parse(observed);
  return start <= now && now < Math.min(Date.parse(expires), start + 21600000);
}
