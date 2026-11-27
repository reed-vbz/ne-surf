/**
 * Curated live ocean-wave buoys for the map (Gulf of Maine → Cape Hatteras, plus the Scotian Shelf).
 * id/lat/lon/owner are verbatim from https://www.ndbc.noaa.gov/activestations.xml (fetched 2026-09-29 14:05Z);
 * names are shortened from the same file. Positions are NDBC's listed station positions, not the drifting watch circle.
 *
 * source = where the WAVE series comes from. The NDBC realtime2 .txt is fetched for every station anyway (wind, water
 * temperature, and the fallback wave series when the primary source is down).
 * hasSplit = the NDBC .spec swell/wind-sea split is real: NDBC-owned hulls only, and only those whose 45-day .spec actually
 * carries SwH/SwP (44025, 44014, 41025 are NDBC-owned but their .spec split was MM on every row on 2026-09-29). The .spec is
 * still fetched for every owner "NDBC" hull, because its stamp is the wave time (lib/liveBuoys/parse.ts, CARRY_LO).
 * CDIP-run partner buoys publish a fake split (SwP pinned at the 0.1 Hz separation, never below 10.0 s) so they never get one.
 * dirKind = what dir_deg means: NDBC MWD is the FROM direction at the dominant period and CDIP waveDp is the FROM direction at
 * the spectral peak (both "peak"); NERACOOS mean_wave_direction is the spectrally averaged FROM direction ("mean"). All °true.
 *
 * Deliberately excluded: dead/404 44005 44018 44037 44024 44017 44066 44089 44073 44490 44039 44040 44022; lakes/bays
 * 45012 45215 45135 45190 45221 45178, CBIBS 44080 44063 44062 44042 44058 44072, 44069, 44074, 44009, and 44087
 * Thimble Shoal (CDIP 240, inside the Chesapeake entrance at 37.043 -76.129). NERACOOS M01/N01 are dead.
 */

export type WaveSource = "ndbc" | "cdip" | "neracoos";

export interface StationDef {
  id: string; name: string; lat: number; lon: number; owner: string;
  source: WaveSource;
  /** CDIP station number (THREDDS realtime file <cdip>p1_rt.nc); verified against that file's wmo_id attribute 2026-09-29 */
  cdip?: string;
  /** NERACOOS ERDDAP platform (dataset <neracoos>_waves); verified against wmo_platform_code */
  neracoos?: string;
  hasDir: boolean; hasSplit: boolean; dirKind: "peak" | "mean" | null;
}

const ndbc = (id: string, name: string, lat: number, lon: number, hasSplit: boolean): StationDef =>
  ({ id, name, lat, lon, owner: "NDBC", source: "ndbc", hasDir: true, hasSplit, dirKind: "peak" });
const cdip = (id: string, cdipId: string, name: string, lat: number, lon: number, owner: string): StationDef =>
  ({ id, name, lat, lon, owner, source: "cdip", cdip: cdipId, hasDir: true, hasSplit: false, dirKind: "peak" });
const neracoos = (id: string, platform: string, name: string, lat: number, lon: number): StationDef =>
  ({ id, name, lat, lon, owner: "Northeastern Regional Association of Coastal Ocean Observing Systems", source: "neracoos",
     neracoos: platform, hasDir: true, hasSplit: false, dirKind: "mean" });

