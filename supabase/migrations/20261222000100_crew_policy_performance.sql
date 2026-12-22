-- No grants, ownership changes or data rewrites. All policy changes are atomic.
begin;
set local lock_timeout = '5s';
set local search_path = pg_catalog, pg_temp;

-- Keep the setting itself in the statement InitPlan. An absent or cleared
-- binding cannot identify a member, even on a reused PostgREST connection.
alter policy own_identity on crew.member_identities
  using (account_subject = nullif((select current_setting('ne_crew.subject',true)),''))
  with check (account_subject = nullif((select current_setting('ne_crew.subject',true)),''));

-- Each table already has a SELECT policy. crew.can_read includes the author.
-- Preserve self-access to recordings and archived reports in private exports.
alter policy finalized_shared on crew.activities using (
  member_id = (select crew.actor()) or
  (state='finalized' and crew.can_read(member_id,visibility,crew_id)));
alter policy current_report on crew.condition_reports using (
  author_id = (select crew.actor()) or
  (observed_at <= now() and expires_at > now() and crew.can_read(author_id,visibility,crew_id)));

-- Profiles and activities have column-limited UPDATE grants. Check both the
-- existing row and the new row. Shared read access never implies write access.
create policy profile_insert on crew.profiles for insert to ne_crew_runtime
  with check (member_id = (select crew.actor()) and crew.can_share(visibility,crew_id));
create policy profile_update on crew.profiles for update to ne_crew_runtime
  using (member_id = (select crew.actor()))
  with check (member_id = (select crew.actor()) and crew.can_share(visibility,crew_id));
create policy activity_insert on crew.activities for insert to ne_crew_runtime
  with check (member_id = (select crew.actor()) and crew.can_share(visibility,crew_id));
create policy activity_update on crew.activities for update to ne_crew_runtime
  using (member_id = (select crew.actor()))
  with check (member_id = (select crew.actor()) and crew.can_share(visibility,crew_id));
-- The existing restrictive finish_once policy still requires recording -> finalized.

-- Everything else here is insert-only or read-only. No additional rights for
-- collections. The existing pin read policy also checks the parent collection.
create policy report_insert on crew.condition_reports for insert to ne_crew_runtime
  with check (author_id = (select crew.actor()) and crew.can_share(visibility,crew_id) and observed_at <= now());
create policy pin_insert on crew.pins for insert to ne_crew_runtime
  with check (owner_id = (select crew.actor()) and crew.can_share(visibility,crew_id));
create policy route_insert on crew.routes for insert to ne_crew_runtime
  with check (owner_id = (select crew.actor()) and crew.can_share(visibility,crew_id));
create policy waypoint_insert on crew.route_points for insert to ne_crew_runtime
  with check (exists (select from crew.routes r where r.id = route_id and r.owner_id = (select crew.actor())));

-- Retire just the overlapping FOR ALL definitions after their replacements
-- are in place. A missing definition aborts the whole migration.
drop policy profile_owner on crew.profiles;
drop policy activity_owner on crew.activities;
drop policy report_owner on crew.condition_reports;
drop policy collection_owner on crew.collections;
drop policy pin_owner on crew.pins;
drop policy route_owner on crew.routes;
drop policy waypoints_write on crew.route_points;

commit;
