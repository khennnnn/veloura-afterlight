-- VELOURA: AFTERLIGHT — Supabase persistence migration (idempotent).
--
-- Apply once in the Supabase SQL editor (project veloura-afterlight,
-- ref wqybqtwhjdkkrmvbzinl, Singapore) or via `supabase db push` if this
-- file is copied into supabase/migrations/. Safe to re-run.
--
-- Security model: the GAME SERVER is the only caller, using the secret /
-- service_role key from its own env (never shipped to the browser). That
-- role bypasses RLS, so authorization (room code + seat token) is enforced
-- by the game server before any read/write. The table still gets RLS
-- enabled with NO policies and all grants revoked from public/anon/
-- authenticated: a leaked publishable/anon key can read and write nothing
-- here, and the RPCs below are executable only by service_role.
-- Payloads contain token HASHES only, never raw seat tokens.

begin;

create table if not exists public.veloura_rooms (
  code          text primary key
                check (code ~ '^[A-HJ-NP-Z2-9]{6}$'),
  -- Incarnation id: a code recreated after an explicit forget gets a new
  -- epoch so stale saves/backups cannot overwrite or resurrect it.
  epoch         text not null default ''
                check (epoch = '' or epoch ~ '^[A-Za-z0-9_-]{8,64}$'),
  -- Monotonic per-room revision; the compare-and-swap currency.
  version       bigint not null default 0 check (version >= 0),
  payload       jsonb,
  saved_at_ms   bigint not null default 0 check (saved_at_ms >= 0),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  expires_at    timestamptz not null default (now() + interval '30 days'),
  -- Forget writes a tombstone (deleted_at set, payload null) instead of a
  -- hard delete, so a pending save from the same incarnation cannot
  -- resurrect the room. Tombstones expire like normal rows.
  deleted_at    timestamptz,
  check ((deleted_at is null and payload is not null)
      or (deleted_at is not null and payload is null)),
  check (payload is null or jsonb_typeof(payload) = 'object'),
  check (payload is null or payload ->> 'code' = code),
  check (payload is null or octet_length(payload::text) <= 262144)
);

create index if not exists veloura_rooms_expires_at_idx
  on public.veloura_rooms (expires_at);
create index if not exists veloura_rooms_updated_at_idx
  on public.veloura_rooms (updated_at desc);

alter table public.veloura_rooms enable row level security;
-- Intentionally NO policies: anon/authenticated get nothing even if a
-- grant is added by mistake later. service_role bypasses RLS by design.
revoke all on table public.veloura_rooms from public, anon, authenticated;
grant select, insert, update, delete on table public.veloura_rooms to service_role;

-- Atomic compare-and-swap upsert. Returns one row:
--   inserted / updated / replaced  -> write accepted
--   conflict                       -> cloud row is newer or another epoch
--   tombstone                      -> room was forgotten; do not resurrect
-- SECURITY INVOKER (default): only service_role can execute it (grants
-- below), and that role already bypasses RLS — no definer rights needed.
create or replace function public.veloura_upsert_room(
  p_code text,
  p_epoch text,
  p_version bigint,
  p_saved_at_ms bigint,
  p_payload jsonb,
  p_expires_at timestamptz
)
returns table (status text, version bigint, epoch text)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  existing public.veloura_rooms%rowtype;
begin
  if p_code is null or p_code !~ '^[A-HJ-NP-Z2-9]{6}$'
     or p_epoch is null or not (p_epoch = '' or p_epoch ~ '^[A-Za-z0-9_-]{8,64}$')
     or p_version is null or p_version < 0
     or p_saved_at_ms is null or p_saved_at_ms <= 0
     or p_payload is null or jsonb_typeof(p_payload) <> 'object'
     or p_payload ->> 'code' is distinct from p_code
     or octet_length(p_payload::text) > 262144
     or p_expires_at is null or p_expires_at <= now()
     or p_expires_at > now() + interval '31 days' then
    raise exception 'invalid veloura room record' using errcode = '22023';
  end if;

  -- Serialize writers per room code (create/join/save/delete races).
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('veloura_room:' || p_code));

  select * into existing
    from public.veloura_rooms r
   where r.code = p_code
   for update;

  if not found then
    insert into public.veloura_rooms
      (code, epoch, version, payload, saved_at_ms, expires_at)
    values (p_code, p_epoch, p_version, p_payload, p_saved_at_ms, p_expires_at);
    return query select 'inserted'::text, p_version, p_epoch;
    return;
  end if;

  if existing.expires_at <= now() then
    update public.veloura_rooms r
       set epoch = p_epoch, version = p_version, payload = p_payload,
           saved_at_ms = p_saved_at_ms, expires_at = p_expires_at,
           deleted_at = null, updated_at = now()
     where r.code = p_code;
    return query select 'replaced'::text, p_version, p_epoch;
    return;
  end if;

  if existing.deleted_at is not null then
    if p_epoch <> existing.epoch then
      -- Code recreated after forget: new incarnation replaces tombstone.
      update public.veloura_rooms r
         set epoch = p_epoch, version = p_version, payload = p_payload,
             saved_at_ms = p_saved_at_ms, expires_at = p_expires_at,
             deleted_at = null, updated_at = now()
       where r.code = p_code;
      return query select 'replaced'::text, p_version, p_epoch;
    else
      return query select 'tombstone'::text, existing.version, existing.epoch;
    end if;
    return;
  end if;

  -- Live row of a different incarnation (legacy '' epoch may be adopted).
  if existing.epoch <> '' and p_epoch <> existing.epoch then
    return query select 'conflict'::text, existing.version, existing.epoch;
    return;
  end if;

  -- Stale writer: never regress the stored revision.
  if p_version < existing.version
     or (p_version = existing.version and p_saved_at_ms < existing.saved_at_ms) then
    return query select 'conflict'::text, existing.version, existing.epoch;
    return;
  end if;

  update public.veloura_rooms r
     set epoch = p_epoch, version = p_version, payload = p_payload,
         saved_at_ms = p_saved_at_ms, expires_at = p_expires_at,
         deleted_at = null, updated_at = now()
   where r.code = p_code;
  return query select 'updated'::text, p_version, p_epoch;
