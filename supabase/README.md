# Nor’easter Crew

The server-only data layer also supports the Crew pages under `/crew`: the hub, standings, mountain reports and profile. [The Crew competition guide](../lib/crew/README.md) covers the shared league, scoring and GPX import. The existing account handler, login cookies, forecast screens, app shell and package manifests are unchanged. My feed links signed-in members to the editor. Creating an account opens setup, and enrollment occurs on the first explicit profile save. Enrollment also joins the member to the shared league, but the profile stays private until the member shares it. Device recording, GPS object storage and background analytics remain outside this release.

## Profiles and personal signup

The same-origin POST to `/api/crew/invitation` translates only the owner's existing short invitation alias. It checks a fixed-length derived code, limits bursts per instance, and accepts no password, account name or slot. It has no member access and never contacts Supabase. The client keeps the returned invitation in memory just for registration. The original account route still checks availability and enforces single use. Signed invitations and the pre-existing friend alias continue to work. Never include an invitation or secret in a URL, log, screenshot or commit.

Profiles default to private. The original image stays on the device. The optional `avatar_rgb` field is an opaque, top-to-bottom, 192 × 192 RGB thumbnail (8 bits per channel in R,G,B order, standard base64, exactly 147456 characters). Omit it to keep the saved photo or set it to null to remove it. A photo follows profile visibility, blocking, account export and cascading deletion. No public object URLs or file metadata are required.

## Current Nor’easter connection

