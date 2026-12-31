-- Run as migration administrator in an isolated migrated database.
-- All fixture data, role switches and temporary functions roll back.
begin;
create function pg_temp.ok(v boolean, label text) returns void language plpgsql as $$
begin
  if v is not true then raise exception 'Assertion failed: %', label; end if;
end $$;
create function pg_temp.reject(command text, expected text) returns void language plpgsql as $$
begin
  begin
    execute command;
  exception when others then
    if sqlstate = expected then return; end if;
    raise;
  end;
  raise exception 'Statement unexpectedly permitted: %', command;
end $$;
create function pg_temp.call_member(member_key text, op text, payload jsonb default '{}')
returns jsonb language sql as $$
  select crew_api.request(repeat(member_key,64),op,payload)
$$;
create function pg_temp.id(k text) returns uuid language sql stable as $$
  select current_setting('crew_tests.'||k)::uuid
$$;
create function pg_temp.member(k text) returns jsonb language sql stable as $$
  select jsonb_build_object('member_id',pg_temp.id(k))
$$;

select pg_temp.ok((select count(*)=22 and bool_and(relrowsecurity and relforcerowsecurity)
  from pg_class where relnamespace='crew'::regnamespace and relkind='r'),'22 protected tables');
select pg_temp.ok(not exists (
  select from pg_policies p cross join (values ('SELECT'),('INSERT'),('UPDATE'),('DELETE')) a(op)
  where p.schemaname='crew' and p.permissive='PERMISSIVE' and p.cmd in ('ALL',a.op)
    and p.roles && array['ne_crew_runtime','public']::name[]
  group by p.tablename,a.op having count(*)>1
),'at most one permissive runtime policy per table and operation');
select pg_temp.ok((select count(*)=4 from pg_index i join pg_class c on c.oid=i.indexrelid
  join pg_am m on c.relam=m.oid where c.relnamespace='crew'::regnamespace and m.amname='gist'),'4 spatial indexes');
select pg_temp.ok(not exists (
  select from pg_proc p where p.pronamespace in ('crew'::regnamespace,'crew_api'::regnamespace)
    and not coalesce(p.proconfig @> array['search_path=pg_catalog, pg_temp'],false)
),'every Crew routine has a fixed lookup path');
select pg_temp.ok(not exists (
  select from pg_constraint fk
  where fk.connamespace='crew'::regnamespace and fk.contype='f' and not exists (
    select from pg_index i where i.indrelid=fk.conrelid and i.indisvalid and i.indpred is null
      and array(select unnest(i.indkey) limit cardinality(fk.conkey)) @> fk.conkey
  )
),'Crew foreign keys have supporting indexes');
select pg_temp.ok((select count(*)=3 and bool_and(not rolsuper and not rolbypassrls and not rolcanlogin)
  from pg_roles where rolname in ('ne_crew_runtime','ne_crew_gateway','ne_crew_guard')),'restricted roles');
select pg_temp.ok(not has_schema_privilege('ne_crew_gateway','crew','USAGE')
  and not has_table_privilege('ne_crew_gateway','crew.profiles','SELECT'),'gateway cannot read tables');
select pg_temp.ok(not exists(select from pg_roles where rolname in ('anon','authenticated','service_role')
  and has_function_privilege(rolname,'crew_api.request(text,text,jsonb)','EXECUTE')),'no default client grants');

set local role ne_crew_gateway;
select pg_temp.reject($q$select * from crew.ride_bests$q$,'42501');
select pg_temp.reject($q$select * from crew.ride_profiles$q$,'42501');
select pg_temp.reject($q$select * from crew.profiles$q$,'42501');
select pg_temp.reject($q$select crew_api.request('bad','enroll','{}')$q$,'PT400');
select pg_temp.reject($q$select pg_temp.call_member('a','me')$q$,'PT404');
select set_config('crew_tests.alice',pg_temp.call_member('a','enroll')->>'member_id',true);
select set_config('crew_tests.bob',pg_temp.call_member('b','enroll')->>'member_id',true);
select set_config('crew_tests.carol',pg_temp.call_member('c','enroll')->>'member_id',true);
select pg_temp.ok(pg_temp.call_member('a','enroll')=pg_temp.member('alice') and pg_temp.id('alice')<>pg_temp.id('bob'),
  'same registration resolves the same UUID');
select pg_temp.ok(nullif(current_setting('ne_crew.member_id',true),'') is null
  and nullif(current_setting('ne_crew.subject',true),'') is null,'gateway clears both bindings even within transaction');
