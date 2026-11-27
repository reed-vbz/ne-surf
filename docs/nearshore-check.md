# Nearshore (waveray) check against buoys

Generated 2026-11-27T03:46:37+00:00, 20 days of GFS-Wave cycles (00z/12z, f000-f011).

## 44090 from 44018: Cape Cod Bay: Cape Cod blocks E-SE swell
Target depth 25.3 m, boundary depth 72.1 m, 492 model hours, 464 with buoy obs. Bathymetry: NOAA CRM vol1 3" (stride 6, www.ngdc.noaa.gov).

| prediction | n | bias m | RMSE m | scatter idx | r |
|---|---|---|---|---|---|
| offshore | 464 | 0.715 | 0.903 | 1.376 | 0.707 |
| gfswave_point | 464 | -0.216 | 0.279 | 0.425 | 0.891 |
| waveray_full | 464 | -0.143 | 0.338 | 0.515 | 0.674 |
| waveray_table | 464 | -0.14 | 0.358 | 0.546 | 0.608 |

Table shortcut vs full spectrum: bias 0.004 m, RMSE 0.098 m, r 0.967.

## 44020 from 44018: Nantucket Sound: shallow, ringed by Cape Cod, Nantucket and the Vineyard
Target depth 12.0 m, boundary depth 72.2 m, 492 model hours, 492 with buoy obs. Bathymetry: NOAA CRM vol1 3" (stride 6, www.ngdc.noaa.gov).

| prediction | n | bias m | RMSE m | scatter idx | r |
|---|---|---|---|---|---|
| offshore | 492 | 0.866 | 1.033 | 2.238 | 0.729 |
| gfswave_point | 492 | 0.101 | 0.208 | 0.45 | 0.88 |
| waveray_full | 492 | -0.014 | 0.174 | 0.378 | 0.854 |
| waveray_table | 492 | -0.013 | 0.184 | 0.399 | 0.856 |

Table shortcut vs full spectrum: bias 0.002 m, RMSE 0.054 m, r 0.98.

## 44013 from 44098: Boston approach: sheltered from N by Cape Ann, from S by Cape Cod
Target depth 63.3 m, boundary depth 75.3 m, 492 model hours, 491 with buoy obs. Bathymetry: NOAA CRM vol1 3" (stride 6, www.ngdc.noaa.gov).

| prediction | n | bias m | RMSE m | scatter idx | r |
|---|---|---|---|---|---|
| offshore | 491 | 0.036 | 0.317 | 0.411 | 0.807 |
| gfswave_point | 491 | -0.218 | 0.286 | 0.37 | 0.95 |
| waveray_full | 491 | -0.109 | 0.283 | 0.366 | 0.877 |
| waveray_table | 491 | -0.056 | 0.264 | 0.342 | 0.879 |

Table shortcut vs full spectrum: bias 0.054 m, RMSE 0.064 m, r 0.997.

## 44029 from 44098: Mass Bay: partly sheltered
Target depth 62.9 m, boundary depth 75.6 m, 492 model hours, 395 with buoy obs. Bathymetry: NOAA CRM vol1 3" (stride 6, www.ngdc.noaa.gov).

| prediction | n | bias m | RMSE m | scatter idx | r |
|---|---|---|---|---|---|
| offshore | 395 | 0.066 | 0.289 | 0.404 | 0.858 |
| gfswave_point | 395 | -0.118 | 0.234 | 0.327 | 0.947 |
| waveray_full | 395 | -0.017 | 0.242 | 0.337 | 0.914 |
| waveray_table | 395 | 0.051 | 0.253 | 0.354 | 0.906 |

Table shortcut vs full spectrum: bias 0.068 m, RMSE 0.077 m, r 0.996.

## 44030 from 44098: Western Maine shelf: open water control, little should change
Target depth 66.3 m, boundary depth 75.0 m, 492 model hours, 249 with buoy obs. Bathymetry: NOAA CRM vol1 3" (stride 6, www.ngdc.noaa.gov).

| prediction | n | bias m | RMSE m | scatter idx | r |
|---|---|---|---|---|---|
| offshore | 249 | 0.131 | 0.273 | 0.382 | 0.876 |
| gfswave_point | 249 | -0.087 | 0.218 | 0.306 | 0.914 |
| waveray_full | 249 | -0.006 | 0.208 | 0.291 | 0.904 |
| waveray_table | 249 | 0.047 | 0.219 | 0.307 | 0.898 |

Table shortcut vs full spectrum: bias 0.052 m, RMSE 0.063 m, r 0.996.
