-- Dedicated Nor'easter database. No grants to browser roles. Requires a
-- migration administrator with CREATEROLE and permission to enable PostGIS.
begin;
create schema if not exists extensions;
create extension if not exists postgis with schema extensions;
create schema crew;
create schema crew_api;
revoke all on schema crew, crew_api from public;

-- Fail closed if a pre-existing role has incompatible membership/privileges.
create role ne_crew_guard nologin noinherit;
create role ne_crew_runtime nologin noinherit;
create role ne_crew_gateway nologin noinherit;
grant ne_crew_guard, ne_crew_runtime, ne_crew_gateway to current_user;
grant usage on schema crew to ne_crew_guard, ne_crew_runtime;
grant usage on schema crew_api to ne_crew_gateway, ne_crew_runtime;

-- Reuse PostGIS wherever the administrator installed it. The extension
-- schema is only searched when binding spatial types/functions in this DDL.
do $$
declare geo name;
begin
  select n.nspname into strict geo from pg_extension e join pg_namespace n
    on n.oid = e.extnamespace where e.extname = 'postgis';
  execute format('grant usage on schema %I to ne_crew_runtime',geo);
  perform set_config('search_path',format('pg_catalog,crew,%I,pg_temp',geo),true);
end $$;

create type crew.audience as enum ('private','friends','crew');
create type crew.sport as enum ('ski','surf');
create type crew.consent as enum ('pending','accepted');
create domain crew.metres as double precision check (value >= 0 and value < 'Infinity'::float8);
create domain crew.place_key as text check (value ~ '^[a-z0-9][a-z0-9_-]{0,119}$');

create table crew.member_identities (
  id uuid primary key default gen_random_uuid(),
  account_subject text unique not null check (account_subject ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now()
);

create table crew.place_aliases (
  catalog_id crew.place_key primary key,
  canonical_id crew.place_key not null check (catalog_id <> canonical_id)
);
create index place_aliases_canonical on crew.place_aliases (canonical_id);
insert into crew.place_aliases values
  ('cochran-s-ski-area-vt-2','cochran-s-ski-area-vt'),
  ('mont-grand-fonds-qc-2','mont-grand-fonds-qc'),
  ('belle-neige-qc-2','belle-neige-qc'),
  ('yawgoo-valley-ski-area-ri-2','yawgoo-valley-ski-area-ri');

create table crew.friendships (
  member_low uuid not null references crew.member_identities on delete cascade,
  member_high uuid not null references crew.member_identities on delete cascade,
  requested_by uuid not null check (requested_by in (member_low, member_high)),
  status crew.consent not null default 'pending',
  requested_at timestamptz not null default now(),
  accepted_at timestamptz,
  primary key (member_low,member_high),
  check (member_low < member_high),
  check ((status = 'accepted') = (accepted_at is not null))
);
create index friendships_other on crew.friendships (member_high,status,member_low);

create table crew.blocks (
  blocker_id uuid not null references crew.member_identities on delete cascade,
  blocked_id uuid not null references crew.member_identities on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker_id,blocked_id),
  check (blocker_id <> blocked_id)
);
create index blocks_reverse on crew.blocks (blocked_id,blocker_id);

create table crew.crews (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references crew.member_identities on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 60),
  created_at timestamptz not null default now()
);
create index crews_owner on crew.crews (owner_id);
-- The owner is implicit. Only invitees have membership rows.
create table crew.crew_members (
  crew_id uuid not null references crew.crews on delete cascade,
  member_id uuid not null references crew.member_identities on delete cascade,
  status crew.consent not null default 'pending',
  invited_at timestamptz not null default now(),
  accepted_at timestamptz,
  primary key (crew_id,member_id),
  check ((status = 'accepted') = (accepted_at is not null))
);
create index memberships_member on crew.crew_members (member_id,status,crew_id);

-- Deleting a crew disassociates personal data. An audience of 'crew' with
-- a NULL group is always private and can never become a friends/public share.
create table crew.profiles (
  member_id uuid primary key references crew.member_identities on delete cascade,
  display_name text not null check (char_length(btrim(display_name)) between 1 and 60),
  avatar_path text check (char_length(avatar_path) <= 256),
  bio text not null default '' check (char_length(bio) <= 400),
  home_mountain_id crew.place_key,
  home_spot_id crew.place_key,
  sports crew.sport[] not null default '{}',
  visibility crew.audience not null default 'private',
  crew_id uuid references crew.crews on delete set null,
  live_location boolean not null default false check (not live_location),
  updated_at timestamptz not null default now(),
  check (visibility = 'crew' or crew_id is null)
);

