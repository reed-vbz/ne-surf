import type { LiveBuoys } from "../liveBuoys/types";

// Keep stable keys through browser upgrades. A future native store can hydrate a
// synchronous snapshot before mounting React. Never put a member session here.
export type PreferenceKey =
  | "ne-map-views-v1" | "ne-surf-stars" | "ne-account-change" | "ne-surf-units"
  | "ne-surf-theme" | "ne-surf-palette" | "ne-surf-bathy" | "ne-surf-swell"
  | "ne-surf-graph" | "ne-surf-spots" | "ne-surf-top" | "ne-surf-onboarded"
  | "ne-surf-install" | "noreaster-install-seen-v1" | "noreaster-pending-forecast"
  | "ne-surf-hourly-layers-v1";

export interface Store<Key extends string> {
  /** null means absent, undefined means inaccessible. */
  get(key: Key): string | null | undefined;
  set(key: Key, value: string): boolean;
  remove(key: Key): boolean;
}

export type Member = { name: string; stars: string[]; revision: number; binding: string; personal: boolean };
export type AuthAction =
  | { action: "login"; name: string; password: string }
  | { action: "register"; name: string; password: string; invite?: string; stars: string[] }
  | { action: "logout"; binding?: string };
export type AccountAction = AuthAction | { action: "save"; user: string; stars: string[]; revision: number; binding?: string };

export interface Platform {
  /** Chosen by the build, never by URL, user agent or stored setting. */
  readonly host: "web" | "native";
  preferences: Store<PreferenceKey> & {
    /** Other tabs, including a full clear. Local changes update React directly. */
    onExternalChange(key: PreferenceKey, notify: () => void): () => void;
  };
  session: Store<"ne-surf-reload" | "ne-surf-updated-from">;
  locate(): Promise<{ lat: number; lon: number } | "unsupported" | "unavailable">;
  shareForecast(title: string): Promise<"shared" | "copied" | "cancelled" | "failed">;
  shareSignup(): ReturnType<Platform["shareForecast"]>;
  account(action?: AccountAction): Promise<Member | { name: null }>;
  checkInvite(invite: string): Promise<void>;
  buoys(): Promise<LiveBuoys>;
}
