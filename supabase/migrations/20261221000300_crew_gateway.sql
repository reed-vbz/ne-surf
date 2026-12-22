begin;
-- Spatial routines use SQL-standard bodies. Names bind at migration time,
-- including on a Supabase project with an existing extension schema.
do $$
begin
  perform set_config('search_path',format('pg_catalog,crew,%I,pg_temp',(
    select n.nspname from pg_extension e join pg_namespace n on e.extnamespace=n.oid
    where e.extname='postgis')),true);
end $$;
create function crew.point_xy(pair jsonb) returns geometry language sql immutable strict
  return st_setsrid(st_makepoint((pair->>0)::float8,(pair->>1)::float8),4326);
create function crew.line_xy(points jsonb) returns geometry language sql immutable strict
  begin atomic
    select st_makeline(crew.point_xy(p) order by i)
      from jsonb_array_elements(points) with ordinality as pts(p,i);
  end;
create function crew.length_m(line geometry) returns double precision language sql immutable strict
  return st_length(line::geography);
create function crew.coordinates(g geometry) returns jsonb language sql immutable strict
  return st_asgeojson(g,9,0)::jsonb->'coordinates';
set local search_path = pg_catalog, pg_temp;

-- Members can only supply their own idempotency key, never the owner UUID.
-- Preserve the original immutable record on retries. A different payload
-- with a reused key is a conflict, not a second insert or a silent overwrite.
create function crew.save_activity(p jsonb) returns jsonb language plpgsql as $$
declare
  a crew.activities%rowtype;
  actor uuid := crew.actor();
  client_key uuid := (p->>'client_activity_id')::uuid;
  stop_at timestamptz := (p->>'ended_at')::timestamptz;
  scope crew.audience := coalesce(p->>'visibility','private')::crew.audience;
  opt_in boolean := coalesce((p->>'leaderboard_opt_in')::boolean,false);
begin
  insert into crew.activities as t(member_id,client_activity_id,sport,place_id,started_at,ended_at,
      timezone,source,state,visibility,crew_id,leaderboard_opt_in)
    values(actor,client_key,(p->>'sport')::crew.sport,p->>'place_id',(p->>'started_at')::timestamptz,
      stop_at,p->>'timezone',p->>'source',case when stop_at is null then 'recording' else 'finalized' end,
      scope,(p->>'crew_id')::uuid,opt_in)
    on conflict (member_id,client_activity_id) do nothing returning t.* into a;
  if not found then
    select * into strict a from crew.activities where member_id=actor and client_activity_id=client_key;
    if (a.sport::text,a.place_id::text,a.started_at,a.ended_at,a.timezone,a.source,a.visibility,a.crew_id,a.leaderboard_opt_in)
        is distinct from (p->>'sport',p->>'place_id',(p->>'started_at')::timestamptz,stop_at,p->>'timezone',
          p->>'source',scope,(p->>'crew_id')::uuid,opt_in) then
      raise sqlstate 'PT409' using message='Activity key already in use';
    end if;
  end if;
  return to_jsonb(a);
end $$;

create function crew.save_chunk(p jsonb) returns jsonb language plpgsql as $$
declare
  aid uuid := (p->>'activity_id')::uuid;
  seq integer := (p->>'sequence')::integer;
  start_time timestamptz := (p->>'started_at')::timestamptz;
  end_time timestamptz := (p->>'ended_at')::timestamptz;
  n integer := (p->>'sample_count')::integer;
  digest text := p->>'checksum';
  existing crew.track_chunks%rowtype;
begin
  if not exists (select from crew.activities where id=aid and member_id=crew.actor()
        and started_at<=start_time and (ended_at is null or ended_at>=end_time)) then
    raise sqlstate 'PT404' using message='Activity interval unavailable';
  end if;
  insert into crew.track_chunks(activity_id,sequence,object_path,sample_count,started_at,ended_at,checksum)
    values (aid,seq,crew.actor()::text || '/' || aid::text || '/' || seq::text || '/' || digest,n,start_time,end_time,digest)
    on conflict (activity_id,sequence) do nothing returning * into existing;
  if not found then
    select * into strict existing from crew.track_chunks where activity_id=aid and sequence=seq;
    if (existing.sample_count,existing.started_at,existing.ended_at,existing.checksum)
       is distinct from (n,start_time,end_time,digest) then
      raise sqlstate 'PT409' using message='Chunk key already in use';
    end if;
  end if;
  return to_jsonb(existing)-'object_path';
