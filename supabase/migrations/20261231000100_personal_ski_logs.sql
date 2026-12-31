-- Open registration is separate from membership of the original private league.
-- The verified server supplies the namespace. A request body can never choose it.
begin;
set local lock_timeout = '5s';
set local search_path = pg_catalog, pg_temp;

alter table crew.member_identities add column personal boolean not null default false;
create index activity_log_member_time on crew.activities(member_id,started_at desc,id desc)
  where state = 'finalized';

grant create on schema crew_league to ne_crew_guard;
set local role ne_crew_guard;
create or replace function crew_league.join_member() returns trigger language plpgsql security definer
  set search_path = pg_catalog, pg_temp as $$
begin
  if not new.personal then
    insert into crew_league.members(member_id,joined_at) values(new.id,new.created_at);
  end if;
  return new;
end $$;
create or replace function crew_league.together(m uuid) returns boolean language sql stable security definer
  set search_path = pg_catalog, pg_temp as $$
  select crew.actor() is not null and (
    m=crew.actor() or (
      not crew.blocked(crew.actor(),m) and
      exists(select from crew_league.members where member_id=crew.actor()) and
      exists(select from crew_league.members where member_id=m)
    )
  )
$$;
reset role;
revoke create on schema crew_league from ne_crew_guard;

-- Keep the original judge's overlap, validation, sharing and retry rules.
-- Only this non-login role can add a filtered peak on a validated import.
-- The existing insert policy still restricts it to the owner's activity.
grant insert(peak_elevation_m) on crew.activity_metrics to ne_crew_judge;
grant create on schema crew_league to ne_crew_judge;
set local role ne_crew_judge;
create or replace function crew_league.import_result(aid uuid,p jsonb) returns void language plpgsql security definer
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
    max_speed_mps,run_count,quality,algorithm_version,waves,peak_elevation_m)
  select aid,coalesce(sum(distance_m),0),coalesce(sum(vertical_m) filter(where kind='downhill'),0),
    coalesce(sum(vertical_m) filter(where kind='uphill'),0),(p->>'seconds')::int,max(verified_mps),
    count(*) filter(where kind='downhill'),'validated',
    case when p->>'peak_elevation_m' is null then 'gpx-v1' else 'snow-v2' end,
    (p->>'waves')::int,(p->>'peak_elevation_m')::double precision
    from crew.run_segments where activity_id=aid;
  perform crew_league.choice(aid,(p->>'share')::boolean);
end $$;
reset role;
revoke create on schema crew_league from ne_crew_judge;

-- Extend only the owner's paginated history. No track coordinates, device
-- identifiers or other members' individual runs leave the database here.
create function crew.ski_log(p jsonb) returns jsonb language sql stable security invoker
  set search_path = pg_catalog, pg_temp as $$
  select coalesce(jsonb_agg(to_jsonb(entry) order by entry.started_at desc,entry.id desc),'[]') from (
    select a.id,a.sport,a.started_at,a.ended_at,coalesce(a.board_choice,false) as shared,
      coalesce(m.quality,'unverified') quality,m.vertical_down_m,m.vertical_up_m,
      m.run_count,m.waves,m.moving_seconds,m.distance_m,
      case when m.quality='validated' then m.peak_elevation_m end as peak_elevation_m,
      case when m.quality='validated' then m.max_speed_mps end as max_speed_mps
    from crew.activities a left join crew.activity_metrics m on a.id=m.activity_id
    where a.member_id=(select crew.actor()) and a.state='finalized'
      and (p->>'before' is null or (a.started_at,a.id)<((p->>'before')::timestamptz,(p->>'id')::uuid))
    order by a.started_at desc,a.id desc limit 25
  ) entry
$$;

-- Retries with the same sport/start/end are idempotent. A different set of
-- scores for that key must produce a conflict, never a false "saved" receipt.
-- Compare server-computed segments. Do not persist or hash precise locations.
create function crew.saved_recording_matches(aid uuid,p jsonb) returns boolean
  language sql stable security invoker set search_path = pg_catalog, pg_temp as $$
  select exists (
    select from crew.activities a join crew.activity_metrics m on m.activity_id=a.id
    where a.id=aid and a.member_id=(select crew.actor()) and m.quality='validated'
      and (m.algorithm_version<>'snow-v2' or
        m.peak_elevation_m is not distinct from (p->>'peak_elevation_m')::double precision)
      and m.moving_seconds=(p->>'seconds')::integer and m.waves is not distinct from (p->>'waves')::integer
  ) and jsonb_array_length(p->'segments')=(select count(*) from crew.run_segments where activity_id=aid)
  and not exists (
    select from jsonb_array_elements(p->'segments') with ordinality as r(s,i)
    left join crew.run_segments t on t.activity_id=aid and t.sequence=i-1
    where t.id is null or
      (t.kind,t.started_at,t.ended_at,t.distance_m,t.vertical_m,t.confidence,t.verified_mps)
      is distinct from
      (s->>'kind',(s->>'start')::timestamptz,(s->>'end')::timestamptz,
       (s->>'distance')::float8,(s->>'vertical')::float8,(s->>'confidence')::real,(s->>'peak')::float8)
  )
