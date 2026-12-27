-- Phase 3. One implicit league for all Nor'easter identities. Legacy group
-- membership is independent. No account, invitation or GPS sharing changes.
begin;
set local lock_timeout = '5s';
set local search_path = pg_catalog, pg_temp;

alter type crew.sport add value if not exists 'snowboard';
alter type crew.sport add value if not exists 'touring';
alter type crew.audience add value if not exists 'roster';
-- New enum literals only enter as data after commit. Group-less legacy crew
-- rows stay private, including after a legacy group has been deleted.
create schema crew_league;
revoke all on schema crew_league from public;
create role ne_crew_judge nologin noinherit;
grant ne_crew_judge to current_user;
grant usage on schema crew to ne_crew_judge;
grant usage on schema crew_league to ne_crew_guard,ne_crew_judge,ne_crew_runtime;
grant execute on function crew.actor(),crew.canonical(text) to ne_crew_judge;

create table crew_league.members (
  member_id uuid primary key references crew.member_identities(id) on delete cascade,
  joined_at timestamptz not null default now()
);
create table crew_league.stakes (
  season integer primary key check(season between 2000 and 2999),
  author_id uuid not null references crew.member_identities(id) on delete cascade,
  banner text not null check(char_length(banner)<=140),
  updated_at timestamptz not null default now()
);
create index stakes_author on crew_league.stakes(author_id);
revoke all on all tables in schema crew_league from public;
-- Keep enrollment and deletion in step with backfill until the trigger is live.
lock table crew.member_identities in share row exclusive mode;
insert into crew_league.members(member_id,joined_at) select id,created_at from crew.member_identities;
alter table crew_league.members enable row level security;
alter table crew_league.members force row level security;
alter table crew_league.stakes enable row level security;
alter table crew_league.stakes force row level security;
grant select,insert on crew_league.members to ne_crew_guard;
create policy join_league on crew_league.members for insert to ne_crew_guard with check (pg_trigger_depth()>0);
create policy membership_guard on crew_league.members for select to ne_crew_guard using (true);

alter table crew.profiles
  add column off_board boolean not null default false,
  add column equipped text check(equipped ~ '^[a-z0-9-]{1,32}$');
grant update(off_board,equipped) on crew.profiles to ne_crew_runtime;
alter table crew.activities
  -- NULL preserves earlier, narrower shares. Only TRUE contributes to the
  -- default board. FALSE is an explicit veto even for legacy summaries.
  add column board_choice boolean;
alter table crew.condition_reports
  add column wind text check(char_length(wind) between 1 and 40),
  add column sight text check(char_length(sight) between 1 and 40),
  add column lift_minutes integer check(lift_minutes between 0 and 240),
  add column area text check(char_length(area) between 1 and 80),
  add column submission uuid;
create unique index checkin_key on crew.condition_reports(author_id,submission) where submission is not null;
create index roster_expiry on crew.condition_reports(expires_at desc) where submission is not null;
alter table crew.activity_metrics add column waves integer check(waves between 0 and 5000);
alter table crew.run_segments add column verified_mps double precision
  check(verified_mps is null or (verified_mps > 0 and verified_mps <= 45 and kind='downhill' and
        vertical_m >= 10 and ended_at >= started_at + interval '5 seconds'
        and confidence is not null and confidence >= 0.85));
-- The membership guard can consult privacy flags, never a name, photo,
-- coordinate, segment, subject, or metric.
grant select(member_id,visibility,off_board) on crew.profiles to ne_crew_guard;
grant select(member_id,local_date,board_choice) on crew.activities to ne_crew_guard;
create policy privacy_guard on crew.profiles for select to ne_crew_guard using (true);
create policy privacy_guard on crew.activities for select to ne_crew_guard using (true);
grant create on schema crew_league to ne_crew_guard;
set local role ne_crew_guard;
create function crew_league.join_member() returns trigger language plpgsql security definer
  set search_path = pg_catalog, pg_temp as $$
begin
  insert into crew_league.members(member_id,joined_at) values(new.id,new.created_at);
  return new;
