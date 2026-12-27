// The one binding for shared screens and hooks. A packaged build can substitute
// device services here without changing forecast calculations or UI components.
import type { Platform } from "./contracts";
import { preferences, session } from "./webStorage";
import { webApi } from "./webApi";
import { locate, shareForecast } from "./webDevice";

export const platform: Platform = { host: "web", preferences, session, locate, shareForecast, ...webApi };
export type { AccountAction, AuthAction, Member, Platform, PreferenceKey } from "./contracts";