select pg_temp.ok(pg_temp.call_member('a','save-profile','{"display_name":"Alice"}') @>
  '{"live_location":false,"visibility":"private"}','profile defaults private, live location off');
select pg_temp.ok(not exists(select from pg_roles where rolname in ('anon','authenticated','service_role')
  and has_function_privilege(rolname,'crew_api.ride(text,text,jsonb)','EXECUTE')),'no direct game access');
select pg_temp.reject($q$select crew_api.ride(repeat('a',64),'league-import','{}')$q$,'PT400');
select pg_temp.reject($q$select crew_api.ride('p:'||repeat('a',64),'ride-load','{"mountain":"cannon-mountain-nh"}')$q$,'PT404');
select crew_api.ride(repeat('a',64),'ride-equip',jsonb_build_object(
 'expected_actor',pg_temp.id('alice'),'mountain','cannon-mountain-nh','revision',0,
 'outfit','{"shell":1,"helmet":0,"pants":2,"lens":3,"sport":"ski","stance":"regular"}'::jsonb));
select crew_api.ride(repeat('a',64),'ride-finish',jsonb_build_object(
 'expected_actor',pg_temp.id('alice'),'mountain','cannon-mountain-nh',
 'result','{"course":"1t0d5m8","sport":"ski","mode":"explore","timeMs":97890,"gates":0,"hits":0,"medals":0,"points":0}'::jsonb));
select pg_temp.ok(crew_api.ride(repeat('a',64),'ride-export','{"section":"ride_profiles"}')->'items'->0->>'sport'='ski'
 and crew_api.ride(repeat('a',64),'ride-export','{"section":"ride_bests"}')->'items'->0->>'course'='1t0d5m8'
 and crew_api.ride(repeat('b',64),'ride-export','{"section":"ride_bests"}')->'items'='[]'::jsonb,
 'only the rider can export game data');
select pg_temp.reject($q$select crew_api.ride(repeat('a',64),'ride-export','{"section":"activities"}')$q$,'PT400');
select pg_temp.ok(nullif(current_setting('ne_crew.member_id',true),'') is null,'game releases transaction binding');
select pg_temp.call_member('b','save-profile','{"display_name":"Bob","visibility":"friends"}');
select set_config('crew_tests.group_id',pg_temp.call_member('a','create-crew','{"name":"Friends"}')->>'id',true);
select pg_temp.reject($q$select pg_temp.call_member('a','invite-to-crew',
  pg_temp.member('carol')||jsonb_build_object('crew_id',pg_temp.id('group_id')))$q$,'42501');
select pg_temp.call_member('a','request-friend',pg_temp.member('bob'));
select pg_temp.reject($q$select pg_temp.call_member('a','accept-friend',pg_temp.member('bob'))$q$,'PT404');
select pg_temp.reject($q$select pg_temp.call_member('a','profile',pg_temp.member('bob'))$q$,'PT404');
select pg_temp.ok(pg_temp.call_member('b','accept-friend',pg_temp.member('alice'))->>'status'='accepted',
  'only recipient can accept');
select pg_temp.ok(pg_temp.call_member('a','profile',pg_temp.member('bob'))->>'display_name'='Bob','accepted friend profile');
select pg_temp.reject($q$select pg_temp.call_member('b','profile',pg_temp.member('alice'))$q$,'PT404');
select pg_temp.call_member('a','save-profile','{"display_name":"Alice","visibility":"friends"}');
select pg_temp.call_member('a','invite-to-crew',pg_temp.member('bob')||jsonb_build_object('crew_id',pg_temp.id('group_id')));

select set_config('crew_tests.pin',pg_temp.call_member('a','save-pin',
  '{"location":[-71.2,43.9],"category":"private"}')->>'id',true);
select set_config('crew_tests.shared_pin',pg_temp.call_member('a','save-pin',
  '{"location":[-71.2,43.9],"category":"shared","visibility":"friends"}')->>'id',true);
select set_config('crew_tests.route',pg_temp.call_member('a','save-route',
  '{"name":"Plan","points":[[-71,42],[-71.01,42.005]],"visibility":"friends"}')->>'id',true);
select pg_temp.ok((pg_temp.call_member('b','route',jsonb_build_object('id',pg_temp.id('route')))->>'distance_m')::numeric
  between 990 and 1005,'PostGIS route length in metres');
