// Shared wire format. The upstream clients and their Node dependencies stay on the server.
import type { Obs, Split, Status } from "./parse";
import type { StationDef, WaveSource } from "./stations";

export interface StationOut {
  id: string; name: string; lat: number; lon: number; owner: string; source: WaveSource;
  dir_kind: StationDef["dirKind"];
  status: Status; age_min: number | null; reason?: string;
  latest: Obs | null; history: Obs[]; split?: Split;
  /** upstream problems that did not decide the status (e.g. CDIP timed out and NDBC .txt carried the waves) */
  notes?: string[];
}
export interface LiveBuoys {
  generated_at: string;
  sources: Record<WaveSource, { base: string; requests: number; failed: number }>;
  stations: StationOut[];
}
