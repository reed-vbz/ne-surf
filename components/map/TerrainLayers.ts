import { TileLayer } from "@deck.gl/geo-layers";
import { BitmapLayer } from "@deck.gl/layers";
import { MaskExtension } from "@deck.gl/extensions";

const SERVICE = "https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/exportImage";
const mask = new MaskExtension();

/** Land-only cartography. Both layers use the caller's existing coastline mask.
 * USGS contour output encodes minor/index strokes as 1/2, with transparent gaps.
 * Do not use dynamic contour counts: their intervals would differ across tiles.
 */
export function terrainLayers(maskId: string, inverted = false) {
  return [false, true].map(contours => new TileLayer<HTMLCanvasElement>({
    id: contours ? "land-elevation-contours" : "land-relief",
    tileSize: 512, minZoom: contours ? 13 : 4, maxZoom: 15,
    visibleMinZoom: contours ? 13 : 0,
    extent: [-78,35,-66,48], maxRequests: 4, maxCacheSize: 64, debounceTime: 180,
    refinementStrategy: "no-overlap",
    getTileData: async ({ bbox, signal }) => {
      if (!("west" in bbox)) throw new Error("Terrain requires geographic tile bounds");
      const blankTile = () => { const canvas = document.createElement("canvas"); canvas.width = 512; canvas.height = 512; return canvas; };
      try {
        const params = new URLSearchParams({
          bbox: [bbox.west,bbox.south,bbox.east,bbox.north].join(","),
          bboxSR: "4326", imageSR: "3857", size: "512,512", format: "png32", f: "image",
          renderingRule: JSON.stringify({ rasterFunction: contours ? "Preset 10ft Contour Interval" : "Hillshade Multidirectional" }),
        });
        const response = await fetch(`${SERVICE}?${params}`, { signal });
        // USGS is an enhancement to the local terrain/bathymetry layers. A
        // service outage should leave the map usable without a red tile error.
        if (!response.ok) return blankTile();
        const bitmap = await createImageBitmap(await response.blob());
        const canvas = document.createElement("canvas"); canvas.width=512; canvas.height=512;
        const ctx = canvas.getContext("2d")!; ctx.drawImage(bitmap,0,0); bitmap.close();
        const pixels = ctx.getImageData(0,0,512,512);
        for(let i=0;i<pixels.data.length;i+=4) {
          const value=pixels.data[i], alpha=pixels.data[i+3];
          pixels.data[i]=67; pixels.data[i+1]=91; pixels.data[i+2]=83;
          pixels.data[i+3]=contours ? (alpha ? (value>=2?125:65) : 0) : Math.min(145,(255-value)*2)*alpha/255;
        }
        ctx.putImageData(pixels,0,0); return canvas;
      } catch {
        return blankTile();
      }
    },
    renderSubLayers: props => {
      const b=props.tile.bbox;
      if(!("west" in b)) return null;
      return new BitmapLayer({...props, data:undefined, image:props.data,
        bounds:[b.west,b.south,b.east,b.north],
        extensions:[mask],maskId,maskInverted:inverted,maskByInstance:false,
        pickable:false,
      });
    },
  }));
}