end $$;

-- Export in bounded pages. The fixed union is intentionally narrower than
-- normal read access: shared items authored by other people are excluded.
-- No Blob secrets, session material or account binding is exportable.
create function crew.export_page(section text, after_key text) returns jsonb language sql stable as $$
  with owned as (
    select 'profiles' part, member_id::text k, to_jsonb(v) item from crew.profiles v where member_id=crew.actor()
    union all select 'friendships', member_low::text||member_high::text,to_jsonb(v) from crew.friendships v
      where crew.actor() in (member_low,member_high)
    union all select 'blocks',blocked_id::text,to_jsonb(v) from crew.blocks v where blocker_id=crew.actor()
    union all select 'crews',id::text,to_jsonb(v) from crew.crews v where owner_id=crew.actor()
    union all select 'crew_members',crew_id::text||member_id::text,to_jsonb(v) from crew.crew_members v
      where member_id=crew.actor() or crew.group_owner(crew_id)=crew.actor()
    union all select 'activities',id::text,to_jsonb(v) from crew.activities v where member_id=crew.actor()
    union all select 'activity_metrics',activity_id::text,to_jsonb(v) from crew.activity_metrics v
      where crew.owns_activity(activity_id)
    union all select 'activity_participants',activity_id::text||member_id::text,to_jsonb(v) from crew.activity_participants v
      where crew.actor() in (owner_id,member_id)
    union all select 'run_segments',id::text,to_jsonb(v) from crew.run_segments v where crew.owns_activity(activity_id)
    union all select 'track_chunks',activity_id::text||':'||sequence::text,to_jsonb(v)-'object_path' from crew.track_chunks v
      where crew.owns_activity(activity_id)
    union all select 'track_geometries',id::text,to_jsonb(v)-'geom'||jsonb_build_object('coordinates',crew.coordinates(geom))
      from crew.track_geometries v where crew.owns_activity(activity_id)
    union all select 'collections',id::text,to_jsonb(v) from crew.collections v where owner_id=crew.actor()
    union all select 'pins',id::text,to_jsonb(v)-'location'||jsonb_build_object('location',crew.coordinates(location))
      from crew.pins v where owner_id=crew.actor()
    union all select 'routes',id::text,to_jsonb(v)-'geom'||jsonb_build_object('points',crew.coordinates(geom))
      from crew.routes v where owner_id=crew.actor()
    union all select 'route_points',route_id::text||':'||sequence::text,
      to_jsonb(v)-'location'||jsonb_build_object('location',crew.coordinates(location))
      from crew.route_points v where exists(select from crew.routes r where r.id=v.route_id and r.owner_id=crew.actor())
    union all select 'condition_reports',id::text,to_jsonb(v) from crew.condition_reports v where author_id=crew.actor()
    union all select 'daily_activity_totals',id::text,to_jsonb(v) from crew.daily_activity_totals v where member_id=crew.actor()
    union all select 'heatmap_cells',resolution::text||':'||cell_id,to_jsonb(v) from crew.heatmap_cells v where member_id=crew.actor()
  ), page as (select k,item from owned where part=section and k collate "C" > coalesce(after_key,'')
              order by k collate "C" limit 25)
  select jsonb_build_object('section',section,'items',coalesce(jsonb_agg(item order by k collate "C"),'[]'),
    'next',case when count(*) = 25 then max(k collate "C") end) from page
$$;

-- No table/column names or SQL fragments come from the request.
create function crew.command(op text,p jsonb) returns jsonb language plpgsql as $$
declare
  me uuid := crew.actor();
  other uuid := (p->>'member_id')::uuid;
  gid uuid := (p->>'crew_id')::uuid;
  aid uuid := (p->>'activity_id')::uuid;
  scope crew.audience := coalesce(p->>'visibility','private')::crew.audience;
  answer jsonb;
  rid uuid;
  finish_at timestamptz;
  finalized crew.activities%rowtype;
