# Private ski log and Crew competition

Use `/crew/profile` to create a private account with a username and password. No invitation is required. My feed and `/crew/log` also lead to setup. Share sign-up link on Profile shares only the site origin and `/crew/profile`, with no personal data, invitation or group access. Existing invited members retain their Crew pages and can use the same recorder. All views reuse the app’s typography, catalog, and unit preferences.

## Access

The identity bridge verifies the private Blob session on every request. Personal accounts receive a separate subject prefix and a private projection of their own scores. They cannot read the league, use its sharing controls, or post reports. Profile saves and uploads compare both the active account and the expected enrollment. The server validates scores and permissions again. Each edit checks the previous profile revision so that two tabs cannot silently overwrite each other. Keep both `crew` and `crew_league` out of exposed schemas.

The league migration backfills invited accounts. The personal ski log migration restricts the join trigger to invited slots. Membership does not make historical data public. Existing private profiles stay private. Invited members choose their visibility during profile setup. Turning off the leaderboard removes public results, titles, badges and crowns without changing personal totals. Only explicitly shared, eligible activities can score. A block works in both directions. Only the verified personal invitation holder can set the season stakes. Account export includes the stakes authored by the member. Deleting the identity cascades through the new tables.

## Recording and recovery

Start requires a signed-in profile, a secure browser context, private device storage and location permission. Choose Ski, Snowboard or Touring. The browser requests a wake lock if available. Locking the screen, changing apps, or leaving the recorder interrupts capture. Resume starts a separate section. Discard requires confirmation.

Each accepted fix checkpoints a bounded chunk into IndexedDB. A per-enrollment key is retrieved over the authenticated draft endpoint and stays in memory. The draft can be reopened on the same browser after signing back into that profile. An exclusive lock, when available, and transactional revisions protect against concurrent tabs. Clearing site data or losing browser storage can remove an unsaved outing. A new device can see confirmed scores, but cannot resume a local draft.

Finish seals the draft before upload. A missing response leaves the draft available for retry with the same identity. A confirmed save clears the local copy. A second upload with conflicting derived segments fails. Empty, noisy and interrupted traces can fail to qualify. Use a GPS watch or native recorder and import GPX for screen-off outings.

## Scoring

Day means an Eastern calendar day, week starts Monday and the shared ski/surf season begins July 1. Summer surf counts toward the next winter. Positive ties receive the same competition rank. Empty results have no rank. Days and climb days count distinct qualifying dates. Badges are derived from the earliest qualifying date across seasons. A callsign is equipped by ID and only appears to others if shared scores independently qualify. Crowns are recalculated for the current season. The hub and reports refresh each minute while visible. The database and the display both enforce the six-hour report cutoff.

The file importer accepts a single Eastern day of timestamped GPX tracks, at most 12 hours, 43,200 samples, 250 tracks and 500 derived segments. The file limit is 10 MB and the serialized numeric request limit is 3 MiB. The browser discards file names, notes and unrelated metadata. The server processes the coordinates in memory, persisting activity summaries and segment facts only. Matching sport and start/end timestamps identify retries. Overlaps with other validated imports are rejected under the member transaction lock.

Only the owner can review the individual segments behind a saved score. Run details include duration, vertical, distance and validated speed where available. A missing peak elevation on an older log stays unknown. The log shows ski and snowboard results separately from human-powered climbing. Save timestamps, speed and distances in UTC and metric units. Presentation uses the member’s units.

Downhill speed is a conservative estimate of at least five seconds of sustained motion on a descent. The checks include displacement, point spacing, fix quality where supplied, altitude, acceleration and outliers. A device-reported peak cannot substitute for a validated segment. Touring requires human-power confirmation and checks for lift-like motion. Surf rides are estimates from sustained motion between slower intervals. These checks cannot certify provenance or detect every mislabeled activity. This phase does not record in the background or add live location.

## Verification

Run the normal lint, typecheck, test and production build. The integration suite uses the isolated test dependencies described in the [database guide](../../supabase/README.md). It runs without internet or application credentials. Run both suites in the repository root with the same test dependency directory.

```sh
node supabase/tests/run.mjs "$test_deps"
npm install --prefix "$test_deps" --ignore-scripts --no-audit --no-fund fake-indexeddb@6.2.4
node lib/crew/run-postgis.mjs "$test_deps" "$test_deps"
```

Apply all pending migrations in order before deploying the matching web client and server. Existing sessions may need a page reload to obtain the new account guard. Check private Blob access, restricted gateway credentials and signup limits in the target environment. The in-process burst limit applies per instance. Review shared edge rate limits before broad distribution. Rolling the web app back to an invitation-only version would strand personal sign-ins until a compatible build returns. Preserve all stored data.
