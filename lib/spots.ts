import spotsJson from "@/data/spots.json";
import type { Spot } from "./quality/types";

// data/spots.json is validated against lib/spotSchema.ts by lib/__tests__/spots.test.ts (CI), so the page ships no validator
export const SPOTS: Spot[] = (spotsJson as unknown as { spots: Spot[] }).spots;
export const spotById = (id: string): Spot | undefined => SPOTS.find((s) => s.id === id);
