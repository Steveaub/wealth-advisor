-- Wealth Advisor: one financial profile per authenticated user (docs/AUTH_PERSISTENCE_PLAN.md §3–4).
-- The profile is the app's existing AppState document. The server validates it with
-- appStateSchema before every write; the constraints below are defense in depth.

create table public.financial_profiles (
  user_id        uuid primary key references auth.users (id) on delete cascade,
  state          jsonb  not null,
  schema_version int    not null default 1,
  revision       bigint not null default 1,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),

  constraint state_is_object check (jsonb_typeof(state) = 'object'),
  -- Only explicitly supported document versions are stored. A new AppState version needs a
  -- migration that widens this list. The application validates the complete document first.
  constraint supported_schema_version check (schema_version in (1)),
  -- The document's own schemaVersion must be present, numeric and equal to the stored version.
  -- Missing, null, string and other non-numeric values compare false, never unknown.
  constraint state_schema_matches check (
    coalesce(state -> 'schemaVersion' = to_jsonb(schema_version), false)
  ),
  constraint state_size check (octet_length(state::text) < 262144),
  -- #73: a document written by a client can never carry provider-sourced facts or verified
  -- progress. Imported data is resolved from server-owned provider records instead.
  constraint no_provider_facts check (
    not jsonb_path_exists(
      state,
      '$.ledger[*] ? (@.source.kind == "provider_import" || @.proposedBy == "provider" || @.provenance == "provider_verified")'
    )
    and not jsonb_path_exists(state, '$.progress[*] ? (@.provenance == "provider_verified")')
  )
);

comment on table public.financial_profiles is
  'One validated AppState document per user. Provider-imported facts are never stored here.';

-- Bookkeeping columns belong to the database, not the client: identity and creation time never
-- change, and every update advances the revision (optimistic concurrency) and timestamp.
create function public.financial_profiles_bookkeeping()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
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

create trigger financial_profiles_bookkeeping
before insert or update on public.financial_profiles
for each row execute function public.financial_profiles_bookkeeping();

revoke all on function public.financial_profiles_bookkeeping() from public, anon, authenticated;

-- Default deny. Signed-in users may only READ their own profile with their session. Every write
-- goes through the application server, which validates the whole document with appStateSchema
-- first and then calls save_financial_profile with the server-only secret key. A user holding
-- their own session token therefore cannot write to the table directly and skip that validation.
alter table public.financial_profiles enable row level security;

revoke all on table public.financial_profiles from public, anon, authenticated, service_role;
grant select on table public.financial_profiles to authenticated;
-- The server reads and deletes (account reset, "delete my data"); it never inserts or updates
-- directly, only through save_financial_profile's compare-and-set.
grant select, delete on table public.financial_profiles to service_role;

create policy "Owners read their profile"
  on public.financial_profiles for select to authenticated
  using ((select auth.uid()) = user_id);

-- Atomic compare-and-set save, callable only by the server (service_role). Creates the profile
-- when expected_revision is 0 and none exists; otherwise updates only at the expected revision.
-- Returns the new revision, or null when the revision no longer matches (the caller answers 409).
-- Table constraints (#73, shape, size) still apply to every write.
create function public.save_financial_profile(
  p_user_id uuid,
  p_state jsonb,
  p_expected_revision bigint
)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  saved bigint;
begin
  if p_user_id is null or p_state is null or p_expected_revision is null or p_expected_revision < 0 then
    raise exception 'invalid save request' using errcode = '22023';
  end if;
  if p_expected_revision = 0 then
    -- schema_version keeps its default (the one supported version); the constraints refuse a
    -- document whose own version differs, without casting client-supplied text.
    insert into public.financial_profiles (user_id, state)
    values (p_user_id, p_state)
    on conflict (user_id) do nothing
    returning revision into saved;
  else
    update public.financial_profiles
       set state = p_state
     where user_id = p_user_id
       and revision = p_expected_revision
    returning revision into saved;
  end if;
  return saved;
end;
$$;

revoke all on function public.save_financial_profile(uuid, jsonb, bigint) from public, anon, authenticated;
grant execute on function public.save_financial_profile(uuid, jsonb, bigint) to service_role;