end;
$$;

-- Forget: tombstone the row. Epoch-guarded so a late delete can never kill
-- a room recreated (new epoch) in the meantime. Returns one row:
--   deleted / already-deleted / epoch-mismatch
create or replace function public.veloura_delete_room(
  p_code text,
  p_epoch text,
  p_version bigint
)
returns table (status text, version bigint, epoch text)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  existing public.veloura_rooms%rowtype;
begin
  if p_code is null or p_code !~ '^[A-HJ-NP-Z2-9]{6}$'
     or p_epoch is null or not (p_epoch = '' or p_epoch ~ '^[A-Za-z0-9_-]{8,64}$')
     or p_version is null or p_version < 0 then
    raise exception 'invalid veloura room delete' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('veloura_room:' || p_code));

  select * into existing
    from public.veloura_rooms r
   where r.code = p_code
   for update;

  if not found then
    -- Tombstone even without a row: blocks a pending save of this
    -- incarnation from resurrecting a room that was just forgotten.
    insert into public.veloura_rooms
      (code, epoch, version, payload, saved_at_ms, expires_at, deleted_at)
    values (p_code, p_epoch, p_version, null, 0,
            now() + interval '30 days', now());
    return query select 'deleted'::text, p_version, p_epoch;
    return;
  end if;

  if existing.deleted_at is not null then
    -- Tombstone of a DIFFERENT incarnation (this room was recreated after
    -- an earlier forget, its cloud save never landed, now it is forgotten
    -- too): re-point the tombstone at this epoch, otherwise a stale save
    -- of this incarnation sees epoch <> tombstone epoch and the upsert
    -- 'replaced' path resurrects the just-forgotten room.
    if p_epoch <> '' and existing.epoch <> p_epoch then
      update public.veloura_rooms r
         set epoch = p_epoch, payload = null, deleted_at = now(),
             version = greatest(r.version, p_version),
             expires_at = now() + interval '30 days',
             updated_at = now()
       where r.code = p_code;
      return query select 'deleted'::text,
                          greatest(existing.version, p_version), p_epoch;
      return;
    end if;
    return query select 'already-deleted'::text, existing.version, existing.epoch;
    return;
  end if;

  if existing.epoch <> '' and p_epoch <> '' and existing.epoch <> p_epoch then
    return query select 'epoch-mismatch'::text, existing.version, existing.epoch;
    return;
  end if;

  -- Stamp the tombstone with the deleting incarnation's epoch (a legacy
  -- '' row kept '' before, so the forgotten room's own stale save took
  -- the different-epoch 'replaced' path and resurrected it).
  update public.veloura_rooms r
     set epoch = case when p_epoch <> '' then p_epoch else r.epoch end,
         payload = null, deleted_at = now(),
         version = greatest(r.version, p_version),
         expires_at = now() + interval '30 days',
         updated_at = now()
   where r.code = p_code;
  return query select 'deleted'::text,
                      greatest(existing.version, p_version),
                      case when p_epoch <> '' then p_epoch else existing.epoch end;
end;
$$;

-- Functions in public are PostgREST RPC endpoints: lock execution down to
-- the server role only (Postgres grants EXECUTE to PUBLIC by default and
-- Supabase adds anon/authenticated — revoke all three).
revoke execute on function public.veloura_upsert_room(text, text, bigint, bigint, jsonb, timestamptz)
  from public, anon, authenticated;
revoke execute on function public.veloura_delete_room(text, text, bigint)
  from public, anon, authenticated;
grant execute on function public.veloura_upsert_room(text, text, bigint, bigint, jsonb, timestamptz)
  to service_role;
grant execute on function public.veloura_delete_room(text, text, bigint)
  to service_role;

commit;

-- Make PostgREST pick up the new table/functions immediately.
notify pgrst, 'reload schema';

-- Verification (run manually, expect: rls=true, policies=0,
-- anon/authenticated grants empty, function execute only service_role):
--   select relrowsecurity from pg_class where relname = 'veloura_rooms';
--   select count(*) from pg_policies where tablename = 'veloura_rooms';
--   select grantee, privilege_type from information_schema.role_table_grants
--    where table_name = 'veloura_rooms';
--   select routine_name, grantee from information_schema.routine_privileges
--    where routine_name like 'veloura_%';
