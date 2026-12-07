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
  constraint state_schema_matches check (
    jsonb_typeof(state -> 'schemaVersion') = 'number'
    and (state ->> 'schemaVersion')::int = schema_version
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

-- Default deny: RLS on, nothing for anonymous visitors, owner-only access for signed-in users.
alter table public.financial_profiles enable row level security;

revoke all on table public.financial_profiles from public, anon, authenticated;
grant select, insert, update, delete on table public.financial_profiles to authenticated;

create policy "Owners read their profile"
  on public.financial_profiles for select to authenticated
  using ((select auth.uid()) = user_id);

create policy "Owners create their profile"
  on public.financial_profiles for insert to authenticated
  with check ((select auth.uid()) = user_id);

create policy "Owners update their profile"
  on public.financial_profiles for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy "Owners delete their profile"
  on public.financial_profiles for delete to authenticated
  using ((select auth.uid()) = user_id);
