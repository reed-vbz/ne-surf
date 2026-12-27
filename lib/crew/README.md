# Crew competition

The four Crew pages live under /crew. They reuse the forecast shell, the account and photo editors, the navigation patterns, the catalog and the device's shared unit choice. The parent app needs no new styles, dependencies or configuration.

## Access

The existing identity bridge reads a private Blob session on every request. Only the three static POST endpoints (profiles, leaderboards and conditions) dispatch competition commands. The legacy operation allowlist cannot dispatch internal league commands. The database gateway, service credentials and session rules are unchanged. Keep both crew and crew_league out of exposed schemas.

The migration backfills one membership per existing identity and joins new identities in a trigger. Membership does not make historical data public. Existing private profiles stay private. New members choose their visibility during profile setup. Turning off the leaderboard removes public results, titles, badges and crowns without changing personal totals. Only explicitly shared, eligible activities can score. A block works in both directions. Only the verified personal invitation holder can set the season stakes. Account export includes the stakes authored by the member. Deleting the identity cascades through the new tables.

## Scoring

Day means an Eastern calendar day, week starts Monday and the shared ski/surf season begins July 1. Summer surf counts toward the next winter. Positive ties receive the same competition rank. Empty results have no rank. Days and climb days count distinct qualifying dates. Badges are derived from the earliest qualifying date across seasons. A callsign is equipped by ID and only appears to others if shared scores independently qualify. Crowns are recalculated for the current season. The hub and reports refresh each minute while visible. The database and the display both enforce the six-hour report cutoff.

The file importer accepts a single Eastern day of timestamped GPX tracks, at most 12 hours, 43,200 samples, 250 tracks and 500 derived segments. The file limit is 10 MB and the serialized numeric request limit is 3 MiB. The browser discards file names, notes and unrelated metadata. The server processes the coordinates in memory, persisting activity summaries and segment facts only. Matching sport and start/end timestamps identify retries. Overlaps with other validated imports are rejected under the member transaction lock.

Downhill speed is a conservative estimate of at least five seconds of sustained motion on a descent. The checks include displacement, point spacing, fix quality where supplied, altitude, acceleration and outliers. A device-reported peak cannot substitute for a validated segment. Touring requires human-power confirmation and checks for lift-like motion. Surf rides are estimates from sustained motion between slower intervals. These checks cannot certify provenance or detect every mislabeled activity. This phase does not record in the background or add live location.

## Verification

Run the normal lint, typecheck, test and production build. The integration suite uses the isolated test dependencies described in the [database guide](../../supabase/README.md). It runs without internet or application credentials. Run both suites in the repository root with the same test dependency directory.

```sh
node supabase/tests/run.mjs "$test_deps"
node lib/crew/run-postgis.mjs "$test_deps"
```

Apply the migration before serving the new routes. The previous handlers continue to work against the migrated database. Do not roll back user data during a web rollback.