$$;
revoke all on function crew.ski_log(jsonb),crew.saved_recording_matches(uuid,jsonb) from public;
grant execute on function crew.ski_log(jsonb),crew.saved_recording_matches(uuid,jsonb) to ne_crew_runtime;

-- Same API signature, restricted owner, advisory lock and transaction-local
-- RLS bindings. An older DB rejects the new subject prefix before enrollment.
grant create on schema crew_api to ne_crew_runtime;
set local role ne_crew_runtime;
create or replace function crew_api.request(p_subject text,p_op text,p_data jsonb) returns jsonb
  language plpgsql volatile security definer
  set search_path = pg_catalog, pg_temp set row_security = on as $$
declare
  actor uuid;
  answer jsonb;
  isolated boolean := left(p_subject,2)='p:';
  subject_key text := case when isolated then substring(p_subject from 3) else p_subject end;
begin
  if p_subject is null or subject_key !~ '^[0-9a-f]{64}$' or p_op is null or
     jsonb_typeof(p_data) is distinct from 'object' then
    raise sqlstate 'PT400' using message='Invalid request';
  end if;
  if isolated then
    if p_op not in ('enroll','me','profile','league-profile','league-photo','league-snapshot',
                    'league-entries','league-splits','league-import','export','delete') then
      raise sqlstate 'PT403' using message='Private account';
    end if;
    if p_op in ('league-profile','league-import') then
      if p_data->'share' is distinct from 'false'::jsonb then
        raise sqlstate 'PT403' using message='Private account';
      end if;
      p_data := p_data || '{"share":false,"off_board":true,"visibility":"private"}'::jsonb;
    end if;
  end if;

  perform set_config('ne_crew.member_id','',true);
  perform set_config('ne_crew.subject',subject_key,true);
  perform pg_advisory_xact_lock(hashtextextended(subject_key,0));
  -- First profile creation and enrollment succeed or roll back together.
  if p_op in ('enroll','league-profile') then
    insert into crew.member_identities(account_subject,personal) values(subject_key,isolated)
      on conflict(account_subject) do nothing;
  end if;
  select id into actor from crew.member_identities where account_subject=subject_key and personal=isolated;
  if actor is null then raise sqlstate 'PT404' using message='No Crew enrollment'; end if;
  perform set_config('ne_crew.member_id',actor::text,true);
  if p_op in ('league-import','league-profile') and p_data ? 'expected_actor' then
    -- The verified subject resolves the actor. The client's version check
    -- can only reject this transaction, never select a different owner.
    if p_op='league-profile' and p_data->>'expected_actor'='new' then
      if exists(select from crew.profiles where member_id=actor) then
        raise sqlstate 'PT412' using message='Profile already exists';
      end if;
    elsif p_data->>'expected_actor' is distinct from actor::text then
      raise sqlstate 'PT412' using message='Profile changed';
    elsif p_op='league-profile' and not exists(
      select from crew.profiles where member_id=actor and updated_at=(p_data->>'expected_updated')::timestamptz
    ) then
      raise sqlstate 'PT409' using message='Profile revision changed';
    end if;
    p_data := p_data - 'expected_actor' - 'expected_updated';
  end if;
  if isolated and ((p_op='profile' and coalesce(p_data->>'member_id',actor::text)<>actor::text)
      or (p_op='league-photo' and p_data->>'id' is distinct from actor::text)) then
    raise sqlstate 'PT404' using message='Unavailable';
  end if;
  if p_op='league-entries' then
    answer := crew.ski_log(p_data);
  elsif p_op='league-splits' then
    -- Even a shared score exposes no splits to a different rider. Unknown
    -- and inaccessible recordings produce the same response.
    select jsonb_agg(jsonb_build_object(
      'kind',s.kind,'started_at',s.started_at,'vertical_m',s.vertical_m,'distance_m',s.distance_m,
      'seconds',floor(extract(epoch from s.ended_at-s.started_at))::int,
      'verified_mps',case when s.kind='downhill' and s.confidence>=0.85 then s.verified_mps end
    ) order by s.sequence) into answer
    from crew.activities a join crew.activity_metrics m on m.activity_id=a.id
      join crew.run_segments s on s.activity_id=a.id
    where a.member_id=actor and a.id=(p_data->>'id')::uuid
      and a.state='finalized' and a.source='import' and m.quality='validated'
      and s.kind in ('downhill','uphill');
    if answer is null then raise sqlstate 'PT404' using message='Unavailable'; end if;
  else
    if p_op='league-import' and not exists(select from crew.profiles where member_id=actor) then
      raise sqlstate 'PT404' using message='Save a profile first';
    end if;
    answer := crew.command(p_op,p_data);
    if p_op='league-import' and crew.saved_recording_matches((answer->>'id')::uuid,p_data) is not true then
      raise sqlstate 'PT409' using message='Conflicting recording';
    end if;
  end if;
  perform set_config('ne_crew.member_id','',true);
  perform set_config('ne_crew.subject','',true);
  return answer;
end $$;
revoke all on function crew_api.request(text,text,jsonb) from public;
grant execute on function crew_api.request(text,text,jsonb) to ne_crew_gateway;
reset role;
revoke create on schema crew_api from ne_crew_runtime;
commit;