begin
  if me is null then raise insufficient_privilege; end if;
  case op
    when 'enroll','me' then
      return jsonb_build_object('member_id',me);
    when 'profile' then
      select to_jsonb(t) into answer from crew.profiles t where member_id=coalesce(other,me);
    when 'save-profile' then
      insert into crew.profiles as t(member_id,display_name,bio,home_mountain_id,home_spot_id,sports,visibility,crew_id)
        values (me,p->>'display_name',coalesce(p->>'bio',''),p->>'home_mountain_id',p->>'home_spot_id',
          array(select jsonb_array_elements_text(p->'sports')::crew.sport),scope,gid)
        on conflict (member_id) do update set
          display_name=excluded.display_name,bio=excluded.bio,home_mountain_id=excluded.home_mountain_id,
          home_spot_id=excluded.home_spot_id,sports=excluded.sports,visibility=excluded.visibility,
          crew_id=excluded.crew_id,updated_at=now()
        returning to_jsonb(t) into answer;
    when 'request-friend' then
      insert into crew.friendships as t(member_low,member_high,requested_by)
        values (least(me,other),greatest(me,other),me) returning to_jsonb(t) into answer;
    when 'accept-friend' then
      update crew.friendships t set status='accepted',accepted_at=now()
        where member_low=least(me,other) and member_high=greatest(me,other) and requested_by=other
        returning to_jsonb(t) into answer;
    when 'remove-friend' then
      delete from crew.friendships where member_low=least(me,other) and member_high=greatest(me,other)
        returning jsonb_build_object('ok',true) into answer;
    when 'friends' then
      return (select coalesce(jsonb_agg(to_jsonb(f) order by f.requested_at desc),'[]') from crew.friendships f);
    when 'block' then
      -- Do not reinstate an owner/member invitation merely by lifting a block.
      delete from crew.crew_members where (member_id=me and crew.group_owner(crew_id)=other)
        or (member_id=other and crew.group_owner(crew_id)=me);
      delete from crew.activity_participants where (member_id,owner_id) in ((me,other),(other,me));
      delete from crew.friendships where member_low=least(me,other) and member_high=greatest(me,other);
      insert into crew.blocks(blocker_id,blocked_id) values (me,other) on conflict do nothing;
      return jsonb_build_object('ok',true);
    when 'unblock' then
      delete from crew.blocks where blocker_id=me and blocked_id=other;
      return jsonb_build_object('ok',true);
    when 'create-crew' then
      insert into crew.crews as t(owner_id,name) values(me,p->>'name') returning to_jsonb(t) into answer;
    when 'invite-to-crew' then
      insert into crew.crew_members as t(crew_id,member_id) values(gid,other) returning to_jsonb(t) into answer;
    when 'accept-crew' then
      update crew.crew_members t set status='accepted',accepted_at=now()
        where crew_id=gid and member_id=me returning to_jsonb(t) into answer;
    when 'leave-crew' then
      delete from crew.crew_members where crew_id=gid and member_id=coalesce(other,me)
        returning jsonb_build_object('ok',true) into answer;
    when 'report' then
      insert into crew.condition_reports as t(author_id,mountain_id,trail_ref,elevation_band,surface,
          snow_cm,visibility_m,note,observed_at,expires_at,visibility,crew_id)
        values (me,p->>'mountain_id',p->>'trail_ref',p->>'elevation_band',p->>'surface',
          (p->>'snow_cm')::real,(p->>'visibility_m')::integer,coalesce(p->>'note',''),
          (p->>'observed_at')::timestamptz,(p->>'observed_at')::timestamptz+interval '6 hours',scope,gid)
        returning to_jsonb(t) into answer;
    when 'reports' then
      return (select coalesce(jsonb_agg(to_jsonb(t) order by t.observed_at desc),'[]') from (
        select * from crew.condition_reports where canonical_place_id=crew.canonical(p->>'mountain_id')
          and expires_at>now() and observed_at<=now() order by observed_at desc limit 100) t);
    when 'save-activity' then return crew.save_activity(p);
    when 'finalize-activity' then
      -- The identity lock serializes the end of a recording with its last chunk.
      finish_at := (p->>'ended_at')::timestamptz;
      select * into finalized from crew.activities where id=aid and member_id=me;
      if not found then raise sqlstate 'PT404' using message='Activity unavailable'; end if;
      if finalized.state='finalized' then
        if (finalized.ended_at,finalized.visibility,finalized.crew_id,finalized.leaderboard_opt_in)
          is distinct from (finish_at,scope,gid,coalesce((p->>'leaderboard_opt_in')::boolean,false)) then
          raise sqlstate 'PT409' using message='Activity already finalized';
        end if;
      else
        if finish_at is null or finish_at < finalized.started_at or exists(
          select from crew.track_chunks where activity_id=aid and ended_at>finish_at) then
          raise sqlstate 'PT400' using message='Invalid activity interval';
        end if;
        update crew.activities set ended_at=finish_at,state='finalized',visibility=scope,crew_id=gid,
            leaderboard_opt_in=coalesce((p->>'leaderboard_opt_in')::boolean,false)
          where id=aid and member_id=me returning * into strict finalized;
      end if;
      return to_jsonb(finalized)-'client_activity_id';
    when 'activity' then
      select to_jsonb(t)-'client_activity_id' into answer from crew.activities t where id=aid;
    when 'save-chunk' then return crew.save_chunk(p);
    when 'invite-participant' then
      insert into crew.activity_participants as t(activity_id,owner_id,member_id)
        values(aid,me,other) returning to_jsonb(t) into answer;
    when 'accept-participant' then
      update crew.activity_participants t set status='accepted',accepted_at=now()
        where activity_id=aid and member_id=me returning to_jsonb(t) into answer;
    when 'remove-participant' then
      delete from crew.activity_participants where activity_id=aid and member_id=coalesce(other,me)
        returning jsonb_build_object('ok',true) into answer;
    when 'save-pin' then
      insert into crew.pins as t(owner_id,place_id,collection_id,location,category,note,visibility,crew_id)
        values(me,p->>'place_id',(p->>'collection_id')::uuid,crew.point_xy(p->'location'),
          p->>'category',coalesce(p->>'note',''),scope,gid)
        returning to_jsonb(t)-'location'||jsonb_build_object('location',crew.coordinates(t.location)) into answer;
    when 'pin' then
      select to_jsonb(t)-'location'||jsonb_build_object('location',crew.coordinates(t.location))
        into answer from crew.pins t where id=(p->>'id')::uuid;
    when 'save-route' then
      insert into crew.routes as t(owner_id,place_id,name,geom,distance_m,ascent_m,descent_m,visibility,crew_id)
        select me,p->>'place_id',p->>'name',line,crew.length_m(line),
          (p->>'ascent_m')::float8,(p->>'descent_m')::float8,scope,gid
        from (select crew.line_xy(p->'points') as line) xy
        returning t.id,to_jsonb(t)-'geom'||jsonb_build_object('points',crew.coordinates(t.geom)) into rid,answer;
      insert into crew.route_points(route_id,sequence,location)
        select rid,i-1,crew.point_xy(pair) from jsonb_array_elements(p->'points') with ordinality coords(pair,i);
    when 'route' then
      select to_jsonb(t)-'geom'||jsonb_build_object('points',crew.coordinates(t.geom))
        into answer from crew.routes t where id=(p->>'id')::uuid;
    when 'leaderboard' then
      return (select coalesce(jsonb_agg(to_jsonb(s) order by case when p->>'sport'='surf' then s.distance_m else s.vertical_down_m end desc,s.member_id),'[]') from (
        select member_id,sum(runs) as runs,sum(distance_m) as distance_m,sum(vertical_down_m) as vertical_down_m,
          sum(moving_seconds) as moving_seconds,count(distinct local_date) as days
        from crew.daily_activity_totals where sport=(p->>'sport')::crew.sport
          and visibility=scope and scope <> 'private' and crew_id is not distinct from gid
          and local_date between (p->>'from')::date and (p->>'through')::date
          and (p->>'place_id' is null or canonical_place_id=crew.canonical(p->>'place_id'))
        group by member_id order by case when p->>'sport'='surf' then sum(distance_m) else sum(vertical_down_m) end desc,
          member_id limit 100) s);
    when 'export' then return crew.export_page(p->>'section',p->>'after');
    when 'delete' then
      if other is distinct from me or p->>'confirm' is distinct from 'DELETE MY CREW DATA' then
        raise sqlstate 'PT400' using message='Confirmation required';
      end if;
      delete from crew.member_identities where id=me returning jsonb_build_object('ok',true) into answer;
    else raise sqlstate 'PT400' using message='Unknown operation';
  end case;
  if answer is null then raise sqlstate 'PT404' using message='Unavailable'; end if;
  return answer;
