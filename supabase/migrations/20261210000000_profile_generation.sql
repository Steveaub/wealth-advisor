-- #77: profile generations, so a reset or a stale/delayed request can never restore deleted data.
-- (docs/AUTH_PERSISTENCE_PLAN.md §4, S3.1.) Database only: no API or client uses these yet.
--
-- Model:
-- - Every profile has a random `generation` in addition to `revision`. A save must match both, in
--   the same UPDATE that writes, so the check and the write are one atomic step.
-- - The server creates a profile only through ensure_financial_profile (idempotent). There is no
--   client-initiated create: the old `expected_revision = 0` insert path is removed.
-- - "Delete my data" is reset_financial_profile: it replaces the document with the empty one and
--   rotates the generation, in place. The row is never deleted, so its revision keeps increasing
--   and it acts as its own tombstone: a stale save (old generation) or a delayed create (no create
--   path) can never bring the old data back. A reset must name the current generation, so a
--   stale reset is refused too.
-- - Only deleting the account removes the row (on delete cascade). The server key can no longer
--   delete profiles directly.

alter table public.financial_profiles
  add column generation uuid not null default gen_random_uuid();

comment on column public.financial_profiles.generation is
  'Random id of this profile''s current life. Rotated by reset; every save must match it (#77).';

-- The database, not the writer, chooses a new profile's generation (as it already does for the
-- revision and timestamps).
create or replace function public.financial_profiles_bookkeeping()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.generation := gen_random_uuid();
    new.revision := 1;
    new.created_at := now();
    new.updated_at := now();
  else
    if new.user_id is distinct from old.user_id then
      raise exception 'user_id cannot change' using errcode = '42501';
    end if;
    new.created_at := old.created_at;
    new.revision := old.revision + 1;
    new.updated_at := now();
  end if;
  return new;
end;
$$;

-- The document a new or reset profile holds. It must equal emptyAppState() in
-- src/lib/state/contracts.ts; src/lib/state/empty-state-alignment.test.ts checks that.
-- EMPTY_APP_STATE_BEGIN
create function public.financial_profiles_empty_state()
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select '{"schemaVersion":1,"mode":"demo","ledger":[],"goals":[],"goalRevisions":[],"goalChanges":[],"scenarios":[],"actions":[],"progress":[],"turns":[],"events":[],"consent":{"fictionalOnly":false,"provider":false}}'::jsonb
$$;
-- EMPTY_APP_STATE_END

revoke all on function public.financial_profiles_empty_state() from public, anon, authenticated, service_role;

-- The server key keeps read access only. Deleting a profile is a reset; deleting the account
-- removes the row through the foreign key's cascade, which does not need this privilege.
revoke delete on table public.financial_profiles from service_role;

-- The revision-only save, with its create path, is replaced.
drop function public.save_financial_profile(uuid, jsonb, bigint);

-- Returns the user's profile, creating the empty one first if there is none. Safe under
-- concurrency: simultaneous calls insert at most one row (the primary key decides, the others do
-- nothing), and each then reads the committed row, so every caller gets the same generation.
create function public.ensure_financial_profile(p_user_id uuid)
returns table (generation uuid, revision bigint, state jsonb)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_user_id is null then
    raise exception 'invalid ensure request' using errcode = '22023';
  end if;
  insert into public.financial_profiles (user_id, state)
  values (p_user_id, public.financial_profiles_empty_state())
  on conflict (user_id) do nothing;
  return query
    select p.generation, p.revision, p.state
      from public.financial_profiles p
     where p.user_id = p_user_id;
end;
$$;

-- Atomic compare-and-set save. Updates only the profile's current generation at the expected
-- revision; returns the new revision, or null when either no longer matches (the caller answers
-- 409) or there is no profile at all. It never creates a profile. Table constraints (#73, shape,
-- version, size) still apply to every write.
create function public.save_financial_profile(
  p_user_id uuid,
  p_generation uuid,
  p_expected_revision bigint,
  p_state jsonb
)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  saved bigint;
begin
  if p_user_id is null or p_generation is null or p_state is null
     or p_expected_revision is null or p_expected_revision < 1 then
    raise exception 'invalid save request' using errcode = '22023';
  end if;
  update public.financial_profiles p
     set state = p_state
   where p.user_id = p_user_id
     and p.generation = p_generation
     and p.revision = p_expected_revision
  returning p.revision into saved;
  return saved;
end;
$$;

-- "Delete my data": empties the profile and starts a new generation, in place, only when the
-- request names the current generation. Returns the new generation and revision, or no row when
-- the generation is stale or there is no profile.
create function public.reset_financial_profile(p_user_id uuid, p_generation uuid)
returns table (generation uuid, revision bigint)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_user_id is null or p_generation is null then
    raise exception 'invalid reset request' using errcode = '22023';
  end if;
  return query
    update public.financial_profiles p
       set state = public.financial_profiles_empty_state(),
           generation = gen_random_uuid()
     where p.user_id = p_user_id
       and p.generation = p_generation
    returning p.generation, p.revision;
end;
$$;

revoke all on function public.ensure_financial_profile(uuid) from public, anon, authenticated;
revoke all on function public.save_financial_profile(uuid, uuid, bigint, jsonb) from public, anon, authenticated;
revoke all on function public.reset_financial_profile(uuid, uuid) from public, anon, authenticated;
grant execute on function public.ensure_financial_profile(uuid) to service_role;
grant execute on function public.save_financial_profile(uuid, uuid, bigint, jsonb) to service_role;
grant execute on function public.reset_financial_profile(uuid, uuid) to service_role;
