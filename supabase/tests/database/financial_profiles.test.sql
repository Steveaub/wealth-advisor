-- Cross-user isolation, default deny, server-only writes and #73 for public.financial_profiles.
-- Runs with `supabase test db` against the local stack only. Users and data are fictional.
begin;
create extension if not exists pgtap with schema extensions;
select plan(38);

insert into auth.users (id, email, aud, role)
values
  ('11111111-1111-4111-8111-111111111111', 'alice@example.test', 'authenticated', 'authenticated'),
  ('22222222-2222-4222-8222-222222222222', 'bob@example.test', 'authenticated', 'authenticated');

create function pg_temp.act_as(uid uuid) returns void language sql as $$
  select set_config('role', 'authenticated', true),
         set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated')::text, true);
$$;
create function pg_temp.as_server() returns void language sql as $$
  select set_config('role', 'service_role', true),
         set_config('request.jwt.claims', '{"role":"service_role"}', true);
$$;
create function pg_temp.doc(extra jsonb default '{}') returns jsonb language sql as $$
  select jsonb_build_object('schemaVersion', 1, 'mode', 'demo', 'ledger', '[]'::jsonb, 'progress', '[]'::jsonb) || extra;
$$;

-- Structure and privileges.
select ok(
  (select relrowsecurity from pg_class where oid = 'public.financial_profiles'::regclass),
  'RLS is enabled on financial_profiles'
);
select is(
  (select count(*)::int from pg_tables where schemaname = 'public' and not rowsecurity), 0,
  'every table in public has RLS enabled (default deny)'
);
select ok(
  not has_table_privilege('anon', 'public.financial_profiles', 'select,insert,update,delete'),
  'anon has no privileges on financial_profiles'
);
select ok(
  has_table_privilege('authenticated', 'public.financial_profiles', 'select')
  and not has_table_privilege('authenticated', 'public.financial_profiles', 'insert,update,delete'),
  'signed-in users can only read: no direct writes that skip server validation'
);
select ok(
  not has_table_privilege('service_role', 'public.financial_profiles', 'insert,update'),
  'even the server key cannot insert or update directly: only the compare-and-set save'
);
select ok(
  not has_function_privilege('authenticated', 'public.save_financial_profile(uuid,jsonb,bigint)', 'execute')
  and not has_function_privilege('anon', 'public.save_financial_profile(uuid,jsonb,bigint)', 'execute'),
  'only the server can call save_financial_profile'
);

-- The server saves through compare-and-set.
select pg_temp.as_server();
select is(
  public.save_financial_profile('11111111-1111-4111-8111-111111111111', pg_temp.doc('{"note":"alice"}'), 0),
  1::bigint, 'creating a profile returns revision 1'
);
select is(
  public.save_financial_profile('11111111-1111-4111-8111-111111111111', pg_temp.doc('{"note":"again"}'), 0),
  null::bigint, 'creating again when a profile exists is a conflict (null)'
);
select is(
  public.save_financial_profile('22222222-2222-4222-8222-222222222222', pg_temp.doc('{"note":"bob"}'), 0),
  1::bigint, 'another user gets their own profile'
);
select is(
  public.save_financial_profile('11111111-1111-4111-8111-111111111111', pg_temp.doc('{"note":"alice-2"}'), 1),
  2::bigint, 'saving at the current revision advances it'
);
select is(
  public.save_financial_profile('11111111-1111-4111-8111-111111111111', pg_temp.doc('{"note":"stale"}'), 1),
  null::bigint, 'saving at a stale revision is a conflict (null)'
);
select is(
  (select state ->> 'note' from public.financial_profiles where user_id = '11111111-1111-4111-8111-111111111111'),
  'alice-2', 'a conflicting save changes nothing'
);
select throws_ok(
  $$ insert into public.financial_profiles (user_id, state)
     values ('11111111-1111-4111-8111-111111111111', pg_temp.doc()) $$,
  '42501', null, 'the server key cannot insert around the save function'
);
select throws_ok(
  $$ update public.financial_profiles set state = pg_temp.doc() $$,
  '42501', null, 'the server key cannot update around the save function'
);
select throws_ok(
  $$ select public.save_financial_profile(null, pg_temp.doc(), 0) $$,
  '22023', null, 'a save without a user is refused'
);