[The dedicated Supabase project](https://supabase.com/dashboard/project/tpgwadtdosyukxakhjkg) is named `noreaster-crew`. It belongs to the **Nor’easter** Free organization in US East (N. Virginia). Only the owner's administrative login is shared with other organizations. Supabase's account-level Free quota still applies. The project has its own database, credentials and permissions. New Supabase Auth signups and anonymous users are disabled. The only exposed Data API schema is `crew_api`, with a single restricted RPC.

`lib/crew/project.mjs` pins the server, local tools and hosted tests to this project. A different host, path, token project reference, issuer or role is rejected before sending any request. Never link these scripts to another app's database or import that app's settings.

On the configured Mac, run the following from this checkout to verify the hosted connection.

```sh
node supabase/crew.mjs verify
```

This opt-in test uses the actual account and Crew handlers, isolated in-memory Blob storage, fresh test invitations and the real HTTPS database gateway. It exercises the full operation set, then deletes the synthetic members using their own sessions. No live invitation is consumed. A forced interruption may prevent cleanup. Investigate any residual test data before further runs. Never truncate a shared database.

To use the connection with a local Next.js server, run `node supabase/crew.mjs dev` from a fresh shell with Nor’easter's existing development account configuration. This launches only Next.js on loopback. The default forecast launcher and all Vercel environments stay unchanged. Account actions still require the existing Blob store and account secret. This launcher reads only the gateway and publishable entries from macOS Keychain. The operator signing key and database password stay out of application configuration.

## Credential renewal

The restricted token expires after 90 days. The launcher warns during the final 14 days. Test renewal ahead of time with `node supabase/renew-gateway.mjs --check`. This verifies a two-minute token with a read-only request against an unenrolled random subject and saves nothing. When renewal is due, the operator can run `node supabase/renew-gateway.mjs --save` to issue, verify and store a new local token. Then rerun `node supabase/crew.mjs verify`. New processes pick up the new token. Previously issued tokens keep their expiry. The command changes neither project signing keys nor deployment settings. Updating a production environment is a separate release operation.

The operator uses the dedicated imported ES256 key in Keychain. Keep it private. The verification key must remain trusted in [Supabase signing keys](https://supabase.com/docs/guides/auth/signing-keys). No project administrator, service-role or signing credential belongs in any app runtime. Never place tokens in shell history, output, source or unencrypted files.

## Provisioning reference

1. Use a clean PostgreSQL 15+ database with PostGIS available. The migration principal must be able to create schemas, create and grant roles, switch to those roles, grant usage on the extension schema, and enable PostGIS if it is absent. Use a dedicated project for each environment. These migrations create cluster roles and intentionally fail on name collisions.
2. Apply the SQL files in `supabase/migrations` in ascending filename order, once, as that principal. Each file is transactional. The third migration enables the RPC. The fourth fixes all function search paths and completes foreign key indexing. The fifth splits overlapping policies by operation in one transaction. The sixth adds the bounded thumbnail to the profile and keeps its update in the profile transaction. The seventh adds the shared league in a private `crew_league` schema and joins every existing and new member to it. It also adds GPX import results and mountain check-in fields. If PostGIS already exists, its schema is discovered at migration time.
3. The supplied server route uses PostgREST over HTTPS. Add only `crew_api` to the [exposed schemas](https://supabase.com/docs/guides/api/using-custom-schemas) for these features. Keep `crew` and `crew_league` private. Preserve the migration grants. Do not grant the schema or function to browser roles. Refresh the PostgREST schema cache after applying DDL.
4. Issue an expiring, server-held token whose PostgreSQL role claim is exactly `ne_crew_gateway`. The [PostgREST authenticator](https://docs.postgrest.org/en/stable/references/auth.html) must be able to switch to that role. The migration grants that membership when the standard `authenticator` role exists. On hosted Supabase use a [trusted JWT signing setup](https://supabase.com/docs/guides/auth/jwts), such as a project-imported signing key, and provision the signed token outside the app. Keep the signing key outside the app and rotate the token before expiration. The server checks the project, issuer, URL, role and expiry before transmission. PostgREST verifies the signature. This token can submit an account binding and must remain private.
5. Set the following variables only in the server environment. Use the same existing Blob store and account secret as the account route in that environment. A missing or expired gateway configuration returns 503 for authenticated requests. There is no anonymous or admin fallback.

| Variable | What to supply |
| --- | --- |
| `NOREAST_CREW_REST_URL` | The pinned HTTPS endpoint `https://tpgwadtdosyukxakhjkg.supabase.co/rest/v1`. The server appends `/rpc/request`. |
| `NOREAST_CREW_GATEWAY_JWT` | The signed gateway token above with a numeric `exp`. Never use an admin, service-role, or user token. |
| `NOREAST_CREW_PUBLISHABLE_KEY` | The dedicated project's `sb_publishable_…` API key is required. |
| `NOREAST_ACCOUNT_SECRET` | Existing Nor’easter account secret. Keep it unchanged. |
| `BLOB_READ_WRITE_TOKEN` | Existing private Vercel Blob credential. The Crew handler calls only uncached `get`. |
| `VERCEL_ENV` | Existing platform variable. Only `production` uses the production cookie and path. |

No `NEXT_PUBLIC_` client variables, database administrator password, Supabase Auth account, or project JWT signing secret are needed by this route. A separate `postgresDatabase(pool)` adapter accepts a parameterized query executor for a future direct PostgreSQL integration. It requires a login limited to gateway access and actual pool wiring. Setting `DATABASE_URL` alone does not switch transports.

## Identity and access

Each same-origin member-data POST to `/api/crew/[operation]`, `/api/crew/profiles`, `/api/crew/leaderboards` or `/api/crew/conditions` rechecks the existing HttpOnly cookie against the private member Blob. The token, name, password data, invite, favorites and account salt never go to PostgreSQL. A domain-separated HMAC of the account namespace, invite slot and registration salt provides the account binding. Session rotation preserves that binding. Reusing a registration slot with a new salt creates a different binding. Before changing the account secret, salt model, cookie format or namespace, plan a verified binding migration. Blind rotation could strand existing Crew data.

Only `enroll` creates a UUID. Other calls require enrollment. Each gateway request executes one SQL statement. The no-login `ne_crew_gateway` role can execute the single RPC and cannot select member tables. Its definer is `ne_crew_runtime`, a non-owner role with no RLS bypass. It binds the verified subject and resolved UUID with [transaction-local settings](https://www.postgresql.org/docs/current/functions-admin.html), clears them after the command, and uses [forced row-level security](https://www.postgresql.org/docs/current/ddl-rowsecurity.html). No connection-level identity is reused. The separate `ne_crew_guard` role can look up only the social graph, public catalog aliases, league membership and privacy flags. The `ne_crew_judge` role owns the routines that record validated GPX import results and leaderboard choices for the acting member. It cannot read track chunks, photos or reports. Never grant runtime, guard or judge role membership to the app, an end user or a PostgREST login.

The API accepts only the strict operation contracts in `lib/crew/contracts.ts`. The body limit is 256 KiB. Requests to `/api/crew/leaderboards`, which carry GPX imports, can send up to 3 MiB. Use an empty JSON object when no fields are required. Request and response bodies contain private data and must stay out of logs. No bearer credential is accepted from a browser. Treat 404 as unavailable, 409 as a conflicting retry and 503 as temporary service unavailability.

| Operations | Behavior |
| --- | --- |
| `enroll`, `me`, `save-profile`, `profile` | Explicitly opt in, resolve the member, or read and replace a scoped profile. Live location is disabled at the database level. |
| `friends`, `request-friend`, `accept-friend`, `remove-friend`, `block`, `unblock` | Both sides of a block lose access, even through another person's crew. |
| `create-crew`, `invite-to-crew`, `accept-crew`, `leave-crew` | The creator is the implicit owner. Only invited friends can accept their own membership. |
| `save-activity`, `save-chunk`, `finalize-activity`, `activity` | Use a stable client activity UUID per member and a stable chunk sequence per activity. Identical retries return the original record. Keep recordings private until explicit finalization. Chunk records contain metadata and a private storage reference only. |
| `invite-participant`, `accept-participant`, `remove-participant` | Only the invited member can consent. Consent never shares raw samples, geometry, exact runs or heatmaps. |
| `leaderboard` | Select one audience and sport. Scores come only from trusted validated metrics. The server validates GPX imports and records their metrics itself. For other activities, a separate trusted processor must call `crew.rebuild_day(member_uuid, local_date)` in the transaction that validates or corrects data. The invoker needs access to the relevant activity, metric and total rows. No API role can execute this routine or validate metrics outside GPX import. Private summaries include all validated finalized sessions. Shared totals include only the selected, opted-in audience. |
| `save-pin`, `pin`, `save-route`, `route` | Private by default. Both pin and parent collection permissions apply. Planned routes are separate from recorded GPS tracks. |
| `report`, `reports` | Member observations expire six hours after observation. They never alter forecasts. The original resort ID is preserved alongside canonical activity and report IDs. |
| `export`, `delete` | The repository iterates the sections in `exportSections` in `lib/crew/models.ts`, including the member's season stakes, using 25-row pages. Each page is a separate read. For a consistent export, avoid concurrent edits. Delete requires the current UUID and the exact phrase `DELETE MY CREW DATA`. It cascades through that member's Crew rows, disbands owned crews, and leaves Blob login, feed, and other members' own data intact. |

Distances and elevations use metres, speeds use m/s, snow uses centimetres and durations use seconds. Coordinates are WGS84 longitude then latitude. Store timestamps with offsets and derive the activity day in the local place timezone. Keep display conversion in the UI.

Exports and deletion cover relational data. Profile thumbnails are included in the relational export. Raw GPS bytes and original images have no object store in this phase. Before attaching it, add owner-scoped file export and durable object cleanup that survives a database cascade. There is no live location endpoint.

## Reproduce the checks

Use the normal project environment for the TypeScript tests. The database suite additionally uses an in-memory PostgreSQL and PostGIS engine, installed outside the checkout. No project keys or cloud resources are used. From the repository root with the existing dependencies installed, run the following commands.

```sh
test_deps="$(mktemp -d)"
npm install --prefix "$test_deps" --ignore-scripts --no-audit --no-fund @electric-sql/pglite@0.4.5 @electric-sql/pglite-postgis@0.0.7
node supabase/tests/run.mjs "$test_deps"
```

The suite also runs with `@electric-sql/pglite@0.6.3` and `@electric-sql/pglite-postgis@0.3.3`. It exercises migrations, restricted roles, SQL assertions, repository outputs and the real Next.js handler with simulated Blob and HTTP transports. The standalone SQL file `supabase/tests/crew.sql` uses temporary helpers and a rolled-back transaction. Run it only on a disposable, empty migrated database with a fixture administrator able to seed protected tables and switch roles.

Before a release, run the hosted check separately. Confirm the project's role grants, token validity, exposed schema and enrollment with isolated identities. Check Supabase Security Advisor and confirm no test identities remain. The local suite alone cannot establish hosted gateway configuration. A successful local production build does not deploy the route or configure Vercel.