export const STATIONS: StationDef[] = [
  // Gulf of Maine / Southern New England, NDBC-owned hulls: .txt every 10 min, waves every 30 min, real .spec split.
  ndbc("44027", "Jonesport, ME", 44.284, -67.301, true),
  ndbc("44007", "Portland, ME", 43.525, -70.14, true),
  ndbc("44013", "Boston, MA", 42.346, -70.651, true),
  ndbc("44020", "Nantucket Sound, MA", 41.497, -70.283, true),
  ndbc("44011", "Georges Bank", 41.088, -66.546, true),
  ndbc("44008", "Nantucket 54 NM SE", 40.5, -69.254, true),
  // Gulf of Maine / SNE partner Datawell buoys run by CDIP (THREDDS realtime, CORS *), 30-min samples with decimal Tp.
  cdip("44098", "160", "Jeffreys Ledge, NH", 42.8, -70.169, "University of New Hampshire"),
  cdip("44090", "221", "Cape Cod Bay, MA", 41.84, -70.329, "Woods Hole Group/NERACOOS"),
  cdip("44085", "260", "Buzzards Bay, MA", 41.387, -71.032, "Woods Hole Group/NERACOOS"),
  cdip("44097", "154", "Block Island, RI", 40.966, -71.123, "SCRIPPS"),
  // Gulf of Maine NERACOOS/UMaine moorings (ERDDAP <X>01_waves, CORS *, hourly, time = end of period per clock_time attr).
  neracoos("44034", "I01", "I01 Eastern Maine Shelf", 44.103, -68.112),
  neracoos("44033", "F01", "F01 Penobscot Bay", 44.055, -68.996),
  neracoos("44032", "E01", "E01 Central Maine Shelf", 43.715, -69.355),
  neracoos("44030", "B01", "B01 Western Maine Shelf", 43.179, -70.426),
  neracoos("44029", "A01", "A01 Massachusetts Bay", 42.523, -70.566),
  // NY Bight / Mid-Atlantic NDBC-owned hulls (44025 reports 30-min waves; 44025/44014/41025 have no .spec split).
  ndbc("44065", "New York Harbor Entrance", 40.368, -73.701, true),
  ndbc("44025", "Long Island 30 NM S of Islip, NY", 40.258, -73.175, false),
  ndbc("44014", "Virginia Beach 64 NM E, VA", 36.603, -74.837, false),
  ndbc("41025", "Diamond Shoals, NC", 35.026, -75.38, false),
  // NY Bight / Mid-Atlantic partner Datawell buoys run by CDIP.
  cdip("44091", "209", "Barnegat, NJ", 39.772, -73.769, "U.S. Army Corps of Engineers"),
  cdip("44084", "263", "Bethany Beach, DE", 38.537, -75.044, "SCRIPPS"),
  cdip("44099", "147", "Cape Henry, VA", 36.915, -75.722, "SCRIPPS"),
  cdip("44088", "171", "Virginia Beach Offshore, VA", 36.612, -74.839, "SCRIPPS"),
  cdip("44100", "430", "Duck FRF 26 m, NC", 36.257, -75.593, "SCRIPPS"),
  cdip("44086", "243", "Nags Head, NC", 36.001, -75.421, "UNC Coastal Studies Institute"),
  cdip("44095", "192", "Oregon Inlet, NC", 35.75, -75.33, "UNC Coastal Studies Institute"),
  cdip("41120", "250", "Cape Hatteras East, NC", 35.258, -75.285, "SCRIPPS"),
  // Mid-Atlantic partners only on NDBC: USACE FRF (its .spec SwP never drops below 10 s either) and the OOI Pioneer moorings
  // (hourly waves; WVHT+DPD and WVHT+MWD arrive on two .txt rows 10 min apart, merged by the duplicate rule; no APD).
  { id: "44056", name: "Duck FRF, NC", lat: 36.2, lon: -75.714, owner: "U.S. Army Corps of Engineers", source: "ndbc", hasDir: true, hasSplit: false, dirKind: "peak" },
  { id: "44079", name: "OOI Pioneer North", lat: 36.175, lon: -74.827, owner: "NSF Ocean Observatories Initiative", source: "ndbc", hasDir: true, hasSplit: false, dirKind: "peak" },
  { id: "41083", name: "OOI Pioneer South", lat: 35.725, lon: -74.853, owner: "NSF Ocean Observatories Initiative", source: "ndbc", hasDir: true, hasSplit: false, dirKind: "peak" },
  // Scotian Shelf, Environment and Climate Change Canada via NDBC: hourly WVHT + whole-second DPD only (no direction), and
  // realtime2 keeps just the last 24 h for them.
  ...([
    ["44489", "West Chedabucto Bay, NS", 45.49, -61.14], ["44488", "East of Chedabucto Bay, NS", 45.44, -60.95],
    ["44258", "Halifax Harbour, NS", 44.5, -63.4], ["44139", "Banquereau Bank, NS", 44.24, -57.1],
    ["44150", "La Have Bank, NS", 42.5, -64.02], ["44137", "East Scotia Slope, NS", 42.26, -62.03],
  ] as const).map(([id, name, lat, lon]): StationDef =>
    ({ id, name, lat, lon, owner: "Environment and Climate Change Canada", source: "ndbc", hasDir: false, hasSplit: false, dirKind: null })),
];