select pg_temp.reject($q$select pg_temp.call_member('b','pin',jsonb_build_object('id',pg_temp.id('pin')))$q$,'PT404');
select pg_temp.reject($q$select pg_temp.call_member('c','pin',jsonb_build_object('id',pg_temp.id('shared_pin')))$q$,'PT404');

do $$
declare
  payload jsonb := jsonb_build_object('mountain_id','yawgoo-valley-ski-area-ri-2','surface','packed',
    'elevation_band','mid','observed_at',now()-interval '1 minute','snow_cm',8);
  q jsonb := '{"mountain_id":"yawgoo-valley-ski-area-ri"}';
begin
  perform pg_temp.call_member('a','report',payload);
  perform pg_temp.call_member('a','report',payload||'{"visibility":"friends"}');
  perform pg_temp.call_member('a','report',payload||jsonb_build_object('visibility','friends','observed_at',now()-interval '7 hours'));
  perform pg_temp.call_member('a','report',payload||jsonb_build_object('visibility','crew','crew_id',pg_temp.id('group_id')));
  perform pg_temp.ok(jsonb_array_length(pg_temp.call_member('a','reports',q))=3,'archive excluded, alias preserved');
  perform pg_temp.ok(jsonb_array_length(pg_temp.call_member('b','reports',q))=1,'pending crew sees friends only');
  perform pg_temp.ok(jsonb_array_length(pg_temp.call_member('c','reports',q))=0,'stranger sees no reports');
  perform pg_temp.call_member('b','accept-crew',jsonb_build_object('crew_id',pg_temp.id('group_id')));
  perform pg_temp.ok(jsonb_array_length(pg_temp.call_member('b','reports',q))=2,'accepted crew sees scoped observations');
end $$;

do $$
declare
  act jsonb := '{"client_activity_id":"090a4e18-f371-41c4-b0f5-09a9cae278a2","sport":"ski",
    "started_at":"2026-12-21T01:00:00Z","ended_at":"2026-12-21T03:00:00Z",
    "place_id":"yawgoo-valley-ski-area-ri-2","timezone":"America/New_York",
    "source":"recorded","visibility":"friends","leaderboard_opt_in":true}';
  first_result jsonb := pg_temp.call_member('a','save-activity',act);
  chunk jsonb := jsonb_build_object('activity_id',first_result->>'id','sequence',0,'sample_count',4,
    'checksum',repeat('e',64),'started_at',act->>'started_at','ended_at',act->>'ended_at');
begin
  perform set_config('crew_tests.activity',first_result->>'id',true);
  perform pg_temp.ok(first_result->>'local_date'='2026-12-20' and first_result->>'canonical_place_id'='yawgoo-valley-ski-area-ri',
    'local date and canonical place assigned on write');
  perform pg_temp.ok(first_result=pg_temp.call_member('a','save-activity',act),'identical activity retry');
  perform pg_temp.ok((pg_temp.call_member('c','save-activity',act)->>'id')<>first_result->>'id','member scoped client key');
  perform pg_temp.reject(format('select pg_temp.call_member(''a'',''save-activity'',%L)',act||'{"source":"import"}'),'PT409');
  perform pg_temp.ok(pg_temp.call_member('a','save-chunk',chunk)=pg_temp.call_member('a','save-chunk',chunk),'identical chunk retry');
  perform pg_temp.reject(format('select pg_temp.call_member(''a'',''save-chunk'',%L)',chunk||'{"sample_count":5}'),'PT409');
  perform pg_temp.reject(format('select pg_temp.call_member(''b'',''save-chunk'',%L)',chunk),'PT404');
  perform pg_temp.call_member('a','invite-participant',pg_temp.member('bob')||jsonb_build_object('activity_id',first_result->>'id'));
  perform pg_temp.reject($q$select pg_temp.call_member('a','accept-participant',
    jsonb_build_object('activity_id',pg_temp.id('activity')))$q$,'PT404');
  perform pg_temp.ok(pg_temp.call_member('b','accept-participant',jsonb_build_object('activity_id',first_result->>'id'))
    ->>'status'='accepted','participant accepts personally');
end $$;

-- Exercise policies independently of the JSON command switch. Seed derived
-- records as the test administrator, then query as the actual non-owner role.
reset role;
select pg_temp.reject($q$update crew.profiles set live_location=true where member_id=pg_temp.id('alice')$q$,'23514');
insert into crew.run_segments(activity_id,sequence,kind,started_at,ended_at,distance_m,vertical_m)
select id,0,'downhill',started_at,ended_at,900,250 from crew.activities where id=pg_temp.id('activity');
insert into crew.track_geometries(activity_id,detail_level,geom)
  values(pg_temp.id('activity'),1,'SRID=4326;MULTILINESTRING((-71 42,-71.01 42.005))');
