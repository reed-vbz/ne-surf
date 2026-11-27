/** Swell-direction styles built on the plug-in interface (types.ts). "fronts" is the map's default (Reed, 2026-09-30). */
import * as fronts from "./fronts";
import type { SwellStyleModule } from "./types";

export const EXTRA_STYLES: Record<"fronts", SwellStyleModule> = { fronts };