end $$;

revoke all on all functions in schema crew from public;
grant execute on all functions in schema crew to ne_crew_runtime;
-- Only a separate trusted processor can validate metrics and rebuild a day.
-- This is an invoker routine, with no elevated privileges and no API grant.
-- In the same transaction as validation, recompute rather than append on retry.
create function crew.rebuild_day(target uuid, day_key date) returns void
  language plpgsql security invoker set search_path = pg_catalog, pg_temp as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(target::text,1));
  delete from crew.daily_activity_totals where member_id=target and local_date=day_key;
  insert into crew.daily_activity_totals(member_id,local_date,sport,canonical_place_id,visibility,
    crew_id,runs,distance_m,vertical_down_m,moving_seconds)
  select target,day_key,a.sport,a.canonical_place_id,scope.audience,scope.group_id,
    sum(m.run_count),sum(m.distance_m),sum(m.vertical_down_m),sum(m.moving_seconds)
  from crew.activities a join crew.activity_metrics m on m.activity_id=a.id
  cross join lateral (
    select 'private'::crew.audience as audience, null::uuid as group_id
    union all select a.visibility,a.crew_id where a.leaderboard_opt_in
      and (a.visibility='friends' or (a.visibility='crew' and a.crew_id is not null))
  ) scope
  where a.member_id=target and a.local_date=day_key and a.state='finalized' and m.quality='validated'
  group by a.sport,a.canonical_place_id,scope.audience,scope.group_id;