insert into crew.heatmap_cells(member_id,resolution,cell_id,visit_count,last_visited)
  values(pg_temp.id('alice'),12,'cell-1',4,now());
insert into crew.activity_metrics(activity_id,distance_m,vertical_down_m,run_count,quality,algorithm_version)
  values(pg_temp.id('activity'),900,250,1,'validated','test');
select pg_temp.ok((select count(*)=1 from crew.activities where member_id=pg_temp.id('alice')),'one activity after retry');

-- One validated non-opt-in, one unverified opt-in and one crew-only opt-in.
with inserted as (
  insert into crew.activities(member_id,client_activity_id,sport,place_id,started_at,ended_at,
    timezone,source,state,visibility,crew_id,leaderboard_opt_in)
  select member_id,gen_random_uuid(),sport,place_id,started_at,ended_at,timezone,source,state,
    case when n=3 then 'crew'::crew.audience else 'friends'::crew.audience end,
    case when n=3 then pg_temp.id('group_id') end,n<>1
  from crew.activities cross join generate_series(1,3) n where id=pg_temp.id('activity')
  returning id,leaderboard_opt_in,visibility
)
insert into crew.activity_metrics(activity_id,distance_m,vertical_down_m,run_count,quality,algorithm_version)
  select id,4100,2050,3,case when leaderboard_opt_in and visibility='friends' then 'unverified' else 'validated' end,
   'test' from inserted;
select crew.rebuild_day(pg_temp.id('alice'),'2026-12-20');
select crew.rebuild_day(pg_temp.id('alice'),'2026-12-20');
select pg_temp.ok((select count(*)=3 from crew.daily_activity_totals)
  and (select runs=7 from crew.daily_activity_totals where visibility='private')
  and (select runs=1 from crew.daily_activity_totals where visibility='friends')
  and (select runs=3 from crew.daily_activity_totals where visibility='crew'),
  'day rollup is retry safe, private by default, validated only, and separated by sharing scope');
insert into crew.collections(owner_id,name) values(pg_temp.id('alice'),'Hidden');
insert into crew.pins(owner_id,collection_id,location,category,visibility)
  select owner_id,id,'SRID=4326;POINT(-71 42)','in private collection','friends' from crew.collections;
select pg_temp.ok((select count(*)=1 from crew.track_chunks),'one chunk after retry');
set local role ne_crew_runtime;
select pg_temp.reject($q$select crew.rebuild_day(pg_temp.id('alice'),'2026-12-20')$q$,'42501');
select pg_temp.ok(crew.actor() is null and not exists(select from crew.member_identities)
  and not exists(select from crew.profiles) and not exists(select from crew.pins)
  and not exists(select from crew.track_geometries),'no binding means no data');
select pg_temp.reject($q$insert into crew.profiles(member_id,display_name) values(pg_temp.id('carol'),'Spoof')$q$,'42501');
select set_config('ne_crew.member_id',pg_temp.id('alice')::text,true);
select pg_temp.ok((select count(*)=4 from crew.place_aliases) and
  crew.canonical('yawgoo-valley-ski-area-ri-2')='yawgoo-valley-ski-area-ri' and
  crew.canonical('mont-grand-fonds-qc-2')='mont-grand-fonds-qc' and
  crew.canonical('belle-neige-qc-2')='belle-neige-qc' and
  crew.canonical('cochran-s-ski-area-vt-2')='cochran-s-ski-area-vt' and
  crew.canonical('bear-mountain-vt-2')='bear-mountain-vt-2' and
  crew.canonical('rye-rocks-nh')='rye-rocks-nh','only the four audited legacy resort IDs collapse');
select pg_temp.ok((select count(*)=1 from crew.track_chunks) and (select count(*)=1 from crew.track_geometries)
  and (select count(*)=1 from crew.run_segments) and (select count(*)=1 from crew.heatmap_cells)
  and (select count(*)=3 from crew.pins),'owner sees own personal map and track data');
