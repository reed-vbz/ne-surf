begin;
-- Bind every internal routine to the same trusted lookup path as the RPC.
-- PostGIS types and calls in the SQL-standard bodies were already resolved
-- at creation. Each name below has exactly one signature, including the two
-- spatial signatures that depend on the installation schema of PostGIS.
alter function crew.point_xy(jsonb) set search_path = pg_catalog, pg_temp;
alter function crew.line_xy(jsonb) set search_path = pg_catalog, pg_temp;
alter function crew.length_m set search_path = pg_catalog, pg_temp;
alter function crew.coordinates set search_path = pg_catalog, pg_temp;
alter function crew.save_activity(jsonb) set search_path = pg_catalog, pg_temp;
alter function crew.save_chunk(jsonb) set search_path = pg_catalog, pg_temp;
alter function crew.command(text,jsonb) set search_path = pg_catalog, pg_temp;
alter function crew.export_page(text,text) set search_path = pg_catalog, pg_temp;

-- Re-evaluate the transaction-local binding per statement, never per connection.
alter policy own_identity on crew.member_identities
  using (account_subject = (select nullif(current_setting('ne_crew.subject',true),'')))
  with check (account_subject = (select nullif(current_setting('ne_crew.subject',true),'')));

-- Bound the cost of disbanding a crew or erasing an account. Keep compound
-- references covered in FK order for owner checks and cascades.
create index activities_crew_day on crew.activities (crew_id,local_date desc);
create index participants_activity_owner on crew.activity_participants (activity_id,owner_id);
create index collections_crew_owner on crew.collections (crew_id,owner_id);
create index totals_crew_board on crew.daily_activity_totals (crew_id,sport,local_date);
create index pins_collection_owner on crew.pins (collection_id,owner_id);
create index pins_crew_date on crew.pins (crew_id,created_at desc);
create index profiles_crew on crew.profiles (crew_id);
create index routes_crew_date on crew.routes (crew_id,created_at desc);
-- The two detail-level uniqueness indexes each cover only part of this table.
create index tracks_activity_segment on crew.track_geometries (activity_id,segment_id);
commit;
