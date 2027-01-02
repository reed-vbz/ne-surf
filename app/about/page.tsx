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
          <li><strong>Spot wave height</strong>: the 50/50 average of the GFS-Wave and ECMWF WAM 9 km total wave height at each spot&apos;s offshore point, ECMWF via <a href="https://open-meteo.com/">Open-Meteo</a>. Periods, directions and the swell split stay GFS-Wave, and so does the map. An hour without an ECMWF value is GFS-Wave only.</li>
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

      <Fold title="Using the map" id="map">
        <p>The surf, snow and weather maps share one layout. Switch between them at the top of the map, select the search button to find a break, mountain or state, and select <strong>Feed</strong> to go back. The panel under the map shows the selected place’s readings and the timeline.</p>
        <ul>
          <li><strong>Expand</strong> shows the panel with the place’s readings and nearby places.</li>
          <li><strong>Focus</strong> shrinks the panel to give the map more room. On a phone, drag the place bar down for Focus and up to expand it again.</li>
          <li><strong>Profile</strong> adds a cross section to the panel. Drag along it to read the value at each point. On the surf map it shows seafloor depth from the shore out to sea, averaged from three NOAA Coastal Relief Model sections; it is not for navigation. On the snow map it runs from base to summit through the mid station, with the estimated new snow at each elevation. Select <strong>Ski trails</strong> to follow one of the mountain’s mapped trails instead. On the weather map, select <strong>Radar</strong> first: the profile shows the estimated height of the radar echo tops from west to east through the place, from a radar scan with echo-top data. When the timeline shows a different scan, select <strong>3D scan</strong> to jump to it.</li>
        </ul>
        <p>Above the panel, choose what the map shows: <strong>Swell</strong> or <strong>Seafloor</strong> for surf, <strong>New snow</strong> or <strong>Terrain</strong> for snow, and <strong>Wind</strong> or <strong>Radar</strong> for weather. <strong>3D</strong> tilts the terrain; turn it with the arrows beside the compass, with two fingers or with a right-click drag. A few outlying ski areas stay in 2D. Tap the map to read the value at that point, such as the depth, the elevation and slope, or the radar return. The layers button turns layers such as wind, radar, webcams and ski trails on and off, and opens Storm Mode.</p>
        <p>Search filters places by type, such as Offshore or Glassy breaks and Ski areas, Peaks or Backcountry for mountains. Backcountry places link to a local guide; the forecast covers the area only, so check access, closures and avalanche conditions before a trip. <strong>Compare</strong> lists nearby places of the same kind with their readings. The webcam button opens the place’s own cameras. When it has none, it offers a camera within 40 km, labeled <strong>Nearby</strong>.</p>
        <p>To choose how each map opens on this device, open map settings from the map, or <strong>Settings</strong> in the feed. Pick 2D or 3D and Expand, Focus or Profile for each map. Turn on <strong>Remember last view</strong> to reopen each map with the layout and tilt you last used. The place and the time still follow the feed. <strong>Reset map defaults</strong> returns every map to Expand in 2D and turns off Remember last view.</p>
      </Fold>

      <Fold title="Map and time">
        <p>The map, 3D view and Storm Mode share a seven-day clock. It steps hourly for three days, every three hours through day five and every six hours after that. The source panel identifies the model run. Radar, buoys and mountain reports show their own observation times.</p>
        <p>For snow, Day follows local midnight. The first day may start later if the run begins partway through it. The 24 hr window starts at your selected time. The seven-day total spans 168 hours from the timeline start. A peak rate describes the interval shown, even when the model provides a single total for several hours.</p>
        <p>On Surf, tap a day to see the hour behind its height and energy. We estimate energy in kJ for one metre of wave crest over ten seconds, accounting for the break’s exposure. The 3D view illustrates how the leading swell bends over the seabed. It cannot predict the path or height of an individual breaking wave.</p>
      </Fold>

      <Fold title="What this is not">
        <p>No human forecasters correct the numbers, and the webcams on the map are there to look at; they do not feed the score. Commercial services fold both into their ratings. Spot facing angles, exposure windows and shadows here were checked against a 1 km land mask and OpenStreetMap; size, wind and tide preferences are hand-entered surf knowledge and will be wrong in places. If you know a spot, fix its entry in <code>data/spots.json</code>.</p>
      </Fold>

      <Fold title="All sources" id="sources">
        <p>Everything on the map, with the credit each source asks for.</p>
        <ul>
          <li><strong>Waves and wind</strong>: NOAA NCEP GFS-Wave (WAVEWATCH III), NOAA HRRR, NOAA GFS.</li>
          <li><strong>ECMWF wave model</strong>: ECMWF WAM 9 km. Weather data by <a href="https://open-meteo.com/">Open-Meteo.com</a> (free non-commercial API), licensed <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>. Modified: blended 50/50 with NOAA GFS-Wave for the spot wave heights; the map stays GFS-Wave.</li>
          <li><strong>Buoys</strong>: NOAA National Data Buoy Center; Coastal Data Information Program (CDIP), Scripps Institution of Oceanography; NERACOOS (Northeastern Regional Association of Coastal Ocean Observing Systems).</li>
          <li><strong>Tides</strong>: NOAA CO-OPS.</li>
          <li><strong>Radar</strong>: NOAA MRMS; east of 60° W, Environment and Climate Change Canada&apos;s radar composite (MSC GeoMet). Beyond the reach of every radar (the open ocean), NOAA&apos;s RAP model&apos;s simulated radar, matched each frame to what the radar sees where both overlap: an estimate, not an observation.</li>
          <li><strong>Radar in 3D</strong>: NOAA MRMS&apos;s 3D reflectivity mosaic (28 altitudes, 0.5–19 km): each storm&apos;s echo top (where the echo falls below 18 dBZ in rain, 11 dBZ in snow and sleet), coloured by MRMS&apos;s surface precipitation type and NOAA HRRR&apos;s, drawn to scale with the hills (both exaggerated the same amount).</li>
          <li><strong>Temperature and wind</strong>: NOAA HRRR (3 km) for the next two days, blended into NOAA GFS (0.25°) beyond HRRR&apos;s grid and out to five days; 2 m temperature and 10 m wind.</li>
          <li><strong>Ocean depth</strong>: NOAA ETOPO1 offshore and NOAA NCEI ETOPO 2022 under the Depth layer; NOAA NCEI Coastal Relief Model near shore.</li>
          <li><strong>Ski area illustrations</strong> use mapped runs and lifts from <a href="https://openskimap.org/">OpenSkiMap</a> and <a href="https://www.openstreetmap.org/copyright">© OpenStreetMap contributors</a> (ODbL). Resort maps and trail lists inform selected highlights. The sketches exaggerate relief and do not show current trail openings.</li>
          <li><strong>Land relief.</strong> Local 3D terrain uses NH GRANIT bare-earth elevation data where available. Other terrain uses Terrain Tiles on AWS Open Data (Mapzen): United States 3DEP and global GMTED2010 and SRTM terrain data courtesy of the U.S. Geological Survey; global ETOPO1 terrain data, U.S. National Oceanic and Atmospheric Administration; Canada terrain data contains information licensed under the Open Government Licence – Canada. Natural Earth.</li>
          <li id="alpine">
            <strong>Alpine, Aerial and Contour.</strong> Terrain is sampled from{" "}
            <a href="https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer">USGS 3DEP</a>,{" "}
            <a href="https://datacube.services.geo.ca/en/viewer/elevation/index.html">Natural Resources Canada, HRDEM Mosaic</a>,{" "}
            <a href="https://open.canada.ca/data/dataset/18752265-bda3-498c-a4ba-9dfe68cb98da">CanElevation MRDEM‑30</a>{" "}
            and <a href="https://registry.opendata.aws/terrain-tiles/">Mapzen Terrain Tiles</a>.
            Contains information licensed under the{" "}
            <a href="https://open.canada.ca/en/open-government-licence-canada">Open Government Licence – Canada</a>.
            Aerial imagery
            is clipped, resampled and color adjusted from the{" "}
            <a href="https://imagery.nationalmap.gov/arcgis/rest/services/USGSNAIPImagery/ImageServer">USDA NAIP archive via USGS</a>,{" "}
            <a href="https://www.donneesquebec.ca/recherche/fr/dataset/imagerie-orthorectifiee-du-quebec">Gouvernement du Québec, MRNF</a>{" "}
            and the <a href="https://registry.opendata.aws/esa-worldcover-vito-composites/">ESA WorldCover project 2021</a>.
            Contains modified Copernicus Sentinel data (2021) processed by the ESA WorldCover consortium.
            Québec and WorldCover imagery are used under{" "}
            <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>.
            Regional terrain also uses <a href="https://registry.opendata.aws/terrain-tiles/">Mapzen Terrain Tiles</a>{" "}
            accessed December 30, 2026. Forest heights and clearings use a resampled model from{" "}
            <a href="https://registry.opendata.aws/dataforgood-fb-forestsv2/">Meta and World Resources Institute (WRI), 2026,
            Version 2 High Resolution Canopy Height Maps</a> (CHMv2, accessed December 30, 2026,{" "}
            <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>). Source imagery for CHM © 2016 Vantor.
            The model estimates canopy height. Forest and water masks also use resampled{" "}
            <a href="https://doi.org/10.5281/zenodo.7254221">Zanaga et al., ESA WorldCover 10 m 2021 v200</a>{" "}
            (CC BY 4.0). © ESA WorldCover project 2021 / Contains modified Copernicus Sentinel data (2021)
            processed by ESA WorldCover consortium. Building footprints and nearby road centerlines use{" "}
            <a href="https://openfreemap.org/">OpenFreeMap</a>, © <a href="https://openmaptiles.org/">OpenMapTiles</a>.
            Piste footprints, glade designations and aerial lift routes use{" "}
            <a href="https://openskimap.org/">OpenSkiMap</a> and ©{" "}
            <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a> (ODbL 1.0).
            The Alpine feed shows rendered winter views. Named ski buildings and nearby surface parking
            use OpenStreetMap outlines retrieved December 31, 2026. Coverage varies. A mapped parking
            area does not establish resort ownership, permission to park, fees or current availability.
            Individual trees, uncharted trail edges, winter coloring, building heights and finishes, road widths, lift supports,
            carriers and lift motion are illustrative.
            Check the resort for current conditions and lift status. The daylight control approximates{" "}
            <a href="https://gml.noaa.gov/grad/solcalc/solareqns.PDF">solar position</a>.
            Snowfall numbers come from the selected forecast period, independently of the archived imagery.
          </li>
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
