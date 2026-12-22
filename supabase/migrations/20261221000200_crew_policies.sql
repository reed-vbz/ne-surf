begin;
-- The only externally callable function is created in the next migration.
-- No browser or gateway role may query the underlying tables or set an
-- actor via a general-purpose SQL endpoint.
create function crew.actor() returns uuid language sql stable
  set search_path = pg_catalog, pg_temp
  as $$ select nullif(current_setting('ne_crew.member_id',true),'')::uuid $$;

grant select,insert,delete on crew.member_identities to ne_crew_runtime;
create policy own_identity on crew.member_identities to ne_crew_runtime
  using (account_subject = nullif(current_setting('ne_crew.subject',true),''))
  with check (account_subject = nullif(current_setting('ne_crew.subject',true),''));
grant select on crew.place_aliases to ne_crew_runtime;
create policy catalog on crew.place_aliases for select to ne_crew_runtime using (crew.actor() is not null);

create function crew.assign_place() returns trigger language plpgsql
  set search_path = pg_catalog, pg_temp as $$
begin
  if tg_table_name = 'activities' then
    new.canonical_place_id := crew.canonical(new.place_id);
    new.local_date := (new.started_at at time zone new.timezone)::date;
  else
    new.canonical_place_id := crew.canonical(new.mountain_id);
  end if;
  return new;
end $$;
create trigger activity_place before insert or update on crew.activities
  for each row execute function crew.assign_place();
create trigger report_place before insert or update on crew.condition_reports
  for each row execute function crew.assign_place();

-- Avoid recursive membership RLS. The guard is NOT a table owner and
-- has read access to the four graph tables plus public catalog aliases only.
grant select on crew.friendships,crew.blocks,crew.crews,crew.crew_members,crew.place_aliases to ne_crew_guard;
create policy alias_lookup on crew.place_aliases for select to ne_crew_guard using (true);
create policy graph_lookup on crew.friendships for select to ne_crew_guard using (true);
create policy graph_lookup on crew.blocks for select to ne_crew_guard using (true);
create policy graph_lookup on crew.crews for select to ne_crew_guard using (true);
create policy graph_lookup on crew.crew_members for select to ne_crew_guard using (true);

grant create on schema crew to ne_crew_guard;
set local role ne_crew_guard;
-- Resolve the same catalog key for app writes, trusted imports, and FK
-- cascades without relying on a member context in a background job.
create function crew.canonical(key text) returns text language sql stable security definer
  set search_path = pg_catalog, pg_temp as $$
    select coalesce((select canonical_id::text from crew.place_aliases where catalog_id = key),key)
  $$;
create function crew.blocked(a uuid,b uuid) returns boolean language sql stable security definer
  set search_path = pg_catalog, pg_temp as $$
    select exists(select from crew.blocks where (blocker_id,blocked_id) in ((a,b),(b,a)))
  $$;
create function crew.friend(other uuid) returns boolean language sql stable security definer
  set search_path = pg_catalog, pg_temp as $$
    select crew.actor() is not null and not crew.blocked(crew.actor(),other) and exists(
      select from crew.friendships where member_low = least(crew.actor(),other)
      and member_high = greatest(crew.actor(),other) and status = 'accepted')
  $$;
create function crew.group_owner(g uuid) returns uuid language sql stable security definer
  set search_path = pg_catalog, pg_temp as $$
    select owner_id from crew.crews where id = g
  $$;
create function crew.in_group(g uuid,m uuid) returns boolean language sql stable security definer
  set search_path = pg_catalog, pg_temp as $$
    select exists(
      select from crew.crews c where c.id = g and (c.owner_id = m or (
        not crew.blocked(c.owner_id,m) and exists(
          select from crew.crew_members cm where cm.crew_id = g and cm.member_id = m and cm.status = 'accepted'
        )))
    )
  $$;
reset role;
revoke create on schema crew from ne_crew_guard;

create function crew.can_share(scope crew.audience,g uuid) returns boolean language sql stable
  set search_path = pg_catalog, pg_temp as $$
    select case when scope = 'crew' then crew.in_group(g,crew.actor()) else g is null end
  $$;
