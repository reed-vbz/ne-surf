import type { Unit } from "@/lib/units";
import type { DLayerState } from "@/components/d/DLayers";
import type { RadarLegend } from "@/lib/useRadar";
import { hsCss } from "./swellChartLook";
import { depthLift } from "./seafloorMesh";
import { snowChipColor, SNOW_RAMP_BREAKS } from "./snowColors";

export default function ExplorerLegend({ state, unit, radar, temperature, terrain, interval, scale, zoom, pitch }: {
  zoom:number; pitch:number;
  state: DLayerState; unit: Unit; radar?: RadarLegend; temperature?: Array<[number, string]>;
  terrain: boolean; interval: number; scale: number;
}) {
  const metric = unit === "m";
  let label = "", stops: string[] = [], ticks: string[] = [];
  if (radar) return <div className="ex-legend ex-radar-key">{radar.order.map(k => {
    const ramp = radar.ramps[k];
    if (!ramp?.length) return null;
    const background = ramp.length === 1 ? ramp[0][1] : "linear-gradient(to right," + ramp.map(([, color]) => color).join(",") + ")";
    return <span key={k}><i style={{background}}/>{radar.words[k] ?? k}</span>;
  })}</div>;
  if (state.temp && temperature?.length) {
    const marks = temperature.filter((_,i) => i % Math.ceil(temperature.length / 5) === 0);
    label = "Air · °" + (metric ? "C" : "F");
    stops = marks.map(t => t[1]);
    ticks = marks.map(t => String(Math.round(metric ? (t[0] - 32) / 1.8 : t[0])));
  } else if (state.snow && !terrain) {
    if (state.snowView.look === "white") return <div className="ex-legend">Snow cover · white</div>;
    label = (state.snowView.show === "new" ? "New snow" : "Snow depth") + (metric ? " · cm" : " · in");
    stops = SNOW_RAMP_BREAKS.map(v => "rgb(" + snowChipColor(v, true).slice(0,3).join(",") + ")");
    ticks = SNOW_RAMP_BREAKS.map((v,i) => (i === 0 ? "<" + (metric ? "3" : "1") : String(Math.round(metric ? v * 2.54 : v))) + (i === 7 ? "+" : ""));
  } else if (state.swell) {
    label = "Offshore waves · " + unit;
    const marks = metric ? [0, 1, 2, 3, 4, 5] : [0, 3, 6, 9, 12, 15];
    ticks = marks.map((v,i) => v + (i === 5 ? "+" : ""));
    stops = Array.from({ length:31 }, (_,i) => hsCss(i * marks[5] / 30 / (metric ? .3048 : 1), state.palette));
  } else if (state.depth) {
    const scale = depthLift(zoom,pitch);
    label = "Seafloor · " + unit + (scale ? " · " + scale.toFixed(1)+"× relief" : "");
    stops=["#82dbd4","#3dadb9","#2380a6","#1c5b83","#143b61","#0f2742","#091323"];
    ticks = metric ? ["0","5","20","60","200","1k","5k"] : ["0","16","66","197","656","3.3k","16k"];
  }
  else if (state.wind) label = "Wind direction";
  else label = "Terrain";
  const caption = state.snow && terrain || !state.swell && !state.temp && !state.wind && !state.depth && !state.snow;
  return <div className="ex-legend">
    <span>{label}</span>
    {caption ? <b>{interval} m contours{scale > 0 ? " · " + scale.toFixed(1) + "× relief" : ""}</b> : null}
    {stops.length > 0 && <>
      {state.snow && !state.temp ?
        <div className="ex-steps">{stops.map((color,i) => <span key={i}><i style={{background:color}}/>{ticks[i]}</span>)}</div> :
        <><div className="ex-ramp" style={{background:"linear-gradient(to right," + stops.join(",") + ")"}}/>
        <div className="ex-axis">{ticks.map((tick,i) => <span key={i}>{tick}</span>)}</div></>}
    </>}
  </div>;
}