create table crew.activities (
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references crew.member_identities on delete cascade,
  client_activity_id uuid not null,
  sport crew.sport not null,
  place_id crew.place_key,
  canonical_place_id crew.place_key,
  started_at timestamptz not null,
  ended_at timestamptz,
  timezone text not null check (char_length(timezone) between 1 and 64),
  local_date date not null,
  source text not null check (source in ('manual','recorded','import')),
  state text not null default 'recording' check (state in ('recording','finalized')),
  visibility crew.audience not null default 'private',
  crew_id uuid references crew.crews on delete set null,
  leaderboard_opt_in boolean not null default false,
  unique (member_id,client_activity_id),
  unique (id,member_id),
  check (isfinite(started_at) and (ended_at is null or (isfinite(ended_at) and ended_at >= started_at))),
  check ((state = 'finalized') = (ended_at is not null)),
  check (state = 'finalized' or visibility = 'private'),
  check (visibility = 'crew' or crew_id is null),
  check (not leaderboard_opt_in or (state = 'finalized' and visibility <> 'private'))
);
create index activities_member_day on crew.activities (member_id,local_date desc,sport);
create index activities_sport_place on crew.activities (sport,canonical_place_id,local_date desc);
create index activities_place_date on crew.activities (canonical_place_id,started_at desc);

create table crew.activity_metrics (
  activity_id uuid primary key references crew.activities on delete cascade,
  distance_m crew.metres not null default 0,
  vertical_down_m crew.metres not null default 0,
  vertical_up_m crew.metres not null default 0,
  moving_seconds integer not null default 0 check (moving_seconds >= 0),
  max_speed_mps double precision check (max_speed_mps >= 0 and max_speed_mps < 'Infinity'::float8),
  peak_elevation_m double precision check (peak_elevation_m between -500 and 9000),
  run_count integer not null default 0 check (run_count >= 0),
  quality text not null default 'unverified' check (quality in ('unverified','validated','rejected')),
  algorithm_version text not null
);
create table crew.activity_participants (
  activity_id uuid not null,
  owner_id uuid not null,
  member_id uuid not null references crew.member_identities on delete cascade,
  status crew.consent not null default 'pending',
  accepted_at timestamptz,
  primary key (activity_id,member_id),
  foreign key (activity_id,owner_id) references crew.activities (id,member_id) on delete cascade,
  check (member_id <> owner_id),
  check ((status = 'accepted') = (accepted_at is not null))
);
create index participants_member on crew.activity_participants (member_id,status,activity_id);

create table crew.run_segments (
  id uuid primary key default gen_random_uuid(),
  activity_id uuid not null references crew.activities on delete cascade,
  sequence integer not null check (sequence >= 0),
  kind text not null check (kind in ('downhill','uphill','lift','pause','surf','unknown')),
  started_at timestamptz not null,
  ended_at timestamptz not null check (ended_at >= started_at),
  distance_m crew.metres not null,
  vertical_m crew.metres not null,
  trail_ref text,
  confidence real check (confidence between 0 and 1),
  unique (activity_id,sequence),
  unique (activity_id,id)
);

-- Raw sample bytes belong in a private object store. Never hand a client
-- an arbitrary pathname to write or delete. References are owner-scoped.
create table crew.track_chunks (
  activity_id uuid not null references crew.activities on delete cascade,
  sequence integer not null check (sequence >= 0),
  object_path text not null unique check (length(object_path) <= 256),
  sample_count integer not null check (sample_count between 1 and 10000),
  started_at timestamptz not null,
  ended_at timestamptz not null check (ended_at >= started_at),
  checksum text not null check (checksum ~ '^[0-9a-f]{64}$'),
  primary key (activity_id,sequence)
);
create table crew.track_geometries (
  id uuid primary key default gen_random_uuid(),
  activity_id uuid not null references crew.activities on delete cascade,
  segment_id uuid,
  detail_level smallint not null check (detail_level between 0 and 20),
  geom geometry(MultiLineString,4326) not null,
  foreign key (activity_id,segment_id) references crew.run_segments (activity_id,id) on delete cascade,
  check (not st_isempty(geom) and st_coveredby(geom,st_makeenvelope(-180,-90,180,90,4326)))
);
create unique index tracks_whole on crew.track_geometries (activity_id,detail_level) where segment_id is null;
create unique index tracks_segment on crew.track_geometries (activity_id,segment_id,detail_level) where segment_id is not null;
create index tracks_spatial on crew.track_geometries using gist (geom);

create table crew.collections (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references crew.member_identities on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 80),
  visibility crew.audience not null default 'private',
  crew_id uuid references crew.crews on delete set null,
  unique (id,owner_id),
  check (visibility = 'crew' or crew_id is null)
);
create index collections_owner on crew.collections (owner_id);

