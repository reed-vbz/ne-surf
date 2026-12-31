-- A private arcade record. No write path from this module to activities,
-- recorded speeds, positions, membership, or competitive real-world scores.
begin;
set local lock_timeout='4s';
create table crew.ride_profiles (
  member_id uuid primary key references crew.member_identities(id) on delete cascade,
  revision integer not null default 1 check (revision>0),
  sport text not null check (sport in ('ski','board')),
  stance text not null check (stance in ('regular','goofy')),
  shell smallint not null check (shell between 0 and 7),
  pants smallint not null check (pants between 0 and 5),
  helmet smallint not null check (helmet between 0 and 5),
  lens smallint not null check (lens between 0 and 4)
);
create table crew.ride_bests (
  member_id uuid not null references crew.member_identities(id) on delete cascade,
  mountain text not null check (mountain ~ '^[a-z0-9][a-z0-9_-]{0,119}$'),
  course text not null check (course ~ '^[a-z0-9]{1,8}$'),
  sport text not null check (sport in ('ski','board')),
  mode text not null check (mode in ('explore','gates')),
  time_ms integer not null check (time_ms between 1 and 86400000),
  gates smallint not null check (gates between 0 and 90),
  hits smallint not null check (hits between 0 and gates),
  points integer not null check (points between 100*hits and 316*hits),
  medals smallint not null check (medals=case when gates=0 then 0 when gates=hits then 3
    when hits*4>=gates*3 then 2 when hits*5>=gates*2 then 1 else 0 end),
  earned_at timestamptz not null default now(),
  primary key (member_id,mountain,course,sport,mode),
  check ((mode='gates')=(gates>0))
);
alter table crew.ride_profiles enable row level security;
alter table crew.ride_profiles force row level security;
alter table crew.ride_bests enable row level security;
alter table crew.ride_bests force row level security;
revoke all on crew.ride_profiles,crew.ride_bests from public, ne_crew_gateway;
grant select,insert,update on crew.ride_profiles,crew.ride_bests to ne_crew_runtime;
create policy own_rider on crew.ride_profiles for all to ne_crew_runtime
  using (member_id=(select crew.actor())) with check (member_id=(select crew.actor()));
create policy own_rides on crew.ride_bests for all to ne_crew_runtime
  using (member_id=(select crew.actor())) with check (member_id=(select crew.actor()));

-- Reuse the existing verified subject lookup and its account transaction
-- lock, including personal/legacy separation. Loading never creates an account.
grant create on schema crew_api to ne_crew_runtime;
set local role ne_crew_runtime;
create function crew_api.ride(p_subject text,p_op text,p_data jsonb) returns jsonb
language plpgsql volatile security definer
set search_path = pg_catalog, pg_temp set row_security = on as $$
declare
  me uuid;
  mountain_key text:=p_data->>'mountain';
  suit jsonb:=p_data->'outfit';
  score jsonb:=p_data->'result';
  rider_name text;
  existing crew.ride_profiles%rowtype;
  answer jsonb;