create function crew.can_read(author uuid,scope crew.audience,g uuid) returns boolean language sql stable
  set search_path = pg_catalog, pg_temp as $$
    select crew.actor() is not null and (author = crew.actor() or (
      not crew.blocked(author,crew.actor()) and case scope
        when 'friends' then crew.friend(author)
        when 'crew' then crew.in_group(g,crew.actor()) and crew.in_group(g,author)
        else false end))
  $$;

grant select,insert,delete on crew.blocks,crew.friendships,crew.crews,crew.crew_members,
  crew.activity_participants to ne_crew_runtime;
grant update(status,accepted_at) on crew.friendships,crew.crew_members,crew.activity_participants to ne_crew_runtime;

create policy personal_blocks on crew.blocks to ne_crew_runtime
  using (blocker_id = crew.actor()) with check (blocker_id = crew.actor());
create policy pair_read on crew.friendships for select to ne_crew_runtime using (
  crew.actor() in (member_low,member_high) and not crew.blocked(member_low,member_high));
create policy request_friend on crew.friendships for insert to ne_crew_runtime with check (
  requested_by = crew.actor() and status = 'pending' and not crew.blocked(member_low,member_high));
create policy accept_friend on crew.friendships for update to ne_crew_runtime using (
  crew.actor() in (member_low,member_high) and requested_by <> crew.actor() and status = 'pending'
  and not crew.blocked(member_low,member_high))
  with check (status = 'accepted' and requested_by <> crew.actor() and not crew.blocked(member_low,member_high));
create policy remove_friend on crew.friendships for delete to ne_crew_runtime
  using (crew.actor() in (member_low,member_high));

create policy my_crews on crew.crews for select to ne_crew_runtime
  using (owner_id = crew.actor() or crew.in_group(id,crew.actor()));
create policy create_group on crew.crews for insert to ne_crew_runtime with check (owner_id = crew.actor());
create policy disband_group on crew.crews for delete to ne_crew_runtime using (owner_id = crew.actor());
create policy membership_read on crew.crew_members for select to ne_crew_runtime using (
  not crew.blocked(member_id,crew.group_owner(crew_id)) and not crew.blocked(member_id,crew.actor())
  and (crew.actor() in (member_id,crew.group_owner(crew_id)) or
    (status = 'accepted' and crew.in_group(crew_id,crew.actor()))));
create policy invite_member on crew.crew_members for insert to ne_crew_runtime with check (
  crew.group_owner(crew_id) = crew.actor() and crew.friend(member_id) and status = 'pending');
create policy accept_membership on crew.crew_members for update to ne_crew_runtime using (
  member_id = crew.actor() and status = 'pending' and not crew.blocked(member_id,crew.group_owner(crew_id)))
  with check (member_id = crew.actor() and status = 'accepted' and not crew.blocked(member_id,crew.group_owner(crew_id)));
create policy leave_group on crew.crew_members for delete to ne_crew_runtime
  using (crew.actor() in (member_id,crew.group_owner(crew_id)));

grant select,insert on crew.profiles,crew.condition_reports,crew.pins,crew.routes,crew.route_points to ne_crew_runtime;
grant select on crew.collections to ne_crew_runtime;
grant update(display_name,bio,home_mountain_id,home_spot_id,sports,visibility,crew_id,updated_at)
  on crew.profiles to ne_crew_runtime;
create policy profile_owner on crew.profiles to ne_crew_runtime using (member_id = crew.actor())
  with check (member_id = crew.actor() and crew.can_share(visibility,crew_id));
create policy profile_shared on crew.profiles for select to ne_crew_runtime
  using (crew.can_read(member_id,visibility,crew_id));
create policy report_owner on crew.condition_reports to ne_crew_runtime using (author_id = crew.actor())
  with check (author_id = crew.actor() and crew.can_share(visibility,crew_id) and observed_at <= now());
create policy current_report on crew.condition_reports for select to ne_crew_runtime using (
  observed_at <= now() and expires_at > now() and crew.can_read(author_id,visibility,crew_id));

create policy collection_owner on crew.collections to ne_crew_runtime using (owner_id = crew.actor())
  with check (owner_id = crew.actor() and crew.can_share(visibility,crew_id));
create policy collection_shared on crew.collections for select to ne_crew_runtime
  using (crew.can_read(owner_id,visibility,crew_id));
