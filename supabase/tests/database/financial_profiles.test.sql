-- Cross-user isolation, default deny and #73 for public.financial_profiles.
-- Runs with `supabase test db` against the local stack only. Users and data are fictional.
begin;
create extension if not exists pgtap with schema extensions;
select plan(24);

-- Two fictional users (created as the test superuser, as Supabase Auth would).
insert into auth.users (id, email, aud, role)
values
  ('11111111-1111-4111-8111-111111111111', 'alice@example.test', 'authenticated', 'authenticated'),
  ('22222222-2222-4222-8222-222222222222', 'bob@example.test', 'authenticated', 'authenticated');

create function pg_temp.act_as(uid uuid) returns void language sql as $$
  select set_config('role', 'authenticated', true),
         set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated')::text, true);
$$;
create function pg_temp.doc(extra jsonb default '{}') returns jsonb language sql as $$
  select jsonb_build_object('schemaVersion', 1, 'mode', 'demo', 'ledger', '[]'::jsonb, 'progress', '[]'::jsonb) || extra;
$$;

-- Structure: RLS on everywhere in public; anonymous visitors have no privileges at all.
select ok(
  (select relrowsecurity from pg_class where oid = 'public.financial_profiles'::regclass),
  'RLS is enabled on financial_profiles'
);
select is(
  (select count(*)::int from pg_tables where schemaname = 'public' and not rowsecurity),
  0,
  'every table in public has RLS enabled (default deny)'
);
select ok(
  not has_table_privilege('anon', 'public.financial_profiles', 'select,insert,update,delete'),
  'anon has no privileges on financial_profiles'
);

-- Alice creates her own profile.
select pg_temp.act_as('11111111-1111-4111-8111-111111111111');
select lives_ok(
  $$ insert into public.financial_profiles (user_id, state)
     values ('11111111-1111-4111-8111-111111111111', pg_temp.doc('{"note":"alice"}')) $$,
  'a user can create their own profile'
);
select throws_ok(
  $$ insert into public.financial_profiles (user_id, state)
     values ('22222222-2222-4222-8222-222222222222', pg_temp.doc()) $$,
  '42501', null,
  'a user cannot create a profile for someone else'
);
select is(
  (select revision from public.financial_profiles), 1::bigint,
  'a new profile starts at revision 1'
);

-- Bob sees, changes and deletes nothing of Alice's.
select pg_temp.act_as('22222222-2222-4222-8222-222222222222');
select is_empty(
  $$ select * from public.financial_profiles $$,
  'another user cannot read the profile'
);
select is_empty(
  $$ update public.financial_profiles set state = pg_temp.doc('{"note":"bob"}')
     where user_id = '11111111-1111-4111-8111-111111111111' returning 1 $$,
  'another user cannot update the profile'
);
select is_empty(
  $$ delete from public.financial_profiles
     where user_id = '11111111-1111-4111-8111-111111111111' returning 1 $$,
  'another user cannot delete the profile'
);
select lives_ok(
  $$ insert into public.financial_profiles (user_id, state)
     values ('22222222-2222-4222-8222-222222222222', pg_temp.doc('{"note":"bob"}')) $$,
  'the other user can create their own profile'
);
select is(
  (select count(*)::int from public.financial_profiles), 1,
  'each user sees exactly one profile: their own'
);

-- Alice's row is untouched, and she cannot move it to Bob or take his.
select pg_temp.act_as('11111111-1111-4111-8111-111111111111');
select is(
  (select state ->> 'note' from public.financial_profiles), 'alice',
  'the owner''s profile is unchanged by the other user'
);
select throws_ok(
  $$ update public.financial_profiles set user_id = '22222222-2222-4222-8222-222222222222' $$,
  '42501', null,
  'a profile cannot be reassigned to another user'
);

-- Bookkeeping is the database's: revision advances, client-sent values are ignored.
select lives_ok(
  $$ update public.financial_profiles set state = pg_temp.doc('{"note":"alice-2"}'), revision = 99 $$,
  'the owner can update their profile'
);
select is(
  (select revision from public.financial_profiles), 2::bigint,
  'each update advances the revision by one, whatever the client sends'
);

-- #73 and shape checks, enforced by the database for every writer.
select throws_ok(
  $$ update public.financial_profiles set state = pg_temp.doc(
       '{"ledger":[{"id":"f1","field":"emergencySavings","value":100,"source":{"kind":"provider_import"}}]}') $$,
  '23514', null,
  'a provider_import fact is refused'
);
select throws_ok(
  $$ update public.financial_profiles set state = pg_temp.doc(
       '{"ledger":[{"id":"f1","field":"emergencySavings","value":100,"proposedBy":"provider","source":{"kind":"manual"}}]}') $$,
  '23514', null,
  'a fact proposed by a provider is refused, whatever its source label'
);
select throws_ok(
  $$ update public.financial_profiles set state = pg_temp.doc(
       '{"ledger":[{"id":"f1","field":"emergencySavings","value":100,"provenance":"provider_verified","source":{"kind":"manual"}}]}') $$,
  '23514', null,
  'a provider-verified fact is refused, whatever its source label'
);
select throws_ok(
  $$ update public.financial_profiles set state = pg_temp.doc('{"progress":[{"provenance":"provider_verified"}]}') $$,
  '23514', null,
  'provider-verified progress is refused'
);
select throws_ok(
  $$ update public.financial_profiles set state = '[]'::jsonb $$,
  '23514', null,
  'a non-object document is refused'
);
select throws_ok(
  $$ update public.financial_profiles set state = pg_temp.doc('{"schemaVersion":"1"}') $$,
  '23514', null,
  'a document whose schemaVersion is not the stored version is refused'
);
select throws_ok(
  $$ update public.financial_profiles set state = pg_temp.doc(jsonb_build_object('pad', repeat('x', 262144))) $$,
  '23514', null,
  'an oversized document is refused'
);

-- Anonymous visitors are denied outright.
select set_config('role', 'anon', true), set_config('request.jwt.claims', '{"role":"anon"}', true);
select throws_ok(
  $$ select * from public.financial_profiles $$,
  '42501', null,
  'anonymous visitors cannot read profiles'
);

-- Deleting an account removes its profile.
reset role;
select set_config('request.jwt.claims', '', true);
delete from auth.users where id = '11111111-1111-4111-8111-111111111111';
select is(
  (select count(*)::int from public.financial_profiles), 1,
  'deleting a user deletes their profile and nothing else'
);

select * from finish();
rollback;