select pg_temp.ok((select count(*)=4 from crew.condition_reports),'author can still export archived reports');
select pg_temp.reject($q$update crew.profiles set avatar_rgb='https://example.invalid' where member_id=pg_temp.id('alice')$q$,'23514');
select pg_temp.reject($q$update crew.profiles set avatar_rgb=repeat('!',147456) where member_id=pg_temp.id('alice')$q$,'23514');
with changed as (update crew.profiles set display_name='Wrong' where member_id=pg_temp.id('bob') returning *)
select pg_temp.ok(not exists(select from changed),'reading a shared profile does not permit editing it');
select pg_temp.reject($q$update crew.profiles set live_location=true where member_id=pg_temp.id('alice')$q$,'42501');
select pg_temp.ok(not has_table_privilege('ne_crew_runtime','crew.heatmap_cells','INSERT')
  and not has_table_privilege('ne_crew_runtime','crew.track_geometries','INSERT')
  and not has_table_privilege('ne_crew_runtime','crew.activity_metrics','UPDATE'),
  'activity-derived data cannot be submitted by clients');
select pg_temp.reject($q$insert into crew.daily_activity_totals(member_id,local_date,sport)
  values(pg_temp.id('alice'),current_date,'ski')$q$,'42501');

select pg_temp.ok(exists(select from crew.ride_bests) and exists(select from crew.ride_profiles),
  'owner can read their private rider');
select set_config('ne_crew.member_id',pg_temp.id('bob')::text,true);
select pg_temp.ok(not exists(select from crew.ride_bests) and not exists(select from crew.ride_profiles),
  'friends cannot read private game data');
select pg_temp.reject($q$insert into crew.ride_profiles(member_id,sport,stance,shell,pants,helmet,lens)
  values(pg_temp.id('alice'),'ski','regular',1,0,0,0)$q$,'42501');
select pg_temp.ok(exists(select from crew.activities where id=pg_temp.id('activity'))
  and (select count(*)=1 from crew.activity_metrics where activity_id=pg_temp.id('activity'))
  and (select count(*)=1 from crew.activity_participants where status='accepted')
  and (select count(*)=1 from crew.daily_activity_totals where visibility='friends')
  and not exists(select from crew.daily_activity_totals where visibility='private'),
  'accepted participant sees shared summaries and opted-in totals');
select pg_temp.ok((select count(*)=1 from crew.pins) and (select count(*)=2 from crew.route_points)
  and not exists(select from crew.collections),'private collection vetoes pin visibility, shared planned route readable');
select pg_temp.ok((select count(*)=2 from crew.condition_reports),'friends cannot retrieve archives');
select pg_temp.reject($q$insert into crew.route_points(route_id,sequence,location)
  values(pg_temp.id('route'),123,'SRID=4326;POINT(-71 42)')$q$,'42501');
select pg_temp.ok(not exists(select from crew.track_chunks) and not exists(select from crew.track_geometries)
  and not exists(select from crew.run_segments) and not exists(select from crew.heatmap_cells),
  'accepted friend, crew member and participant has no access to GPS details or heatmaps');
select pg_temp.reject($q$insert into crew.heatmap_cells values(pg_temp.id('alice'),12,'spoof',1,now())$q$,'42501');
select pg_temp.reject($q$insert into crew.profiles(member_id,display_name) values(pg_temp.id('carol'),'Spoof')$q$,'42501');
select pg_temp.reject($q$insert into crew.friendships(member_low,member_high,requested_by,status,accepted_at)
  values(least(pg_temp.id('bob'),pg_temp.id('carol')),greatest(pg_temp.id('bob'),pg_temp.id('carol')),
  pg_temp.id('bob'),'accepted',now())$q$,'42501');
select set_config('ne_crew.member_id',pg_temp.id('carol')::text,true);
select pg_temp.ok(not exists(select from crew.profiles) and not exists(select from crew.condition_reports)
  and not exists(select from crew.pins) and not exists(select from crew.routes) and not exists(select from crew.route_points)
  and not exists(select from crew.crews) and not exists(select from crew.crew_members)
  and not exists(select from crew.activities where id=pg_temp.id('activity'))
  and not exists(select from crew.activity_participants) and not exists(select from crew.activity_metrics)
  and not exists(select from crew.daily_activity_totals) and not exists(select from crew.track_chunks)
  and not exists(select from crew.run_segments) and not exists(select from crew.track_geometries)
  and not exists(select from crew.heatmap_cells),'unrelated account cannot access another member');
select pg_temp.reject($q$insert into crew.activity_participants(activity_id,member_id,owner_id,status,accepted_at)
  values(pg_temp.id('activity'),pg_temp.id('carol'),pg_temp.id('alice'),'accepted',now())$q$,'42501');