end $$;
create function crew_league.together(m uuid) returns boolean language sql stable security definer
  set search_path = pg_catalog, pg_temp as $$
  select crew.actor() is not null and not crew.blocked(crew.actor(),m) and
    exists(select from crew_league.members where member_id=crew.actor()) and
    exists(select from crew_league.members where member_id=m)
$$;
create function crew_league.shared(m uuid, board boolean) returns boolean language sql stable security definer
  set search_path = pg_catalog, pg_temp as $$
  select crew_league.together(m) and exists(select from crew.profiles where member_id=m
    and visibility::text='roster' and (not board or not off_board))
$$;
create function crew_league.legacy_allowed(m uuid,d date) returns boolean language sql stable security definer
  set search_path = pg_catalog, pg_temp as $$
  select not exists(select from crew.profiles where member_id=m and off_board)
    and not exists(select from crew.activities where member_id=m and local_date=d and board_choice=false)
$$;
revoke all on all functions in schema crew_league from public;
grant execute on function crew_league.together(uuid),crew_league.shared(uuid,boolean) to ne_crew_runtime,ne_crew_judge;
grant execute on function crew_league.legacy_allowed(uuid,date) to ne_crew_runtime;
reset role;
revoke create on schema crew_league from ne_crew_guard;
create trigger default_roster after insert on crew.member_identities
  for each row execute function crew_league.join_member();

-- Membership is automatic, disclosing a profile is not. A block in either
-- direction overrides the shared roster, check-ins, photos and rankings.
alter policy profile_shared on crew.profiles using (
  crew.can_read(member_id,visibility,crew_id) or
  (visibility::text='roster' and crew_league.together(member_id)));
alter policy current_report on crew.condition_reports using (
  author_id = (select crew.actor()) or
  (observed_at<=now() and expires_at>now() and
    (crew.can_read(author_id,visibility,crew_id) or
     (visibility::text='roster' and crew_league.shared(author_id,false)))));
alter policy finalized_shared on crew.activities using (
  member_id = (select crew.actor()) or
  (state='finalized' and board_choice is distinct from false and crew.can_read(member_id,visibility,crew_id)));
alter policy scoped_totals on crew.daily_activity_totals using (
  member_id = (select crew.actor()) or
  (crew.can_read(member_id,visibility,crew_id) and crew_league.legacy_allowed(member_id,local_date)));

-- Only the verified owner invitation can submit the stakes command through
-- Next. A different identity can never overwrite an existing season's terms.
grant select,insert,update(banner,updated_at) on crew_league.stakes to ne_crew_runtime;
create policy stakes_read on crew_league.stakes for select to ne_crew_runtime
  using (crew_league.together(author_id));
create policy stakes_insert on crew_league.stakes for insert to ne_crew_runtime
  with check (author_id=(select crew.actor()) and season=extract(year from (now() at time zone 'America/New_York') - interval '6 months'));
create policy stakes_update on crew_league.stakes for update to ne_crew_runtime
  using (author_id=(select crew.actor())) with check (author_id=(select crew.actor()));

-- The separate, non-login judge cannot read chunks, tracks, photos, reports
-- or identities. Only its narrowly typed routines are callable by runtime.
grant select(id,member_id,sport,started_at,ended_at,source,state,board_choice)
  on crew.activities to ne_crew_judge;
grant update(board_choice) on crew.activities to ne_crew_judge;
grant select(activity_id,vertical_down_m,run_count,moving_seconds,waves,quality),
  insert(activity_id,distance_m,vertical_down_m,vertical_up_m,moving_seconds,
    max_speed_mps,run_count,quality,algorithm_version,waves) on crew.activity_metrics to ne_crew_judge;
grant select(activity_id,kind,started_at,ended_at,distance_m,vertical_m,confidence,verified_mps),
  insert(activity_id,sequence,kind,started_at,ended_at,distance_m,vertical_m,confidence,verified_mps)
  on crew.run_segments to ne_crew_judge;
create policy judged_activity on crew.activities for select to ne_crew_judge
  using (member_id=(select crew.actor()) or
        (board_choice and state='finalized' and crew_league.shared(member_id,true)));
