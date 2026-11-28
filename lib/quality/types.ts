/** Shapes shared by the score engine. Kept free of React/Next so it runs in Node, workers, and tests. */

export type Sector = { from_deg: number; to_deg: number };
export type LatLon = { lat: number; lon: number };
export type TideState = "low" | "mid" | "high";
export type TidePhase = "any" | "rising" | "falling";

/** Mirrors data/spots.schema.json. */
export interface Spot {
  /** NWS surf-zone forecast zone (and sub-coast) the face calibration pairs this spot with; see scripts/calibrate-faces.ts. */
  nws_surf_zone?: { zone: string; coast?: string };
  id: string;
  name: string;
  state: "RI" | "MA" | "NH" | "ME";
  area?: string;
  location: LatLon;
  break_type: "beach" | "reef" | "point" | "jetty" | "rivermouth" | "slab";
  facing_deg: number;
  offshore_sample_point: LatLon;
  swell: {
    window: Sector;
    ideal_deg: number;
    angle_tolerance_deg?: number;
    min_period_s: number;
    ideal_period_s: number;
    min_height_m: number;
    ideal_height_m: number;
    max_height_m: number;
    shoaling_factor?: number;
  };
  shadow_sectors?: Array<Sector & { attenuation: number; by: string; min_period_s?: number; distance_km?: number }>;
  wind: {
    offshore_deg: number;
    offshore_tolerance_deg: number;
    max_onshore_kts: number;
    max_cross_kts: number;
    glassy_below_kts?: number;
    hrrr_sample_point?: LatLon;
  };
  tide: {
    station_id: string;
    station_kind: "reference" | "subordinate";
    preferred: TideState[];
    phase?: TidePhase;
    avoid?: TideState[];
    notes?: string;
  };
  buoys: string[];
  skill?: string;
  season?: string[];
  notes?: string;
  confidence: "verified" | "approximate";
  verification?: Record<string, string>;
}

/** One swell train (a GFS-Wave partition, or the wind sea). Heights in metres, "from" degrees. */
export interface SwellTrain {
  hs: number;
  tp: number;
  dp: number;
  kind: "swell" | "windsea";
  /**
   * Ray-traced energy transfer from the offshore point to the break (waveray, data/nearshore.json):
   * refraction, headland/island sheltering and bottom friction, shoaling removed. Replaces the hand-set
   * shadow sectors when present. 1 = arrives intact, 0 = fully blocked, > 1 = focused.
   */
  k2?: number;
}

/** Everything the engine needs for one spot at one instant. */
export interface Conditions {
  wave_status?: "available" | "missing";
  trains: SwellTrain[];
  /** `source`: HRRR (hourly, 3 km, gusts) inside its 48 h horizon, else the GFS wind carried in the wave file */
  wind: { speed_kts: number; dir_from_deg: number; gust_kts?: number; source?: "hrrr" | "gfs" } | null;
  tide: { state: TideState; phase: TidePhase; height_m: number; range_fraction: number } | null;
  /**
   * Fading buoy correction already applied to `trains`, after the blend (from the spot's nearest switched-on buoy), for display:
   * `applied` = `factor` ** `weight`, weight 1 to 12 h lead, fading linearly to 0 at 48 h (lead from the GFS cycle).
   */
  calibration?: { buoy: string; factor: number; weight: number; applied: number; lead_h: number; n_train: number; basis?: "blend" | "gfs" | "mixed" } | null;
  /** 50/50 GFS-Wave + ECMWF total Hs already applied to `trains` (every train × factor); null where ECMWF has no value. Absent without ECMWF data. */
  blend?: { gfs_hs: number; ecmwf_hs: number; factor: number } | null;
  /** Nearshore slope from NOAA CRM transects (data/bathymetry.json). */
  bathy?: { slope_tan: number | null; quality: string; has_bar?: boolean } | null;
}

export type Band = "very_poor" | "poor" | "poor_to_fair" | "fair" | "fair_to_good" | "good" | "epic";
export type Color = "grey" | "yellow" | "green";

export interface ScoreBreakdown {
  available?: boolean;
  score: number;              // 0-100
  band: Band;
  color: Color;
  face_ft: number;            // estimated breaking face height, feet
  face_m: number;
  components: {
    swell_angle: number;      // 0-1 energy-weighted angle match after shadowing
    swell_size: number;       // 0-1 how close face height is to the spot's ideal
    swell_period: number;     // 0-1
    wind: number;             // 0-1
    tide: number;             // 0-1
  };
  dominant: SwellTrain | null; // the train contributing most usable energy
  usable_hs_m: number;         // combined Hs of energy that actually reaches the break
  nearshore: { xi: number | null; breaker: "spilling" | "plunging" | "surging" | "unknown"; shape: number; method: string };
  reasons: string[];           // human-readable, ordered most important first
}
