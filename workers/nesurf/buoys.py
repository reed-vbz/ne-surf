"""NDBC buoy positions used for model calibration (from https://www.ndbc.noaa.gov/data/stations/station_table.txt, 2026-09-21)."""
BUOY_POSITIONS: dict[str, tuple[float, float]] = {
    "44097": (40.966, -71.123),  # Block Island, RI
    "44008": (40.500, -69.254),  # Nantucket 54 NM SE
    "44013": (42.346, -70.651),  # Boston 16 NM E
    "44090": (41.840, -70.329),  # Cape Cod Bay
    "44098": (42.800, -70.169),  # Jeffrey's Ledge, NH
    "44007": (43.525, -70.140),  # Portland 12 NM SE
}

# Forecast verification set (ECMWF fetch + S0 archive): the 15 buoys the 2026-09-30 swell study scored, a superset of
# BUOY_POSITIONS. Kept separate so the app's fallback buoy markers and calibrate's loop stay on the six above.
# Positions from NDBC activestations.xml (saved 2026-09-30); all inside NE_BBOX.
VERIFY_BUOYS: dict[str, tuple[float, float]] = {
    "44007": (43.525, -70.140),  # Portland 12 NM SE
    "44008": (40.500, -69.254),  # Nantucket 54 NM SE
    "44011": (41.088, -66.546),  # Georges Bank
    "44013": (42.346, -70.651),  # Boston 16 NM E
    "44020": (41.497, -70.283),  # Nantucket Sound
    "44027": (44.284, -67.301),  # Jonesport 20 NM SE
    "44029": (42.523, -70.566),  # Massachusetts Bay (A01)
    "44030": (43.179, -70.426),  # Western Maine Shelf (B01)
    "44032": (43.715, -69.355),  # Central Maine Shelf (E01)
    "44033": (44.055, -68.996),  # Penobscot Bay (F01)
    "44034": (44.103, -68.112),  # Eastern Maine Shelf (I01)
    "44085": (41.387, -71.032),  # Buzzards Bay
    "44090": (41.840, -70.329),  # Cape Cod Bay
    "44097": (40.966, -71.123),  # Block Island, RI
    "44098": (42.800, -70.169),  # Jeffrey's Ledge, NH
}