create policy set_choice on crew.activities for update to ne_crew_judge
  using (member_id=(select crew.actor()) and state='finalized')
  with check (member_id=(select crew.actor()) and state='finalized');
create policy judge_metrics on crew.activity_metrics for select to ne_crew_judge
  using (exists(select from crew.activities a where a.id=activity_id));
create policy judge_runs on crew.run_segments for select to ne_crew_judge
  using (exists(select from crew.activities a where a.id=activity_id));
create policy ingest_metrics on crew.activity_metrics for insert to ne_crew_judge
  with check (exists(select from crew.activities a where a.id=activity_id and a.member_id=(select crew.actor())
    and a.source='import' and a.state='finalized'));
create policy ingest_runs on crew.run_segments for insert to ne_crew_judge
  with check (exists(select from crew.activities a where a.id=activity_id and a.member_id=(select crew.actor())
    and a.source='import' and a.state='finalized' and a.started_at<=crew.run_segments.started_at
    and a.ended_at>=crew.run_segments.ended_at));
grant create on schema crew_league to ne_crew_judge;
set local role ne_crew_judge;
create function crew_league.choice(aid uuid,share boolean) returns void language plpgsql security definer
  set search_path = pg_catalog, pg_temp as $$
begin
  update crew.activities set board_choice=share where id=aid and member_id=crew.actor()
    and state='finalized' and share is not null;
  if not found then raise sqlstate 'PT404' using message='Activity unavailable'; end if;
end $$;

-- The private server computes these summaries from a complete GPX recording.
-- The browser cannot supply scores or call internal operation names. No raw
-- fixes, file text, location names or metadata enter the database.
create function crew_league.import_result(aid uuid,p jsonb) returns void language plpgsql security definer
  set search_path = pg_catalog, pg_temp as $$
begin
  if not exists (select from crew.activities a where a.id=aid and a.member_id=crew.actor()
      and a.state='finalized' and a.source='import' and a.ended_at<=now()) then
    raise sqlstate 'PT400' using message='Recording unavailable';
  end if;
  if exists(select from crew.activity_metrics where activity_id=aid) then return; end if;
  if exists(select from crew.activities a join crew.activities b on b.member_id=a.member_id
      join crew.activity_metrics m on m.activity_id=b.id and m.quality='validated'
      where a.id=aid and b.id<>a.id and a.started_at < b.ended_at and a.ended_at > b.started_at) then
    raise sqlstate 'PT409' using message='Overlapping recording';
  end if;
  insert into crew.run_segments(activity_id,sequence,kind,started_at,ended_at,distance_m,vertical_m,confidence,verified_mps)
    select aid,i-1,s->>'kind',(s->>'start')::timestamptz,(s->>'end')::timestamptz,
      (s->>'distance')::float8,(s->>'vertical')::float8,(s->>'confidence')::real,(s->>'peak')::float8
    from jsonb_array_elements(p->'segments') with ordinality as r(s,i);
  insert into crew.activity_metrics(activity_id,distance_m,vertical_down_m,vertical_up_m,moving_seconds,
    max_speed_mps,run_count,quality,algorithm_version,waves)
  select aid,coalesce(sum(distance_m),0),coalesce(sum(vertical_m) filter(where kind='downhill'),0),
    coalesce(sum(vertical_m) filter(where kind='uphill'),0),(p->>'seconds')::int,max(verified_mps),
    count(*) filter(where kind='downhill'),'validated','gpx-v1',(p->>'waves')::int
    from crew.run_segments where activity_id=aid;
  perform crew_league.choice(aid,(p->>'share')::boolean);
end $$;

