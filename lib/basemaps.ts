import type { RasterSourceSpecification } from "maplibre-gl";

/** Public USGS National Map cached service: Web Mercator, 256 px tiles.
 * Provider metadata: https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer
 * Request only visible tiles; retain normal browser caching. No key is required.
 */
export const USGS_TOPO_SOURCE: RasterSourceSpecification = {
  type: "raster",
  tiles: ["https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer/tile/{z}/{y}/{x}"],
  tileSize: 256,
  maxzoom: 16,
  attribution: '<a href="https://www.usgs.gov/programs/national-geospatial-program/national-map" target="_blank" rel="noopener">USGS The National Map</a>',
};

export const TERRAIN_CREDIT = '<a href="https://www.usgs.gov/3d-elevation-program">USGS 3DEP</a> · <a href="https://www.naturalearthdata.com/">Natural Earth</a>';
