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
        <p>The buoys and the tides are live: observations refresh every few minutes, and where a buoy shows the model running high or low, the forecast is nudged towards it for the next day or two. Nothing is sold or tracked, and the code and every spot definition are open. <Link href="/">Back to the map</Link>.</p>
      </section>

      <Fold title="Data" open>
        <ul>
          <li><strong>Swell</strong>: NOAA GFS-Wave (WAVEWATCH III), North Atlantic 1/6° grid, three swell partitions plus wind sea, hourly to 120 h then every 3 h to 168 h, four runs a day.</li>
          <li><strong>Spot wave height</strong>: the 50/50 average of the GFS-Wave and ECMWF WAM 9 km total wave height at each spot&apos;s offshore point, ECMWF via <a href="https://open-meteo.com/">Open-Meteo</a>. Periods, directions and the swell split stay GFS-Wave, and so does the map. An hour without an ECMWF value is GFS-Wave only.</li>
          <li><strong>Wind</strong>: NOAA HRRR 10 m wind and gusts, 3 km, hourly to 48 h. Beyond 48 h the coarser GFS wind carried in the wave files is used.</li>
          <li><strong>Buoys</strong>: live observations from 36 stations, re-read every 5 minutes: NOAA NDBC realtime, Scripps CDIP and NERACOOS, including the swell / wind-sea split where the buoy reports it.</li>
          <li><strong>Offshore spread</strong>: NOAA GEFS-Wave, the ensemble version of GFS-Wave, every 6 h to 240 h at each spot&apos;s offshore point. Only the spread between its members is used; its mean runs high and is not shown.</li>
          <li><strong>Nearshore waves and rip currents</strong>: the National Weather Service&apos;s nearshore wave model (NWPS), run by the Boston and Gray, Maine offices, hourly to 144 h: wave height and period at the 5 m depth contour off each beach (20 m where there is no 5 m point), and the rip-current probability at 5 m. A few breaks inside Narragansett and Buzzards Bays have no NWPS point.</li>
          <li><strong>Tides</strong>: NOAA CO-OPS predictions and observed water level for 15 stations.</li>
          <li><strong>Bathymetry</strong>: NOAA Coastal Relief Model (Northeast, 3 arc-second) transects at each spot.</li>
          <li><strong>Snow</strong>: {SNOW_CREDITS.nbm} {SNOW_CREDITS.gfs} Snow on the ground and the past 7 days of snowfall on the mountain pages come from the NOAA and ECCC analyses credited under <Link href="#sources">All sources</Link>.</li>
        </ul>
      </Fold>

      <Fold title="The score">
        <p>Each spot gets a 0–100 score per forecast hour. It is a product of gates rather than a weighted sum: a flat ocean or a blown-out wind zeroes it no matter how good everything else is.</p>
        <ol>
          <li><strong>Swell reach</strong>. Every swell train is checked against the spot&apos;s exposure window and ideal direction, then attenuated by land shadows (Block Island, Long Island, Martha&apos;s Vineyard, Nantucket, Cape Cod, Cape Ann) that were ray-cast from a land mask. Energy that survives is summed into a usable height.</li>
          <li><strong>Buoy correction</strong>. Each buoy&apos;s recent observed wave height, divided by the height this site forecast at that buoy, gives a multiplier (kept within 0.6–1.6). It applies at full strength for the first 12 hours of a run and fades linearly to nothing at 48 hours: a flat correction was found to make forecasts beyond 12 hours worse. It is switched on per buoy, only where a held-out test on past forecasts of the same kind of heights (blended with ECMWF, or GFS-Wave alone) shows it cuts the error, and it corrects only heights of that kind, only while that buoy has reported within the last day and the correction belongs to the run being shown. Each spot uses the first buoy listed for its stretch of coast, or the next listed one only when that buoy has stopped reporting (or has no correction on file); if that buoy&apos;s test fails, the spot gets no correction. Periods and directions are never corrected. It was tested on one autumn period; winter storms are untested.</li>
          <li><strong>Breaking</strong>. Period-dependent transfers are weighted by each partition’s usable variance to estimate breaking height (Komar &amp; Gaughan 1972). The bottom slope from the Coastal Relief Model gives the Iribarren number, which says whether the wave spills, plunges or surges. Face heights shown are this breaking height; treat them as a physics-based estimate, not a report from the beach.</li>
          <li><strong>Wind</strong>. HRRR wind is split into offshore, cross-shore and onshore components against the spot&apos;s offshore bearing.</li>
          <li><strong>Tide</strong>. The predicted height is placed within the surrounding low–high swing (low / mid / high thirds) and matched to the spot&apos;s preference.</li>
        </ol>
        <p>The score is shown as one of three words: <strong>Good</strong> (score 60 and above), <strong>Fair</strong> (30–59) and <strong>Poor</strong> (below 30). Good needs size, period, wind and tide all in their ideal zones at once.</p>
      </Fold>

      <Fold title="The break report">
        <p>Tap a break to open its report: one hour at that break, an hour-by-hour chart with a tab for each day, and the week. The report reads the same forecast and score as the pins and runs no model of its own. GEFS-Wave and NWPS appear in it, but they do not change the face height or the score.</p>
        <ul>
          <li><strong>Models</strong>: when the GFS-Wave and ECMWF heights give different rounded face heights, the range between them appears beside the face height, such as Models 3–4 ft. The whisker on each bar of the hour-by-hour chart shows the same range for that hour.</li>
          <li><strong>Conditions &amp; model agreement</strong>: open this section under the face height for the score, the verdict, the buoy correction and the ± offshore spread. The ± is the GEFS-Wave spread in offshore wave height at the spot&apos;s offshore point for that hour. It describes the open ocean, not the faces at the break.</li>
          <li><strong>Why it scores</strong>: open this section for each part of the score (size, period, direction, wind and tide) rated Ideal, Works, Marginal or Against it.</li>
          <li><strong>This week</strong>: each day&apos;s best-scoring hour between sunrise and sunset at the break.</li>
          <li><strong>In the water</strong>: the NWPS rip-current probability (Low under 35%, Moderate 35–69%, High 70% and above), the breaker type from the Breaking waves step above, the latest buoy water temperature, and the NWPS wave height near the beach.</li>
          <li><strong>Sources</strong>: the last line names the models, buoy correction and tide station behind the hour shown.</li>
        </ul>
      </Fold>

      <Fold title="Map and time">
        <p>Pins, radar and the break report follow the selected hour, and tapping an hour on the report&apos;s chart moves the map to it. Daily cards show each day’s best window, and buoy spectra are explicitly labeled latest observed. The regional animated field uses the nearest three-hour primary swell step; its time and the wind source appear in the map’s data disclosure.</p>
        <p>The dashed boundary marks detailed bathymetry coverage for the MA–NH–southern Maine map. Waves use a metric eikonal approximation with linear shoaling, empirical friction and a depth cap. This field is illustrative and independent of the empirical spot face-height calculation. Neither is validated against local surf observations. Refraction around complex headlands is not a full spectral diffraction solution.</p>
        <p>The optional surrogate identifies whether its training targets came from the physics teacher or SWAN. A teacher-trained checkpoint is an approximation of that teacher, not independent validation. Old geometry and checkpoints without matching provenance are rejected.</p>
      </Fold>

      <Fold title="What this is not">
        <p>No human forecasters correct the numbers, and the webcams on the map are there to look at; they do not feed the score. Commercial services fold both into their ratings. Spot facing angles, exposure windows and shadows here were checked against a 1 km land mask and OpenStreetMap; size, wind and tide preferences are hand-entered surf knowledge and will be wrong in places. If you know a spot, fix its entry in <code>data/spots.json</code>.</p>
      </Fold>

      <Fold title="All sources" id="sources">
        <p>Everything on the map, with the credit each source asks for.</p>
        <ul>
          <li><strong>Waves and wind</strong>: NOAA NCEP GFS-Wave (WAVEWATCH III), NOAA NCEP GEFS-Wave, NOAA HRRR, NOAA GFS.</li>
          <li><strong>Nearshore waves and rip currents</strong>: NOAA National Weather Service Nearshore Wave Prediction System (NWPS), Boston and Gray, Maine forecast offices.</li>
          <li><strong>ECMWF wave model</strong>: ECMWF WAM 9 km. Weather data by <a href="https://open-meteo.com/">Open-Meteo.com</a> (free non-commercial API), licensed <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>. Modified: blended 50/50 with NOAA GFS-Wave for the spot wave heights; the map stays GFS-Wave.</li>
          <li><strong>Buoys</strong>: NOAA National Data Buoy Center; Coastal Data Information Program (CDIP), Scripps Institution of Oceanography; NERACOOS (Northeastern Regional Association of Coastal Ocean Observing Systems).</li>
          <li><strong>Tides</strong>: NOAA CO-OPS.</li>
          <li><strong>Radar</strong>: NOAA MRMS; east of 60° W, Environment and Climate Change Canada&apos;s radar composite (MSC GeoMet). Beyond the reach of every radar (the open ocean), NOAA&apos;s RAP model&apos;s simulated radar, matched each frame to what the radar sees where both overlap: an estimate, not an observation.</li>
          <li><strong>Radar in 3D</strong>: NOAA MRMS&apos;s 3D reflectivity mosaic (28 altitudes, 0.5–19 km): each storm&apos;s echo top (where the echo falls below 18 dBZ in rain, 11 dBZ in snow and sleet), coloured by MRMS&apos;s surface precipitation type and NOAA HRRR&apos;s, drawn to scale with the hills (both exaggerated the same amount).</li>
          <li><strong>Temperature and wind</strong>: NOAA HRRR (3 km) for the next two days, blended into NOAA GFS (0.25°) beyond HRRR&apos;s grid and out to five days; 2 m temperature and 10 m wind.</li>
          <li><strong>Ocean depth</strong>: NOAA ETOPO1 offshore and NOAA NCEI ETOPO 2022 under the Depth layer; NOAA NCEI Coastal Relief Model near shore.</li>
          <li><strong>Ski area illustrations</strong> use mapped runs and lifts from <a href="https://openskimap.org/">OpenSkiMap</a> and <a href="https://www.openstreetmap.org/copyright">© OpenStreetMap contributors</a> (ODbL). Resort maps and trail lists inform selected highlights. The sketches exaggerate relief and do not show current trail openings.</li>
          <li><strong>Land relief</strong>: Terrain Tiles on AWS Open Data (Mapzen): United States 3DEP and global GMTED2010 and SRTM terrain data courtesy of the U.S. Geological Survey; global ETOPO1 terrain data, U.S. National Oceanic and Atmospheric Administration; Canada terrain data contains information licensed under the Open Government Licence – Canada. Natural Earth.</li>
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