-- Publish only per-day facts. Never return IDs of anyone else's activities,
-- run times, GPS, manual scores, reported max_speed_mps or unconfirmed peaks.
create function crew_league.days() returns jsonb language sql stable security definer
  set search_path = pg_catalog, pg_temp set row_security = on as $$
  with validated as (
    select a.member_id, (a.started_at at time zone 'America/New_York')::date as day,
      (a.board_choice and crew_league.shared(a.member_id,true)) as shared,
      a.sport::text in ('ski','snowboard') as ride, a.sport::text='touring' as tour,
      a.sport::text='surf' as surf, m.vertical_down_m, m.run_count, m.moving_seconds, m.waves,
      r.peak, r.ascent, r.early
    from crew.activities a join crew.activity_metrics m on m.activity_id=a.id
    left join lateral (
      select max(s.verified_mps) filter (where s.kind='downhill' and s.confidence>=0.85) peak,
        sum(s.vertical_m) filter (where s.kind='uphill' and s.confidence>=0.85) ascent,
        bool_or(s.kind='uphill' and s.vertical_m>0 and s.confidence>=0.85 and
             (s.started_at at time zone 'America/New_York')::time < time '07:00') early
      from crew.run_segments s where s.activity_id=a.id and s.started_at>=a.started_at and s.ended_at<=a.ended_at
    ) r on true
    where a.state='finalized' and a.ended_at<=now() and a.source<>'manual' and m.quality='validated'
  ), days as (
    select member_id,day,personal,
      coalesce(sum(vertical_down_m) filter(where ride),0) as descent,
      coalesce(max(peak) filter(where ride),0) as speed,
      coalesce(sum(run_count) filter(where ride),0) as runs,
      coalesce(sum(ascent) filter(where tour),0) as uphill,
      coalesce(bool_or(early) filter(where tour),false) as dawn,
      count(*) filter(where surf) as sessions,
      coalesce(sum(waves) filter(where surf),0) as waves,
      coalesce(sum(moving_seconds) filter(where surf),0) as water
    from validated cross join (values(true),(false)) as scope(personal)
    where (personal and member_id=crew.actor()) or (not personal and shared)
    group by member_id,day,personal
  )
  select coalesce(jsonb_agg(to_jsonb(d) order by d.day),'[]') from days d
$$;
revoke all on function crew_league.days(),crew_league.choice(uuid,boolean),crew_league.import_result(uuid,jsonb) from public;
grant execute on function crew_league.days(),crew_league.choice(uuid,boolean),crew_league.import_result(uuid,jsonb) to ne_crew_runtime;
reset role;
revoke create on schema crew_league from ne_crew_judge;

-- Explicit projection, no base64 payload per player on board refresh. Photos
-- are read one at a time on demand under the same profile/blocked-user RLS.
create function crew_league.snapshot() returns jsonb language sql stable security invoker
  set search_path = pg_catalog, pg_temp as $$
  select jsonb_build_object(
    'now',now(),'self',crew.actor(),'days',crew_league.days(),
    'stakes',coalesce((select banner from crew_league.stakes where season=
      extract(year from (now() at time zone 'America/New_York') - interval '6 months')),''),
    'profiles',coalesce((select jsonb_agg(jsonb_build_object(
      'id',member_id,'name',display_name,'photo',avatar_rgb is not null,
      'sports',sports,'mountain',crew.canonical(home_mountain_id),'spot',home_spot_id,'title',equipped,
      'shared',visibility::text='roster','competing',visibility::text='roster' and not off_board)
      order by lower(display_name),member_id) from crew.profiles
      where member_id=crew.actor() or visibility::text='roster'),'[]'))
$$;

alter function crew.command(text,jsonb) rename to command_v2;
create function crew.command(op text,p jsonb) returns jsonb language plpgsql security invoker
  set search_path = pg_catalog, pg_temp as $$
declare
  me uuid := crew.actor();
  answer jsonb;
  aid uuid;
  season_year int := extract(year from (now() at time zone 'America/New_York') - interval '6 months');