create table crew.pins (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references crew.member_identities on delete cascade,
  collection_id uuid,
  place_id crew.place_key,
  location geometry(Point,4326) not null,
  category text not null check (length(category) between 1 and 40),
  note text not null default '' check (char_length(note) <= 500),
  visibility crew.audience not null default 'private',
  crew_id uuid references crew.crews on delete set null,
  created_at timestamptz not null default now(),
  foreign key (collection_id,owner_id) references crew.collections (id,owner_id) on delete cascade,
  check (visibility = 'crew' or crew_id is null),
  check (not st_isempty(location) and st_x(location) between -180 and 180 and st_y(location) between -90 and 90)
);
create index pins_spatial on crew.pins using gist (location);
create index pins_owner on crew.pins (owner_id,created_at desc);
create index pins_collection on crew.pins (collection_id);

create table crew.routes (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references crew.member_identities on delete cascade,
  place_id crew.place_key,
  name text not null check (char_length(btrim(name)) between 1 and 100),
  geom geometry(LineString,4326) not null,
  distance_m crew.metres not null,
  ascent_m crew.metres,
  descent_m crew.metres,
  revision integer not null default 1 check (revision > 0),
  visibility crew.audience not null default 'private',
  crew_id uuid references crew.crews on delete set null,
  created_at timestamptz not null default now(),
  check (visibility = 'crew' or crew_id is null),
  check (not st_isempty(geom) and st_npoints(geom) between 2 and 4096
    and st_isvalid(geom) and st_coveredby(geom,st_makeenvelope(-180,-90,180,90,4326)))
);
create index routes_spatial on crew.routes using gist (geom);
create index routes_owner on crew.routes (owner_id,created_at desc);
create table crew.route_points (
  route_id uuid not null references crew.routes on delete cascade,
  sequence integer not null check (sequence >= 0),
  location geometry(Point,4326) not null,
  elevation_m double precision check (elevation_m between -500 and 9000),
  note text check (char_length(note) <= 200),
  primary key (route_id,sequence),
  check (not st_isempty(location) and st_x(location) between -180 and 180 and st_y(location) between -90 and 90)
);
create index route_points_spatial on crew.route_points using gist (location);

create table crew.condition_reports (
  id uuid primary key default gen_random_uuid(),
  author_id uuid not null references crew.member_identities on delete cascade,
  mountain_id crew.place_key not null,
  canonical_place_id crew.place_key not null,
  trail_ref text check (length(trail_ref) <= 120),
  elevation_band text not null check (elevation_band in ('summit','mid','base','other')),
  surface text not null check (char_length(btrim(surface)) between 1 and 60),
  snow_cm real check (snow_cm between 0 and 2000),
  visibility_m integer check (visibility_m >= 0),
  note text not null default '' check (char_length(note) <= 500),
  observed_at timestamptz not null,
  expires_at timestamptz not null,
  visibility crew.audience not null default 'private',
  crew_id uuid references crew.crews on delete set null,
  check (visibility = 'crew' or crew_id is null),
  check (isfinite(observed_at) and expires_at > observed_at and expires_at <= observed_at + interval '6 hours')
);
create index reports_place_date on crew.condition_reports (canonical_place_id,observed_at desc);
create index reports_author_date on crew.condition_reports (author_id,observed_at desc);
create index reports_crew_date on crew.condition_reports (crew_id,expires_at);

-- One aggregate per owner/day/sport/place/audience. Shared rows contain
-- only explicitly opted-in, validated activity contributions.
create table crew.daily_activity_totals (
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references crew.member_identities on delete cascade,
  local_date date not null,
  sport crew.sport not null,
  canonical_place_id crew.place_key,
  visibility crew.audience not null default 'private',
  crew_id uuid references crew.crews on delete cascade,
  runs integer not null default 0 check (runs >= 0),
  distance_m crew.metres not null default 0,
  vertical_down_m crew.metres not null default 0,
  moving_seconds integer not null default 0 check (moving_seconds >= 0),
  check ((visibility = 'crew') = (crew_id is not null)),
  unique nulls not distinct (member_id,local_date,sport,canonical_place_id,visibility,crew_id)
);
create index totals_leaderboard on crew.daily_activity_totals (sport,local_date,canonical_place_id);
create index totals_place on crew.daily_activity_totals (canonical_place_id,local_date desc);

create table crew.heatmap_cells (
  member_id uuid not null references crew.member_identities on delete cascade,
  resolution smallint not null check (resolution between 0 and 24),
  cell_id text not null check (length(cell_id) between 1 and 128),
  visit_count integer not null check (visit_count > 0),
  last_visited timestamptz not null,
  primary key (member_id,resolution,cell_id)
);
create index heatmap_member_time on crew.heatmap_cells (member_id,last_visited desc);

-- Start with no access, including during multi-file deployment.
do $$
declare t regclass;
begin
  for t in select oid::regclass from pg_class where relnamespace = 'crew'::regnamespace and relkind = 'r' loop
    execute format('alter table %s enable row level security',t);
    execute format('alter table %s force row level security',t);
  end loop;
end $$;
revoke all on all tables in schema crew from public;
commit;