-- #73 and shape checks apply to every save.
select throws_ok(
  $$ select public.save_financial_profile('11111111-1111-4111-8111-111111111111', pg_temp.doc(
       '{"ledger":[{"id":"f1","field":"emergencySavings","value":100,"source":{"kind":"provider_import"}}]}'), 2) $$,
  '23514', null, 'a provider_import fact is refused'
);
select throws_ok(
  $$ select public.save_financial_profile('11111111-1111-4111-8111-111111111111', pg_temp.doc(
       '{"ledger":[{"id":"f1","field":"emergencySavings","value":100,"proposedBy":"provider","source":{"kind":"manual"}}]}'), 2) $$,
  '23514', null, 'a fact proposed by a provider is refused, whatever its source label'
);
select throws_ok(
  $$ select public.save_financial_profile('11111111-1111-4111-8111-111111111111', pg_temp.doc(
       '{"ledger":[{"id":"f1","field":"emergencySavings","value":100,"provenance":"provider_verified","source":{"kind":"manual"}}]}'), 2) $$,
  '23514', null, 'a provider-verified fact is refused, whatever its source label'
);
select throws_ok(
  $$ select public.save_financial_profile('11111111-1111-4111-8111-111111111111',
       pg_temp.doc('{"progress":[{"provenance":"provider_verified"}]}'), 2) $$,
  '23514', null, 'provider-verified progress is refused'
);
select throws_ok(
  $$ select public.save_financial_profile('11111111-1111-4111-8111-111111111111', '[]'::jsonb, 2) $$,
  '23514', null, 'a non-object document is refused'
);
-- Schema version: present, numeric and explicitly supported (1), or refused.
select throws_ok(
  $$ select public.save_financial_profile('11111111-1111-4111-8111-111111111111',
       pg_temp.doc() - 'schemaVersion', 2) $$,
  '23514', null, 'a document with no schemaVersion is refused'
);
select throws_ok(
  $$ select public.save_financial_profile('11111111-1111-4111-8111-111111111111',
       pg_temp.doc('{"schemaVersion":null}'), 2) $$,
  '23514', null, 'a null schemaVersion is refused'
);
select throws_ok(
  $$ select public.save_financial_profile('11111111-1111-4111-8111-111111111111',
       pg_temp.doc('{"schemaVersion":"1"}'), 2) $$,
  '23514', null, 'a string schemaVersion is refused'
);
select throws_ok(
  $$ select public.save_financial_profile('11111111-1111-4111-8111-111111111111',
       pg_temp.doc('{"schemaVersion":"abc"}'), 2) $$,
  '23514', null, 'a malformed schemaVersion is refused as a constraint violation, not a cast error'
);
select throws_ok(
  $$ select public.save_financial_profile('11111111-1111-4111-8111-111111111111',
       pg_temp.doc('{"schemaVersion":1.5}'), 2) $$,
  '23514', null, 'a fractional schemaVersion is refused'
);
select throws_ok(
  $$ select public.save_financial_profile('11111111-1111-4111-8111-111111111111',
       pg_temp.doc('{"schemaVersion":{"v":1}}'), 2) $$,
  '23514', null, 'a structured schemaVersion is refused'
);
select throws_ok(
  $$ select public.save_financial_profile('11111111-1111-4111-8111-111111111111',
       pg_temp.doc('{"schemaVersion":2}'), 2) $$,
  '23514', null, 'an unsupported schemaVersion is refused'
);
select throws_ok(
  $$ select public.save_financial_profile('11111111-1111-4111-8111-111111111111',
       pg_temp.doc(jsonb_build_object('pad', repeat('x', 262144))), 2) $$,
  '23514', null, 'an oversized document is refused'
);

-- Signed-in users read only their own profile and cannot write at all.
select pg_temp.act_as('11111111-1111-4111-8111-111111111111');
select results_eq(
  $$ select user_id::text, state ->> 'note' from public.financial_profiles $$,
  $$ values ('11111111-1111-4111-8111-111111111111', 'alice-2') $$,
  'a user reads exactly their own profile'
);
select throws_ok(
  $$ update public.financial_profiles set state = pg_temp.doc('{"note":"direct"}') $$,
  '42501', null, 'a user cannot update even their own profile directly'
);
select throws_ok(
  $$ insert into public.financial_profiles (user_id, state)
     values ('11111111-1111-4111-8111-111111111111', pg_temp.doc()) $$,
  '42501', null, 'a user cannot insert directly'
);
select throws_ok(
  $$ delete from public.financial_profiles $$,
  '42501', null, 'a user cannot delete directly'
);
select throws_ok(
  $$ select public.save_financial_profile('11111111-1111-4111-8111-111111111111', pg_temp.doc(), 2) $$,
  '42501', null, 'a user cannot call the server save function'
);

select pg_temp.act_as('22222222-2222-4222-8222-222222222222');
select results_eq(
  $$ select state ->> 'note' from public.financial_profiles $$,
  $$ values ('bob') $$,
  'another user sees only their own profile, never the first user''s'
);

-- Anonymous visitors are denied outright.
select set_config('role', 'anon', true), set_config('request.jwt.claims', '{"role":"anon"}', true);
select throws_ok(
  $$ select * from public.financial_profiles $$,
  '42501', null, 'anonymous visitors cannot read profiles'
);

-- Identity never changes, and deleting an account removes its profile only.
reset role;
select set_config('request.jwt.claims', '', true);
select throws_ok(
  $$ update public.financial_profiles set user_id = '22222222-2222-4222-8222-222222222222'
     where user_id = '11111111-1111-4111-8111-111111111111' $$,
  '42501', null, 'a profile cannot be reassigned to another user, even by the owner role'
);
select throws_ok(
  $$ update public.financial_profiles
        set schema_version = 2, state = pg_temp.doc('{"schemaVersion":2}')
      where user_id = '22222222-2222-4222-8222-222222222222' $$,
  '23514', null, 'an unsupported stored version is refused even when document and column agree'
);
delete from auth.users where id = '11111111-1111-4111-8111-111111111111';
select results_eq(
  $$ select user_id::text from public.financial_profiles $$,
  $$ values ('22222222-2222-4222-8222-222222222222') $$,
  'deleting a user deletes their profile and nothing else'
);

select * from finish();
rollback;