end $$;
revoke all on function crew.rebuild_day(uuid,date) from public,ne_crew_runtime,ne_crew_guard,ne_crew_gateway;

-- Only the definer below can touch the member tables. It is deliberately
-- a restricted role with no table ownership, no login and no BYPASSRLS.
grant create on schema crew_api to ne_crew_runtime;
set local role ne_crew_runtime;
create function crew_api.request(p_subject text,p_op text,p_data jsonb) returns jsonb
  language plpgsql volatile security definer
  set search_path = pg_catalog, pg_temp set row_security = on as $$
declare
  actor uuid;
  answer jsonb;
begin
  if p_subject is null or p_subject !~ '^[0-9a-f]{64}$' or p_op is null or
     jsonb_typeof(p_data) is distinct from 'object' then
    raise sqlstate 'PT400' using message='Invalid request';
  end if;
  perform set_config('ne_crew.member_id','',true);
  perform set_config('ne_crew.subject',p_subject,true);
  -- Serialize writes for one account, including enrollment vs deletion.
  -- Invalid or expired sessions never reach this trusted call.
  perform pg_advisory_xact_lock(hashtextextended(p_subject,0));
  if p_op = 'enroll' then
    insert into crew.member_identities(account_subject) values(p_subject)
      on conflict(account_subject) do nothing;
  end if;
  select id into actor from crew.member_identities where account_subject=p_subject;
  if actor is null then raise sqlstate 'PT404' using message='No Crew enrollment'; end if;
  perform set_config('ne_crew.member_id',actor::text,true);
  answer := crew.command(p_op,p_data);
  perform set_config('ne_crew.member_id','',true);
  perform set_config('ne_crew.subject','',true);
  return answer;
end $$;
revoke all on function crew_api.request(text,text,jsonb) from public;
grant execute on function crew_api.request(text,text,jsonb) to ne_crew_gateway;
reset role;
revoke create on schema crew_api from ne_crew_runtime;
-- Only expose crew_api via PostgREST, never crew. The authenticator may
-- switch to the gateway role only with a properly signed server credential.
do $$
declare r name;
begin
  for r in select rolname from pg_roles where rolname in ('anon','authenticated','service_role') loop
    execute format('revoke all privileges on schema crew, crew_api from %I',r);
    execute format('revoke all privileges on all tables in schema crew from %I',r);
    execute format('revoke all privileges on all functions in schema crew,crew_api from %I',r);
  end loop;
  if exists(select from pg_roles where rolname='authenticator') then
    grant ne_crew_gateway to authenticator;
  end if;
end $$;
commit;
