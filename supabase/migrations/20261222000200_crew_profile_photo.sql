-- An optional square thumbnail inherits the profile's RLS, export and deletion.
-- No object URLs, image parsers, EXIF, or public storage. 192 x 192 x 3
-- RGB bytes encode to exactly 147456 base64 characters without padding.
begin;
set local lock_timeout = '5s';
set local search_path = pg_catalog, pg_temp;

alter table crew.profiles add column avatar_rgb text
  check (octet_length(avatar_rgb) = 147456 and avatar_rgb collate "C" !~ '[^A-Za-z0-9+/]');
grant update (avatar_rgb) on crew.profiles to ne_crew_runtime;

-- Keep the one public RPC and its transaction-local subject binding intact.
-- The existing dispatcher owns the full profile upsert. When changing the
-- photo, do both writes inside the same RPC or roll back both together.
alter function crew.command(text,jsonb) rename to command_v1;
create function crew.command(op text, p jsonb) returns jsonb
  language plpgsql security invoker set search_path = pg_catalog, pg_temp as $$
declare
  answer jsonb;
begin
  answer := crew.command_v1(op,p);
  if op = 'save-profile' and p ? 'avatar_rgb' then
    update crew.profiles as t set avatar_rgb=p->>'avatar_rgb'
      where t.member_id=crew.actor() returning to_jsonb(t) into strict answer;
  end if;
  return answer;
end $$;
revoke all on function crew.command(text,jsonb) from public;
grant execute on function crew.command(text,jsonb) to ne_crew_runtime;
commit;