begin
  if p_op is null or p_op not in ('ride-load','ride-equip','ride-finish','ride-export')
     or jsonb_typeof(p_data) is distinct from 'object'
     or (p_op<>'ride-export' and (mountain_key is null or mountain_key !~ '^[a-z0-9][a-z0-9_-]{0,119}$'))
     or octet_length(p_data::text)>2048 then
    raise sqlstate 'PT400' using message='Invalid game request';
  end if;
  me := (crew_api.request(p_subject,'me','{}')->>'member_id')::uuid;
  perform set_config('ne_crew.member_id',me::text,true);
  if p_op='ride-export' then
    -- Keep the account export paged, scoped and independent of the stats tables.
    if p_data->>'section'='ride_profiles' then
      select jsonb_build_object('section','ride_profiles','next',null,
        'items',coalesce(jsonb_agg(to_jsonb(p)-'member_id'),'[]'::jsonb))
        into answer from crew.ride_profiles p where member_id=me;
    elsif p_data->>'section'='ride_bests' then
      with page as (
        select to_jsonb(b)-'member_id' as item, (mountain||'/'||course||'/'||sport||'/'||mode) collate "C" as k
        from crew.ride_bests b where member_id=me
        and (mountain||'/'||course||'/'||sport||'/'||mode) collate "C" > coalesce(p_data->>'after','')
        order by k limit 25
      ) select jsonb_build_object('section','ride_bests',
          'next',case when count(*)=25 then max(k) end,
          'items',coalesce(jsonb_agg(item order by k),'[]'::jsonb))
        into answer from page;
    else raise sqlstate 'PT400' using message='Invalid section';
    end if;
    perform set_config('ne_crew.member_id','',true);
    return answer;
  end if;
  select display_name into rider_name from crew.profiles where member_id=me;
  if rider_name is null then raise sqlstate 'PT404' using message='Save a profile first'; end if;
  if p_op<>'ride-load' and p_data->>'expected_actor' is distinct from me::text then
    raise sqlstate 'PT412' using message='Player changed';
  end if;

  if p_op='ride-equip' then
    select * into existing from crew.ride_profiles where member_id=me;
    if (to_jsonb(existing)-'member_id'-'revision') is distinct from suit then
      if (p_data->>'revision')::int is distinct from coalesce(existing.revision,0) then
        raise sqlstate 'PT409' using message='Outfit changed';
      end if;
      insert into crew.ride_profiles as r(member_id,sport,stance,shell,pants,helmet,lens)
        values(me,suit->>'sport',suit->>'stance',(suit->>'shell')::int,(suit->>'pants')::int,
           (suit->>'helmet')::int,(suit->>'lens')::int)
        on conflict(member_id) do update set
          sport=excluded.sport,stance=excluded.stance,shell=excluded.shell,pants=excluded.pants,
          helmet=excluded.helmet,lens=excluded.lens,revision=r.revision+1;
    end if;
  elsif p_op='ride-finish' then
    -- Identical retries are no-ops, as are slower ties and weaker runs.
    insert into crew.ride_bests as r(member_id,mountain,course,sport,mode,time_ms,gates,hits,points,medals)
      values(me,mountain_key,score->>'course',score->>'sport',score->>'mode',(score->>'timeMs')::int,
        (score->>'gates')::int,(score->>'hits')::int,(score->>'points')::int,(score->>'medals')::int)
      on conflict(member_id,mountain,course,sport,mode) do update set
        time_ms=excluded.time_ms,gates=excluded.gates,hits=excluded.hits,points=excluded.points,
        medals=excluded.medals,earned_at=now()
      where excluded.points>r.points or (excluded.points=r.points and excluded.time_ms<r.time_ms);
  end if;

  select * into existing from crew.ride_profiles where member_id=me;
  select jsonb_build_object('member',me,'name',rider_name,'revision',coalesce(existing.revision,0),
    'outfit',case when existing.member_id is not null then to_jsonb(existing)-'member_id'-'revision' end,
    'trails',(select count(distinct (mountain,course)) from crew.ride_bests where member_id=me),
    'bests',coalesce(jsonb_agg(jsonb_build_object('course',course,'sport',sport,'mode',mode,
      'gates',gates,'hits',hits,'timeMs',time_ms,'points',points,'medals',medals)
      order by earned_at desc,course,sport,mode),'[]'::jsonb))
  into answer from crew.ride_bests where member_id=me and mountain=mountain_key;
  perform set_config('ne_crew.member_id','',true);
  return answer;
end $$;
revoke all on function crew_api.ride(text,text,jsonb) from public;
grant execute on function crew_api.ride(text,text,jsonb) to ne_crew_gateway;
reset role;
revoke create on schema crew_api from ne_crew_runtime;
notify pgrst,'reload schema';
commit;