select pg_temp.reject($q$insert into crew.profiles(member_id,display_name,visibility,crew_id)
  values(pg_temp.id('carol'),'Spoof','crew',pg_temp.id('group_id'))$q$,'42501');
select set_config('ne_crew.member_id','',true);
reset role;

set local role ne_crew_gateway;
do $$
declare
  board jsonb := '{"sport":"ski","visibility":"friends","from":"2026-12-20","through":"2026-12-20",
    "place_id":"yawgoo-valley-ski-area-ri-2"}';
  pins jsonb := '{"section":"pins"}';
  reports jsonb := '{"mountain_id":"yawgoo-valley-ski-area-ri-2"}';
  delete_alice jsonb := pg_temp.member('alice')||'{"confirm":"DELETE MY CREW DATA"}';
begin
  perform pg_temp.ok(pg_temp.call_member('b','leaderboard',board) @> '[{"runs":1,"vertical_down_m":250}]'
    and jsonb_array_length(pg_temp.call_member('c','leaderboard',board))=0,'rankings obey audience and alias');
  perform pg_temp.ok(pg_temp.call_member('b','leaderboard',board ||
    jsonb_build_object('visibility','crew','crew_id',pg_temp.id('group_id'))) @> '[{"runs":3}]','crew-only contributions');
  perform pg_temp.ok(jsonb_array_length(pg_temp.call_member('b','export',pins)->'items')=0
    and jsonb_array_length(pg_temp.call_member('a','export',pins)->'items')=3
    and jsonb_array_length(pg_temp.call_member('a','export','{"section":"track_geometries"}')->'items')=1
    and not (pg_temp.call_member('a','export','{"section":"track_chunks"}')->'items'->0 ? 'object_path')
    and pg_temp.call_member('a','export','{"section":"member_identities"}')->'items'='[]'::jsonb,
    'exports exclude shared objects, storage keys and session bindings');
  perform pg_temp.reject(format('select pg_temp.call_member(''b'',''delete'',%L)',delete_alice),'PT400');
  perform pg_temp.reject($q$select pg_temp.call_member('a','delete',pg_temp.member('alice'))$q$,'PT400');
  perform pg_temp.call_member('b','block',pg_temp.member('alice'));
  perform pg_temp.ok(pg_temp.call_member('b','reports',reports)='[]'::jsonb
    and pg_temp.call_member('b','leaderboard',board)='[]'::jsonb
    and pg_temp.call_member('a','friends')='[]'::jsonb,'block overrides friendship and crew sharing');
  perform pg_temp.reject($q$select pg_temp.call_member('a','profile',pg_temp.member('bob'))$q$,'PT404');
  perform pg_temp.reject($q$select pg_temp.call_member('b','profile',pg_temp.member('alice'))$q$,'PT404');
  perform pg_temp.reject($q$select pg_temp.call_member('b','pin',jsonb_build_object('id',pg_temp.id('shared_pin')))$q$,'PT404');
  perform pg_temp.reject($q$select pg_temp.call_member('b','route',jsonb_build_object('id',pg_temp.id('route')))$q$,'PT404');
  perform pg_temp.reject($q$select pg_temp.call_member('a','request-friend',pg_temp.member('bob'))$q$,'42501');
  perform pg_temp.call_member('a','delete',delete_alice);
  perform pg_temp.reject($q$select pg_temp.call_member('a','me')$q$,'PT404');
  perform pg_temp.ok(pg_temp.call_member('b','me')=pg_temp.member('bob') and
    pg_temp.call_member('c','me')=pg_temp.member('carol'),'deletion is account scoped');
end $$;
reset role;
select pg_temp.ok((select count(*)=2 from crew.member_identities) and (select count(*)=1 from crew.activities)
  and (select count(*)=1 from crew.profiles) and not exists(select from crew.friendships)
  and not exists(select from crew.blocks) and not exists(select from crew.crews) and not exists(select from crew.crew_members)
  and not exists(select from crew.activity_metrics) and not exists(select from crew.activity_participants)
  and not exists(select from crew.track_chunks) and not exists(select from crew.track_geometries)
  and not exists(select from crew.run_segments) and not exists(select from crew.daily_activity_totals)
  and not exists(select from crew.heatmap_cells) and not exists(select from crew.collections)
  and not exists(select from crew.pins) and not exists(select from crew.routes)
  and not exists(select from crew.route_points) and not exists(select from crew.condition_reports)
  and (select count(*)=4 from crew.place_aliases),'deletion removes all related records, preserves other accounts and catalog');
rollback;
