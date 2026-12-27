import Link from "next/link";
import TopBar from "@/components/spots/TopBar";
import lakeIndex from "@/public/data/lake-depth/index.json";
import webcamIndex from "@/public/data/webcams.json";
import { SNOW_CREDITS } from "@/components/mountains/mountainData";

export const metadata = { title: "About" };

type LakeSource = { lake: string; method: string; year: string; credit: string; source_url: string };
type Cam = { id: string; name: string; state: string; provider: string; page: string };

/** A glass section that folds: the title is the summary, the chevron comes from .sp-fold (spot-page.css). */
function Fold({ title, open, id, children }: { title: string; open?: boolean; id?: string; children: React.ReactNode }) {
  return (
    <details className="sp-fold nesurf-glass" open={open} id={id}>
      <summary>{title}</summary>
      <div className="sp-fold-body">{children}</div>
    </details>
  );
}

export default function About() {
  const lakes: LakeSource[] = lakeIndex.sources;
  const cams: Cam[] = webcamIndex.cams;
  const camProviders = [...new Set(cams.map((c) => c.provider))].sort();
  return (
    <main className="sp sp-about doc">
      <TopBar />

      <section className="sp-card nesurf-glass sp-doc-intro">
        <h1>How Nor’easter works</h1>
        <p>Nor’easter is a free, open-source forecast for New England: the surf at every break from Rhode Island to Maine, snow for the mountains, and radar, wind and temperature on the map. For the surf it takes the public wave, wind and tide models that NOAA publishes, adds ECMWF&apos;s wave model through Open-Meteo, and works out what each break should be doing hour by hour for the week ahead.</p>
        <p>Every break gets one of three words, Good, Fair or Poor, from how the swell, the wind and the tide line up with what that spot likes. The face heights and the ratings are estimates from physics and hand-entered local knowledge; no human forecaster checks or corrects them, so treat them as a starting point rather than a report from the beach.</p>
        <p>Buoys report conditions offshore. We only apply a correction if it improved earlier forecasts for that buoy in a separate test. The time on an observation tells you when it was measured. Nothing is sold or tracked, and the code and every spot definition are open. <Link href="/">Back to the feed</Link>.</p>
      </section>

      <Fold title="Data" open>
        <ul>
          <li><strong>Swell.</strong> We use up to three swell components and wind sea from NOAA GFS-Wave (WAVEWATCH III). The grid is hourly through hour 120, then every three hours through hour 186. Those extra hours keep the full seven-day view covered as a run ages.</li>
          <li><strong>Spot wave height</strong>: the 50/50 average of the GFS-Wave and ECMWF WAM 9 km total wave height at each spot&apos;s offshore point, ECMWF via <a href="https://open-meteo.com/">Open-Meteo</a>. Periods, directions and the swell split stay GFS-Wave, and so does the wave shading on the map. Break readings on the map use the averaged heights. An hour without an ECMWF value is GFS-Wave only.</li>
          <li><strong>Wind</strong>: NOAA HRRR 10 m wind and gusts, 3 km, hourly to 48 h. Beyond 48 h the coarser GFS wind carried in the wave files is used.</li>
          <li><strong>Buoys</strong>: live observations from 36 stations, re-read every 5 minutes: NOAA NDBC realtime, Scripps CDIP and NERACOOS, including the swell / wind-sea split where the buoy reports it.</li>
          <li><strong>Tides</strong>: NOAA CO-OPS predictions and observed water level for 15 stations.</li>
          <li><strong>Bathymetry.</strong> The 3D seafloor uses the 2023 Northeast <a href="https://www.ncei.noaa.gov/products/coastal-relief-model">NOAA Coastal Relief Model</a> at one arc second. Break calculations use separate depth profiles.</li>
          <li><strong>Snow.</strong> {SNOW_CREDITS.nbm} {SNOW_CREDITS.gfs} Snow on the ground and the past 7 days of snowfall on the mountain pages come from the NOAA and ECCC analyses credited under <Link href="#sources">All sources</Link>.</li>
        </ul>
      </Fold>

      <Fold title="The score">
        <p>Each spot gets a 0–100 score per forecast hour. It is a product of gates rather than a weighted sum: a flat ocean or a blown-out wind zeroes it no matter how good everything else is.</p>
        <ol>
          <li><strong>Swell reach</strong>. Every swell train is checked against the spot&apos;s exposure window and ideal direction, then attenuated by land shadows (Block Island, Long Island, Martha&apos;s Vineyard, Nantucket, Cape Cod, Cape Ann) that were ray-cast from a land mask. Energy that survives is summed into a usable height.</li>
          <li><strong>Buoy correction</strong>. Each buoy&apos;s recent observed wave height, divided by the height this site forecast at that buoy, gives a multiplier (kept within 0.6–1.6). It applies at full strength for the first 12 hours of a run and fades linearly to nothing at 48 hours: a flat correction was found to make forecasts beyond 12 hours worse. It is switched on per buoy, only where a held-out test on past forecasts of the same kind of heights (blended with ECMWF, or GFS-Wave alone) shows it cuts the error, and it corrects only heights of that kind, only while that buoy has reported within the last day and the correction belongs to the run being shown. Each spot uses the first buoy listed for its stretch of coast, or the next listed one only when that buoy has stopped reporting (or has no correction on file); if that buoy&apos;s test fails, the spot gets no correction. Periods and directions are never corrected. It was tested on one autumn period; winter storms are untested.</li>
          <li><strong>Breaking waves.</strong> We estimate wave faces from the height, direction and period of each swell that reaches the break. Bottom slope informs the breaker type. Beach estimates use a comparison with six days of October 2026 forecasts at five beaches. The Wall, Good Harbor, Nauset and Misquamicut use provisional local adjustments. Other beach breaks share the regional beach estimate. Reefs, points and river mouths use a separate period correction. We have yet to validate these estimates against waves observed at the beach.</li>
          <li><strong>Model range.</strong> We run the same calculation with GFS-Wave and ECMWF offshore heights, keeping the GFS swell directions and periods fixed. The range shows how those inputs affect the estimate. It can miss larger sets. Buoy readings and NWS nearshore heights describe conditions in the water at their own locations.</li>
          <li><strong>Wind</strong>. HRRR wind is split into offshore, cross-shore and onshore components against the spot&apos;s offshore bearing.</li>
          <li><strong>Tide</strong>. The predicted height is placed within the surrounding low–high swing (low / mid / high thirds) and matched to the spot&apos;s preference.</li>
        </ol>
        <p>The score is shown as one of three words: <strong>Good</strong> (score 60 and above), <strong>Fair</strong> (30–59) and <strong>Poor</strong> (below 30). Good needs size, period, wind and tide all in their ideal zones at once.</p>
      </Fold>

      <Fold title="Surf forecast and swell energy" id="surf">
        <p>Each break&apos;s surf forecast starts with a card for every day of the week. A card gives the range of estimated surf faces over the daylight hours still to come, or over the rest of the night after sunset. It also shows the swell energy at the day&apos;s featured hour and three wind bands for morning, midday and afternoon, coloured by how well the wind suits the break. A gap means the forecast is unavailable for that period.</p>
        <p>Swell energy, in kJ, compares how much wave energy reaches one metre of crest at the break in 10 seconds. Each swell train contributes 0.42 × height² (metres) × peak period (seconds) kW per metre, a deep-water approximation from the U.S. Department of Energy&apos;s wave energy resource assessment. The same direction and shelter weights as the score then reduce each contribution, and the total covers the 10-second window. Larger, longer-period swells carry more energy. The number is an estimate for comparing hours and breaks, not measured breaking-wave power, and the daily figure is the reading at the featured hour, not a daily sum. The sources view shows each train&apos;s offshore height, period, direction and share of the energy, and notes any land that shadows it.</p>
        <p>A wave forecast is hidden when its model run is more than 18 hours old or its files are more than 12 hours old. Breaks then say the wave update is delayed until a newer run arrives.</p>
      </Fold>

      <Fold title="Forecast map and Storm Mode" id="forecast-map">
        <p>The surf and snow maps, the 3D views and Storm Mode share one seven-day clock, so the feed, the map and a break or mountain report show the same model run, hour, elevation and snow period. When you pick an hour on a break or mountain report, or an elevation on a mountain report, the page address keeps it, so a shared or refreshed link opens the same reading. Open the map from the feed, from <strong>Map</strong> on a break or mountain page, or with <strong>Explore seafloor in 3D</strong> or <strong>Explore mountain in 3D</strong>. Switch between <strong>Surf map</strong> or <strong>Snow map</strong>, <strong>3D seafloor</strong> or <strong>3D terrain</strong>, and <strong>Storm Mode</strong> at the top. Weather and radar, ocean charts and cameras open the separate map described under Map and time.</p>
        <p>The clock starts at the current hour, or at the first hour of the snow run when that is later. It steps every hour to 72 hours, every 3 hours to 120 hours and every 6 hours to 168 hours. A step is a time to read the forecast, not a model output time: wave maps show the nearest wave model step within 90 minutes, and snow totals between model steps are shared out in proportion. Play the forecast, step forward or back, or drag the timeline. The source panel identifies the model run.</p>
        <p>For a mountain, choose <strong>Summit</strong>, <strong>Mid</strong> or <strong>Base</strong>, then the period the snowfall covers:</p>
        <ul>
          <li><strong>Day</strong>: the local calendar day, marked Partial when the forecast covers only part of it.</li>
          <li><strong>7 days</strong>: the full 168 hours from the start of the clock.</li>
          <li><strong>24 hr</strong>: the 24 hours after the selected time.</li>
          <li><strong>To time</strong>: from the start of the clock to the selected time.</li>
        </ul>
        <p>A mountain report opens on the selected day&apos;s new snow, or on the period carried from the map. Its 24 and 72 hour ranges convert NOAA&apos;s liquid precipitation percentiles into snow. They are not calibrated snowfall odds, and a row without that evidence says the range is unavailable. Snow rates are averages over the model interval shown.</p>
        <p><strong>Storm Mode</strong> plays the same seven days with wind arrows and pressure contours; on a mountain it opens on snow rate. Pressure tracks follow the low-pressure centres in the GFS forecast. Where at least half of the 31 GEFS ensemble members track a nearby low, shading shows their spread. These are forecast scenarios, not storm warnings or arrival probabilities.</p>
        <p>The 3D seafloor uses the NOAA Coastal Relief Model at 1 arc-second around each break, and the refracted swell trains trace the leading swell over it; their crest spacing and motion are illustrative. The 3D terrain uses real elevation, with an adjustable vertical scale, and shows mapped ski trails and lifts, not which are open. <strong>Sensors</strong> lists buoys that reported in the last 3 hours, the latest radar scan and the ground snow analysis. Observations keep their recorded time during playback. On a device without WebGL 2 graphics, the map switches to a basic map or a wireframe labeled Reduced graphics.</p>
      </Fold>

      <Fold title="Map and time">
        <p>On the weather map and the ocean charts, pins, radar and the hourly drawer follow the selected hour, and buoy spectra are explicitly labeled latest observed. The regional animated field uses the nearest three-hour primary swell step; its time and the wind source appear in the map’s data disclosure.</p>
        <p>The dashed boundary marks detailed bathymetry coverage for the MA–NH–southern Maine map. Waves use a metric eikonal approximation with linear shoaling, empirical friction and a depth cap. This field is illustrative and independent of the empirical spot face-height calculation. Neither is validated against local surf observations. Refraction around complex headlands is not a full spectral diffraction solution.</p>
        <p>The optional surrogate identifies whether its training targets came from the physics teacher or SWAN. A teacher-trained checkpoint is an approximation of that teacher, not independent validation. Old geometry and checkpoints without matching provenance are rejected.</p>
      </Fold>

      <Fold title="What this is not">
        <p>No human forecasters correct the numbers, and the webcams on the map are there to look at; they do not feed the score. Commercial services fold both into their ratings. Spot facing angles, exposure windows and shadows here were checked against a 1 km land mask and OpenStreetMap; size, wind and tide preferences are hand-entered surf knowledge and will be wrong in places. If you know a spot, fix its entry in <code>data/spots.json</code>.</p>
      </Fold>

      <Fold title="All sources" id="sources">
        <p>Everything on the map, with the credit each source asks for.</p>
        <ul>
          <li><strong>Waves and wind</strong>: NOAA NCEP GFS-Wave (WAVEWATCH III), NOAA HRRR, NOAA GFS. Storm Mode&apos;s pressure track spread: NOAA GEFS.</li>
          <li><strong>ECMWF wave model</strong>: ECMWF WAM 9 km. Weather data by <a href="https://open-meteo.com/">Open-Meteo.com</a> (free non-commercial API), licensed <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>. Modified: blended 50/50 with NOAA GFS-Wave for the spot wave heights, including the break readings on the map; the map&apos;s wave shading stays GFS-Wave. The map&apos;s source panel carries this credit whenever it shows averaged heights.</li>
          <li><strong>Buoys</strong>: NOAA National Data Buoy Center; Coastal Data Information Program (CDIP), Scripps Institution of Oceanography; NERACOOS (Northeastern Regional Association of Coastal Ocean Observing Systems).</li>
          <li><strong>Tides</strong>: NOAA CO-OPS.</li>
          <li><strong>Radar</strong>: NOAA MRMS; east of 60° W, Environment and Climate Change Canada&apos;s radar composite (MSC GeoMet). Beyond the reach of every radar (the open ocean), NOAA&apos;s RAP model&apos;s simulated radar, matched each frame to what the radar sees where both overlap: an estimate, not an observation.</li>
          <li><strong>Radar in 3D</strong>: NOAA MRMS&apos;s 3D reflectivity mosaic (28 altitudes, 0.5–19 km): each storm&apos;s echo top (where the echo falls below 18 dBZ in rain, 11 dBZ in snow and sleet), coloured by MRMS&apos;s surface precipitation type and NOAA HRRR&apos;s, drawn to scale with the hills (both exaggerated the same amount).</li>
          <li><strong>Temperature and wind</strong>: NOAA HRRR (3 km) for the next two days, blended into NOAA GFS (0.25°) beyond HRRR&apos;s grid and out to five days; 2 m temperature and 10 m wind.</li>
          <li><strong>Ocean depth</strong>: NOAA ETOPO1 offshore and NOAA NCEI ETOPO 2022 under the Depth layer; NOAA NCEI Coastal Relief Model near shore. The 3D seafloor at each break uses the NOAA NCEI Coastal Relief Model, Northeast (2023), 1 arc-second, EGM2008 heights.</li>
          <li><strong>Ski area illustrations</strong> use mapped runs and lifts from <a href="https://openskimap.org/">OpenSkiMap</a> and <a href="https://www.openstreetmap.org/copyright">© OpenStreetMap contributors</a> (ODbL). Resort maps and trail lists inform selected highlights. The sketches exaggerate relief and do not show current trail openings.</li>
          <li><strong>Land relief</strong>: Local 3D terrain at selected New Hampshire mountains uses the NH GRANIT 2022 bare-earth elevation model where available. Other terrain uses Terrain Tiles on AWS Open Data (Mapzen): United States 3DEP and global GMTED2010 and SRTM terrain data courtesy of the U.S. Geological Survey; global ETOPO1 terrain data, U.S. National Oceanic and Atmospheric Administration; Canada terrain data contains information licensed under the Open Government Licence – Canada. Natural Earth.</li>
          <li><strong>Lakes, rivers and names</strong>: OpenFreeMap vector tiles, © OpenMapTiles, © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>.</li>
          <li><strong>State and national borders</strong>: © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>.</li>
          <li><strong>Snow</strong>:
            <ul>
              <li>{SNOW_CREDITS.nbm}</li>
              <li>{SNOW_CREDITS.gfs}</li>
              <li>{SNOW_CREDITS.ecmwf}</li>
              <li>{SNOW_CREDITS.caldas}</li>
              <li>{SNOW_CREDITS.snodas} {SNOW_CREDITS.snodasCitation}</li>
              <li>{SNOW_CREDITS.nohrsc}</li>
              <li>{SNOW_CREDITS.mountains}</li>
            </ul>
          </li>
        </ul>
      </Fold>

      <Fold title="Licences and credits">
        {lakes.length > 0 && <>
          <h3>Lake depth ({lakes.length} surveyed lakes)</h3>
          <p>Depth is drawn only where one of these surveys measured it; other water is plain. Not for navigation.</p>
          <ul>{lakes.map((l) => <li key={l.lake}><strong>{l.lake}</strong> ({l.method}, {l.year}): {l.credit} <a href={l.source_url}>data</a></li>)}</ul>
        </>}
        {cams.length > 0 && <>
          <h3>Webcams ({cams.length})</h3>
          <p>Only cameras that show a beach with waves breaking on it. Each camera belongs to its owner and plays through the owner&apos;s own player, or opens on the owner&apos;s page; Nor’easter only points to it. Owners: {camProviders.join(", ")}.</p>
        </>}
      </Fold>

      <Fold title="Source">
        <p>MIT licensed. Python workers fetch and reduce the model grids to small JSON; the site is a static Next.js app that only reads those files.</p>
      </Fold>
    </main>
  );
}
