# Wave profile method

The drawer is an indicative 2D profile, not a phase-resolved simulation or a
prediction of the lip of a particular wave.

Previously `WaveAvatar.tsx` used `hollowness(tpS, wind)` and the expression
`0.2 + 0.55 * period + w` to choose between Mushy, Soft, Clean and Hollow.
That ignored the breaker's bottom slope and wind speed. Foam was six circles
at fixed offsets, rather than a surface attached to the wave.

The current implementation separates the forecast from its illustration:

- `hourlySeries` carries `result.nearshore` through to the selected hour.
- `lib/waveProfile.ts` uses the model's breaker classification for the profile.
  Wind changes illustrative surface texture, never the breaker classification.
- Wave and person share a vertical scale. The drawn crest-to-trough height is
  the forecast height, and the full person silhouette is 1.75 m. Large waves
  shrink the person proportionally; flat or missing conditions do not become
  a minimum-height breaking wave.
- Connected, clipped foam follows spilling and plunging faces. Its subtle
  texture animation is illustrative, not a resolved particle trajectory or
  wave-arrival forecast. Reduced-motion preferences disable it.
- Labels use the same approximate half-foot rounding as the forecast. The
  accessible description states that horizontal distance is compressed and
  the shape is indicative.
- Missing slope/classification produces “Shape uncertain,” with no invented
  barrel or breaking foam. Missing height is distinct from flat conditions.

At the time of this change, `data/bathymetry.json` has a The Wall slope entry
but no `wells-me` or `rye-rocks-nh` entries. Wells therefore cannot receive a
supported breaker classification from that file. Its previous “Mushy” label
was the period-and-wind illustration heuristic, not an observed breaker.

The existing nearshore classification is itself an estimate from bulk waves
and fitted bottom slope. The bundled bathymetry method says: “3 parallel
transects along facing_deg from the shoreline, slope fitted over the 1-8 m
depth band.” This cannot specify individual lip geometry, time-varying bars,
or a barrel at an exact position. The renderer does not alter forecast heights,
quality scores, tide handling or the existing nearshore equations.

## Recommendation for higher physical fidelity

First fill and validate the local bathymetry, tide-dependent breaking depth,
and spot-specific observations. Then assess a calibrated nearshore model.
SWAN's documentation describes simulation of wave spectra; FUNWAVE-TVD is a
phase-resolving Boussinesq model for nearshore processes. Neither description
alone validates a photorealistic breaking-lip illustration for this app.

- [SWAN purpose and motivation](https://swanmodel.sourceforge.io/online_doc/swantech/node3.html)
- [USACE FUNWAVE overview](https://cirp.usace.army.mil/products/funwave.php)

Regression tests check height ratios, crest-to-trough gauge alignment, flat
and invalid inputs, unknown wind/slope, no wind-induced change of breaker
type, separate surging/plunging profiles, and selected-hour model propagation.
