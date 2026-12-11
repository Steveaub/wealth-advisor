-- S3.2a: server-only financial profile access, bound to an active Auth session.
-- (docs/AUTH_PERSISTENCE_PLAN.md §4 and "S3.2a as built".) Database only: no API or client yet.
--
-- Model:
-- - Nobody reads or writes public.financial_profiles directly: anon, authenticated and
--   service_role lose every table privilege and the owner-read policy is dropped. RLS stays
--   enabled, so the table is default-deny even if a privilege is ever granted by mistake.
-- - The server (service_role) may call exactly three RPCs: get_financial_profile,
--   save_financial_profile and reset_financial_profile. Each takes the user id and session id
--   from the request's verified access token, authorizes that session first and only then runs
--   the unchanged S3.1 logic, in the same transaction.
-- - Authorization locks the user row (FOR SHARE) and then the session row (FOR KEY SHARE), so
--   sign-out, session revocation, password changes, bans and account deletion either commit
--   before the operation locks those rows (the operation is then refused) or wait until the
--   operation commits. Lock order everywhere: user, session, profile.
-- - The S3.1 functions are renamed and become internal; their bodies are unchanged.

-- 1. Internalize S3.1 (behaviour unchanged; only the names and the grants change).
alter function public.ensure_financial_profile(uuid) rename to financial_profile_ensure;
alter function public.save_financial_profile(uuid, uuid, bigint, jsonb) rename to financial_profile_save_cas;
alter function public.reset_financial_profile(uuid, uuid) rename to financial_profile_reset_cas;
revoke all on function public.financial_profile_ensure(uuid) from public, anon, authenticated, service_role;
revoke all on function public.financial_profile_save_cas(uuid, uuid, bigint, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.financial_profile_reset_cas(uuid, uuid) from public, anon, authenticated, service_role;

-- 2. Server-only table: no direct access for application roles; RLS stays on with no policy.
drop policy "Owners read their profile" on public.financial_profiles;
revoke all on table public.financial_profiles from public, anon, authenticated, service_role;
-- The S1 bookkeeping trigger function only ever runs as a trigger; no role needs to call it.
revoke all on function public.financial_profiles_bookkeeping() from public, anon, authenticated, service_role;

-- 3. Central authorization. True only when, after both rows are locked:
--    - the user exists, is not soft-deleted, not anonymous and not currently banned;
--    - the session exists, belongs to that user and is not past its not_after.
-- False means "session inactive" (the caller answers 401). Invalid input raises 22023. Any other
-- failure (lock timeout 55P03, privilege 42501, ...) raises and rolls the transaction back, so
-- infrastructure failures stay distinguishable from inactive sessions and never grant access.
-- Time is read with clock_timestamp() after the locks are held, not the transaction start time.
-- Depends on Supabase Auth's internal auth.users and auth.sessions columns (see the plan).
create function public.financial_profile_authorize(p_user_id uuid, p_session_id uuid)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_deleted_at timestamptz;
  v_banned_until timestamptz;
  v_is_anonymous boolean;
  v_not_after timestamptz;
  v_now timestamptz;
begin
  if p_user_id is null or p_session_id is null then
    raise exception 'invalid authorization request' using errcode = '22023';
  end if;

  -- User first: FOR SHARE makes bans, password changes and account deletion wait for us.
  select u.deleted_at, u.banned_until, u.is_anonymous
    into v_deleted_at, v_banned_until, v_is_anonymous
    from auth.users u
   where u.id = p_user_id
     for share;
  if not found then
    return false;
  end if;

  -- Then the session: FOR KEY SHARE makes its deletion (sign-out, revocation) wait for us, while
  -- token refreshes (non-key updates) of the same session proceed.
  select s.not_after
    into v_not_after
    from auth.sessions s
   where s.id = p_session_id
     and s.user_id = p_user_id
     for key share;
  if not found then
    return false;
  end if;

  v_now := clock_timestamp();
  return v_deleted_at is null
     and not coalesce(v_is_anonymous, true)
     and (v_banned_until is null or v_banned_until <= v_now)
     and (v_not_after is null or v_not_after > v_now);
end;
$$;

revoke all on function public.financial_profile_authorize(uuid, uuid) from public, anon, authenticated, service_role;

-- 4. The three server RPCs. Status values: 'ok', 'conflict' (generation or revision no longer
-- current, or no profile to change), 'session_inactive'. lock_timeout bounds every lock wait
-- inside the call; a timeout raises 55P03 and rolls back.

-- Returns the profile, initializing the empty one if the account has none (S3.1 ensure).
create function public.get_financial_profile(p_user_id uuid, p_session_id uuid)
returns table (status text, generation uuid, revision bigint, state jsonb)
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '2s'
as $$
begin
  if not public.financial_profile_authorize(p_user_id, p_session_id) then
    return query select 'session_inactive'::text, null::uuid, null::bigint, null::jsonb;
    return;
  end if;
  return query
    select 'ok'::text, e.generation, e.revision, e.state
      from public.financial_profile_ensure(p_user_id) e;
end;
$$;

-- Atomic compare-and-set on generation and revision (S3.1). Never creates a profile.
create function public.save_financial_profile(
  p_user_id uuid,
  p_session_id uuid,
  p_generation uuid,
  p_expected_revision bigint,
  p_state jsonb
)
returns table (status text, revision bigint)
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '2s'
as $$
declare
  v_revision bigint;
begin
  if p_generation is null or p_state is null
     or p_expected_revision is null or p_expected_revision < 1 then
    raise exception 'invalid save request' using errcode = '22023';
  end if;
  if not public.financial_profile_authorize(p_user_id, p_session_id) then
    return query select 'session_inactive'::text, null::bigint;
    return;
  end if;
  v_revision := public.financial_profile_save_cas(p_user_id, p_generation, p_expected_revision, p_state);
  if v_revision is null then
    return query select 'conflict'::text, null::bigint;
  else
    return query select 'ok'::text, v_revision;
  end if;
end;
$$;

-- "Delete my data": empties the profile and rotates its generation, in place (S3.1), only from
-- the current generation.
create function public.reset_financial_profile(p_user_id uuid, p_session_id uuid, p_generation uuid)
returns table (status text, generation uuid, revision bigint)
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '2s'
as $$
begin
  if p_generation is null then
    raise exception 'invalid reset request' using errcode = '22023';
  end if;
  if not public.financial_profile_authorize(p_user_id, p_session_id) then
    return query select 'session_inactive'::text, null::uuid, null::bigint;
    return;
  end if;
  return query
    select 'ok'::text, r.generation, r.revision
      from public.financial_profile_reset_cas(p_user_id, p_generation) r;
  if not found then
    return query select 'conflict'::text, null::uuid, null::bigint;
  end if;
end;
$$;

revoke all on function public.get_financial_profile(uuid, uuid) from public, anon, authenticated;
revoke all on function public.save_financial_profile(uuid, uuid, uuid, bigint, jsonb) from public, anon, authenticated;
revoke all on function public.reset_financial_profile(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.get_financial_profile(uuid, uuid) to service_role;
grant execute on function public.save_financial_profile(uuid, uuid, uuid, bigint, jsonb) to service_role;
grant execute on function public.reset_financial_profile(uuid, uuid, uuid) to service_role;
