// Feature-local binding. Only the ski log needs the GPS watch and private
// recording store. A packaged client can supply both without changing the
// log screens, validation rules or the rest of the forecast bundle.
import type { LocationSample, SkiSession } from "../crew/skiSession";
import { watchSkiing } from "./skiDevice";
import { openSkiDrafts } from "./skiDrafts";

export interface SkiListener {
  sample(position: LocationSample): void;
  weak(message: string): void;
  pause(message: string): void;
  screen(awake: boolean): void;
}

export interface SkiDrafts {
  readonly draft: SkiSession | null;
  checkpoint(log: SkiSession): Promise<void>;
  clear(): Promise<void>;
  close(): void;
}

interface SkiPlatform {
  watch(listener: SkiListener): () => void;
  openDrafts(member: string, secret: string): Promise<SkiDrafts>;
}

export const ski: SkiPlatform = { watch: watchSkiing, openDrafts: openSkiDrafts };