begin
  if me is null or not crew_league.together(me) then raise insufficient_privilege; end if;
  case op
    when 'league-snapshot' then return crew_league.snapshot();
    when 'league-photo' then
      select jsonb_build_object('photo',avatar_rgb) into answer from crew.profiles
        where member_id=(p->>'id')::uuid and (member_id=me or visibility::text='roster');
    when 'league-profile' then
      perform crew.command_v2('save-profile',(p - 'crew_id') || jsonb_build_object(
        'home_mountain_id',crew.canonical(p->>'home_mountain_id'),
        'visibility',case when (p->>'share')::boolean then 'roster' else 'private' end));
      update crew.profiles t set off_board=(p->>'off_board')::boolean or not (p->>'share')::boolean,
        equipped=p->>'equipped' where member_id=me returning to_jsonb(t) into answer;
    when 'league-entries' then
      return (select coalesce(jsonb_agg(to_jsonb(entry) order by entry.started_at desc,entry.id desc),'[]') from (
        select a.id,a.sport,a.started_at,coalesce(a.board_choice,false) as shared,coalesce(m.quality,'unverified') quality,
          m.vertical_down_m,m.vertical_up_m,m.run_count,m.waves,m.moving_seconds
        from crew.activities a left join crew.activity_metrics m on a.id=m.activity_id
        where a.member_id=me and a.state='finalized'
          and (p->>'before' is null or (a.started_at,a.id)<((p->>'before')::timestamptz,(p->>'id')::uuid))
        order by a.started_at desc,a.id desc limit 25) entry);
    when 'league-choice' then
      perform crew_league.choice((p->>'id')::uuid,(p->>'share')::boolean);
      return '{"ok":true}';
    when 'league-import' then
      aid := (crew.save_activity(jsonb_build_object('client_activity_id',p->>'key','sport',p->>'sport',
        'started_at',p->>'start','ended_at',p->>'end','source','import','timezone','America/New_York'))->>'id')::uuid;
      perform crew_league.import_result(aid,p);
      return jsonb_build_object('id',aid);
    when 'league-stakes' then
      if season_year<>(p->>'season')::int then raise sqlstate 'PT409' using message='New season'; end if;
      insert into crew_league.stakes as t(season,author_id,banner) values (season_year,me,p->>'banner')
        on conflict (season) do update set banner=excluded.banner,updated_at=now()
        where t.author_id=me and t.banner=p->>'previous' returning jsonb_build_object('ok',true) into answer;
      if not found then raise sqlstate 'PT409' using message='Stakes changed'; end if;
    when 'league-checkin' then
      if not crew_league.shared(me,false) then raise sqlstate 'PT403' using message='Choose Crew visibility first'; end if;
      insert into crew.condition_reports(author_id,mountain_id,elevation_band,area,trail_ref,surface,snow_cm,
          wind,sight,lift_minutes,note,observed_at,expires_at,visibility,submission)
        values(me,p->>'mountain',p->>'band',p->>'area',p->>'trail',p->>'surface',(p->>'cm')::real,
          p->>'wind',p->>'sight',(p->>'lift')::int,p->>'note',now(),now()+interval '6 hours',
          'roster',(p->>'key')::uuid) on conflict (author_id,submission) where submission is not null do nothing;
      return '{"ok":true}';
    when 'league-reports' then
      return (select coalesce(jsonb_agg(to_jsonb(entry) order by entry.observed_at desc,entry.id),'[]') from (
        select id,author_id,canonical_place_id as mountain,elevation_band as band,area,trail_ref as trail,
          surface,snow_cm as cm,wind,sight,lift_minutes as lift,note,observed_at,expires_at
        from crew.condition_reports where submission is not null and visibility::text='roster' and observed_at<=now() and expires_at>now()
          and crew_league.shared(author_id,false)
          and (p->>'mountain' is null or canonical_place_id=crew.canonical(p->>'mountain'))
        order by observed_at desc,id limit 100) entry);
    when 'export' then
      if p->>'section'='season_stakes' then
        return (with page as (select * from crew_league.stakes where author_id=me
          and season::text>coalesce(p->>'after','') order by season limit 25)
        select jsonb_build_object('section','season_stakes','items',coalesce(jsonb_agg(to_jsonb(t) order by season),'[]'),
          'next',case when count(*)=25 then max(season)::text end) from page t);
      end if;
      return crew.command_v2(op,p);
    else return crew.command_v2(op,p);
  end case;
  if answer is null then raise sqlstate 'PT404' using message='Unavailable'; end if;
  return answer;
end $$;
revoke all on function crew.command(text,jsonb),crew_league.snapshot() from public;
grant execute on function crew.command(text,jsonb),crew_league.snapshot() to ne_crew_runtime;
commit;
