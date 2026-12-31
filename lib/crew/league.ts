import type { Profile } from "./models";
import type { Player, Scores, Sport } from "./competition";
import type { Recording } from "./telemetry";

export const BANDS = { summit: "Summit", mid: "Mid", base: "Base", other: "Other" } as const;
export const SURFACES = [
  "Powder",
  "Packed powder",
  "Groomed",
  "Firm",
  "Ice",
  "Mixed",
  "Corn",
  "Wet",
  "Thin cover",
] as const;
export const WINDS = ["Calm", "Light", "Moderate", "Strong", "Gusty"] as const;
export const SIGHT = ["Clear", "Variable", "Low", "Whiteout"] as const;

export type MemberProfile = Profile & { off_board: boolean; equipped: string | null };
export type ChangeProfile = Pick<Profile, "display_name" | "bio" | "sports"> & {
  share: boolean;
  off_board: boolean;
  equipped: string | null;
  home_mountain_id?: string;
  home_spot_id?: string;
  avatar_rgb?: string | null;
};
export type CheckIn = {
  mountain: string;
  area: string | null;
  band: keyof typeof BANDS;
  surface: (typeof SURFACES)[number];
  trail: string | null;
  cm: number | null;
  wind: (typeof WINDS)[number] | null;
  sight: (typeof SIGHT)[number] | null;
  lift: number | null;
  note: string;
};
export type Observation = Omit<CheckIn, "surface" | "wind" | "sight"> & {
  surface: string;
  wind: string | null;
  sight: string | null;
  id: string;
  author_id: string;
  observed_at: string;
  expires_at: string;
};
export type Entry = {
  id: string;
  sport: Sport;
  started_at: string;
  ended_at: string;
  distance_m: number | null;
  max_speed_mps: number | null;
  peak_elevation_m: number | null;
  shared: boolean;
  quality: "validated" | "rejected" | "unverified";
  vertical_down_m: number | null;
  vertical_up_m: number | null;
  run_count: number | null;
  waves: number | null;
  moving_seconds: number | null;
};
export type SkiRun = {
  kind: "downhill" | "uphill";
  started_at: string;
  seconds: number;
  vertical_m: number;
  distance_m: number;
  verified_mps: number | null;
};
export type Standings = {
  self: string;
  now: string;
  season: number;
  editable: boolean;
  stakes: string;
  shared: boolean;
  players: Player[];
  mine: Scores & { bestDayM: number };
};
export type CrewCalls = {
  profiles: [
    { action: "read" } | { action: "photo"; id: string } | { action: "save"; profile: ChangeProfile },
    MemberProfile | null | { photo: string | null },
  ];
  leaderboards: [
    (
      | { action: "board" }
      | { action: "splits"; id: string }
      | { action: "entries"; before?: string; id?: string }
      | { action: "choice"; id: string; share: boolean }
      | { action: "import"; recording: Recording }
      | { action: "stakes"; season: number; banner: string; previous: string }
    ),
    Standings | Entry[] | SkiRun[] | { id: string } | { ok: true },
  ];
  conditions: [
    { action: "recent"; mountain?: string } | { action: "post"; key: string; report: CheckIn },
    Observation[] | { ok: true },
  ];
};
export type Resource = keyof CrewCalls;
export type Payload<K extends Resource> = CrewCalls[K][0];
export type Answer<K extends Resource> = CrewCalls[K][1];