create policy pin_owner on crew.pins to ne_crew_runtime using (owner_id = crew.actor())
  with check (owner_id = crew.actor() and crew.can_share(visibility,crew_id));
create policy pin_shared on crew.pins for select to ne_crew_runtime using (
  crew.can_read(owner_id,visibility,crew_id) and (collection_id is null or
    exists(select from crew.collections c where c.id = collection_id)));
create policy route_owner on crew.routes to ne_crew_runtime using (owner_id = crew.actor())
  with check (owner_id = crew.actor() and crew.can_share(visibility,crew_id));
create policy route_shared on crew.routes for select to ne_crew_runtime
  using (crew.can_read(owner_id,visibility,crew_id));
create policy waypoints_read on crew.route_points for select to ne_crew_runtime using (
  exists(select from crew.routes r where r.id = route_id));
create policy waypoints_write on crew.route_points to ne_crew_runtime using (
  exists(select from crew.routes r where r.id = route_id and r.owner_id = crew.actor()))
  with check (exists(select from crew.routes r where r.id = route_id and r.owner_id = crew.actor()));

grant select,insert on crew.activities,crew.track_chunks to ne_crew_runtime;
grant update(ended_at,state,visibility,crew_id,leaderboard_opt_in) on crew.activities to ne_crew_runtime;
grant select on crew.activity_metrics,crew.daily_activity_totals,crew.run_segments,
  crew.track_geometries,crew.heatmap_cells to ne_crew_runtime;

create policy activity_owner on crew.activities to ne_crew_runtime using (member_id = crew.actor())
  with check (member_id = crew.actor() and crew.can_share(visibility,crew_id));
-- Only an owner's unfinished session may transition, exactly once.
create policy finish_once on crew.activities as restrictive for update to ne_crew_runtime
  using (state='recording') with check (state='finalized');
create policy finalized_shared on crew.activities for select to ne_crew_runtime using (
  state = 'finalized' and crew.can_read(member_id,visibility,crew_id));
create policy visible_metrics on crew.activity_metrics for select to ne_crew_runtime using (
  exists(select from crew.activities a where a.id = activity_id));

create policy participant_pair on crew.activity_participants for select to ne_crew_runtime using (
  crew.actor() in (member_id,owner_id) and not crew.blocked(member_id,owner_id));
create policy participant_invite on crew.activity_participants for insert to ne_crew_runtime with check (
  owner_id = crew.actor() and crew.friend(member_id) and status = 'pending');
create policy participant_accept on crew.activity_participants for update to ne_crew_runtime using (
  member_id = crew.actor() and status = 'pending' and crew.friend(owner_id))
  with check (member_id = crew.actor() and status = 'accepted' and crew.friend(owner_id));
create policy participant_revoke on crew.activity_participants for delete to ne_crew_runtime
  using (crew.actor() in (member_id,owner_id));

-- A visible activity, accepted invitation or crew membership never shares
-- timestamps of individual runs, raw samples, track lines or heatmap cells.
create function crew.owns_activity(aid uuid) returns boolean language sql stable
  set search_path = pg_catalog, pg_temp as $$
    select exists(select from crew.activities where id = aid and member_id = crew.actor())
  $$;
create policy private_segments on crew.run_segments to ne_crew_runtime using (crew.owns_activity(activity_id))
  with check (crew.owns_activity(activity_id));
create policy private_chunks on crew.track_chunks to ne_crew_runtime using (crew.owns_activity(activity_id))
  with check (crew.owns_activity(activity_id) and object_path =
    crew.actor()::text || '/' || activity_id::text || '/' || sequence::text || '/' || checksum);
create policy private_tracks on crew.track_geometries to ne_crew_runtime using (crew.owns_activity(activity_id))
  with check (crew.owns_activity(activity_id));
create policy private_heatmap on crew.heatmap_cells to ne_crew_runtime using (member_id = crew.actor())
  with check (member_id = crew.actor());
create policy scoped_totals on crew.daily_activity_totals for select to ne_crew_runtime
  using (crew.can_read(member_id,visibility,crew_id));

revoke all on all functions in schema crew from public;
grant execute on function crew.actor() to ne_crew_guard;
grant execute on all functions in schema crew to ne_crew_runtime;
commit;
