-- Cross-user isolation, default deny, server-only writes, #73 and #77 (profile generations) for
-- public.financial_profiles. Runs with `supabase test db` against the local stack only. Users and
-- data are fictional. Real concurrent sessions are covered by supabase/tests/concurrency.sh.
begin;
create extension if not exists pgtap with schema extensions;
select plan(81);

insert into auth.users (id, email, aud, role)
values
  ('11111111-1111-4111-8111-111111111111', 'alice@example.test', 'authenticated', 'authenticated'),
  ('22222222-2222-4222-8222-222222222222', 'bob@example.test', 'authenticated', 'authenticated'),
  ('33333333-3333-4333-8333-333333333333', 'carol@example.test', 'authenticated', 'authenticated');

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
-- The document a new or reset profile holds: emptyAppState() in src/lib/state/contracts.ts.
create function pg_temp.empty_doc() returns jsonb language sql as $$
  select '{"schemaVersion":1,"mode":"demo","ledger":[],"goals":[],"goalRevisions":[],"goalChanges":[],"scenarios":[],"actions":[],"progress":[],"turns":[],"events":[],"consent":{"fictionalOnly":false,"provider":false}}'::jsonb;
$$;
create function pg_temp.gen(uid uuid) returns uuid language sql as $$
  select generation from public.financial_profiles where user_id = uid;
$$;
create function pg_temp.rev(uid uuid) returns bigint language sql as $$
  select revision from public.financial_profiles where user_id = uid;
$$;
create function pg_temp.note(uid uuid) returns text language sql as $$
  select state ->> 'note' from public.financial_profiles where user_id = uid;
$$;
-- Remembers a value across role switches (session settings are visible to every role).
create function pg_temp.keep(name text, value text) returns void language sql as $$
  select set_config('test.' || name, value, true);
$$;
create function pg_temp.kept(name text) returns uuid language sql as $$
  select current_setting('test.' || name)::uuid;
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
  not has_table_privilege('service_role', 'public.financial_profiles', 'insert,update,delete'),
  'even the server key cannot insert, update or delete directly: only ensure, save and reset'
);
select col_not_null('public', 'financial_profiles', 'generation', 'every profile has a generation');
select col_type_is('public', 'financial_profiles', 'generation', 'uuid', 'the generation is a uuid');
select hasnt_function(
  'public', 'save_financial_profile', array['uuid', 'jsonb', 'bigint'],
  'the old revision-only save (with its create path) no longer exists'
);
select is(
  (select count(*)::int from pg_proc where proname in
     ('save_financial_profile', 'ensure_financial_profile', 'reset_financial_profile')
     and pronamespace = 'public'::regnamespace),
  3, 'exactly one save, one ensure and one reset function exist'
);
select ok(
  has_function_privilege('service_role', 'public.ensure_financial_profile(uuid)', 'execute')
  and not has_function_privilege('authenticated', 'public.ensure_financial_profile(uuid)', 'execute')
  and not has_function_privilege('anon', 'public.ensure_financial_profile(uuid)', 'execute'),
  'only the server can call ensure_financial_profile'
);
select ok(
  has_function_privilege('service_role', 'public.save_financial_profile(uuid,uuid,bigint,jsonb)', 'execute')
  and not has_function_privilege('authenticated', 'public.save_financial_profile(uuid,uuid,bigint,jsonb)', 'execute')
  and not has_function_privilege('anon', 'public.save_financial_profile(uuid,uuid,bigint,jsonb)', 'execute'),
  'only the server can call save_financial_profile'
);
select ok(
  has_function_privilege('service_role', 'public.reset_financial_profile(uuid,uuid)', 'execute')
  and not has_function_privilege('authenticated', 'public.reset_financial_profile(uuid,uuid)', 'execute')
  and not has_function_privilege('anon', 'public.reset_financial_profile(uuid,uuid)', 'execute'),
  'only the server can call reset_financial_profile'
);
select ok(
  not has_function_privilege('anon', 'public.financial_profiles_empty_state()', 'execute')
  and not has_function_privilege('authenticated', 'public.financial_profiles_empty_state()', 'execute')
  and not has_function_privilege('service_role', 'public.financial_profiles_empty_state()', 'execute'),
  'the empty-document helper is internal'
);
select ok(
  (select bool_and(prosecdef and proconfig @> array['search_path=""']) from pg_proc
    where pronamespace = 'public'::regnamespace
      and proname in ('save_financial_profile', 'ensure_financial_profile', 'reset_financial_profile')),
  'the server functions run as definer with an empty search_path'
);

-- ensure: the server creates (or returns) the profile; clients never create one.
select pg_temp.as_server();
select results_eq(
  $$ select revision, state from public.ensure_financial_profile('11111111-1111-4111-8111-111111111111') $$,
  $$ values (1::bigint, pg_temp.empty_doc()) $$,
  'ensure creates an empty profile at revision 1'
);
select pg_temp.keep('alice_g1', pg_temp.gen('11111111-1111-4111-8111-111111111111')::text);
select isnt(pg_temp.kept('alice_g1'), null::uuid,'ensure gives the new profile a generation');
select results_eq(
  $$ select generation, revision from public.ensure_financial_profile('11111111-1111-4111-8111-111111111111') $$,
  $$ values (pg_temp.kept('alice_g1'), 1::bigint) $$,
  'ensure again returns the same profile: idempotent, nothing recreated'
);
select is(
  (select count(*)::int from public.financial_profiles where user_id = '11111111-1111-4111-8111-111111111111'),
  1, 'ensure never creates a second row'
);
select results_eq(
  $$ select revision from public.ensure_financial_profile('22222222-2222-4222-8222-222222222222') $$,
  $$ values (1::bigint) $$,
  'another user gets their own profile'
);
select isnt(
  pg_temp.gen('22222222-2222-4222-8222-222222222222'), pg_temp.kept('alice_g1'),
  'each profile has its own generation'
);
select throws_ok(
  $$ select * from public.ensure_financial_profile(null) $$,
  '22023', null, 'ensure without a user is refused'
);
select throws_ok(
  $$ select * from public.ensure_financial_profile('99999999-9999-4999-8999-999999999999') $$,
  '23503', null, 'ensure for a user that does not exist creates nothing'
);

-- save: compare-and-set on generation and revision together; never a create.
select is(
  public.save_financial_profile('11111111-1111-4111-8111-111111111111', pg_temp.kept('alice_g1'), 1, pg_temp.doc('{"note":"alice"}')),
  2::bigint, 'saving at the current generation and revision advances the revision'
);
select is(
  public.save_financial_profile('22222222-2222-4222-8222-222222222222', pg_temp.gen('22222222-2222-4222-8222-222222222222'), 1, pg_temp.doc('{"note":"bob"}')),
  2::bigint, 'the other user saves their own profile'
);
select is(
  public.save_financial_profile('11111111-1111-4111-8111-111111111111', pg_temp.kept('alice_g1'), 1, pg_temp.doc('{"note":"stale"}')),
  null::bigint, 'saving at a stale revision is a conflict (null)'
);
select is(
  public.save_financial_profile('11111111-1111-4111-8111-111111111111', gen_random_uuid(), 2, pg_temp.doc('{"note":"wrong-generation"}')),
  null::bigint, 'saving with another generation at the current revision is a conflict (null)'
);
select is(
  public.save_financial_profile('11111111-1111-4111-8111-111111111111', pg_temp.gen('22222222-2222-4222-8222-222222222222'), 2, pg_temp.doc('{"note":"cross-account"}')),
  null::bigint, 'another account''s generation never matches, even at the same revision'
);
select is(pg_temp.note('11111111-1111-4111-8111-111111111111'), 'alice', 'conflicting saves change nothing');
-- Two writers loaded the same version; the first save wins and the second is refused.
select is(
  public.save_financial_profile('11111111-1111-4111-8111-111111111111', pg_temp.kept('alice_g1'), 2, pg_temp.doc('{"note":"writer-1"}')),
  3::bigint, 'the first of two writers from the same version wins'
);
select is(
  public.save_financial_profile('11111111-1111-4111-8111-111111111111', pg_temp.kept('alice_g1'), 2, pg_temp.doc('{"note":"writer-2"}')),
  null::bigint, 'the second writer from the same version is refused, not silently applied'
);
select is(pg_temp.note('11111111-1111-4111-8111-111111111111'), 'writer-1', 'only the winning write is stored');
select throws_ok(
  $$ select public.save_financial_profile('11111111-1111-4111-8111-111111111111', pg_temp.kept('alice_g1'), 0, pg_temp.doc()) $$,
  '22023', null, 'there is no create path: expected revision 0 is refused'
);
select is(
  public.save_financial_profile('33333333-3333-4333-8333-333333333333', gen_random_uuid(), 1, pg_temp.doc('{"note":"delayed"}')),
  null::bigint, 'a save for a user with no profile creates nothing'
);
select is(
  (select count(*)::int from public.financial_profiles where user_id = '33333333-3333-4333-8333-333333333333'),
  0, 'no profile appears for a user who never had one'
);
select throws_ok(
  $$ select public.save_financial_profile(null, pg_temp.kept('alice_g1'), 1, pg_temp.doc()) $$,
  '22023', null, 'a save without a user is refused'
);
select throws_ok(
  $$ select public.save_financial_profile('11111111-1111-4111-8111-111111111111', null, 3, pg_temp.doc()) $$,
  '22023', null, 'a save without a generation is refused'
);
select throws_ok(
  $$ insert into public.financial_profiles (user_id, state)
     values ('33333333-3333-4333-8333-333333333333', pg_temp.doc()) $$,
  '42501', null, 'the server key cannot insert around ensure'
);
select throws_ok(
  $$ update public.financial_profiles set state = pg_temp.doc() $$,
  '42501', null, 'the server key cannot update around save'
);
select throws_ok(
  $$ delete from public.financial_profiles $$,
  '42501', null, 'the server key cannot delete a profile directly: reset instead'
);

-- #73 and shape checks apply to every save.
select throws_ok(
  $$ select public.save_financial_profile('11111111-1111-4111-8111-111111111111', pg_temp.kept('alice_g1'), 3, pg_temp.doc(
       '{"ledger":[{"id":"f1","field":"emergencySavings","value":100,"source":{"kind":"provider_import"}}]}')) $$,
  '23514', null, 'a provider_import fact is refused'
);
select throws_ok(
  $$ select public.save_financial_profile('11111111-1111-4111-8111-111111111111', pg_temp.kept('alice_g1'), 3, pg_temp.doc(
       '{"ledger":[{"id":"f1","field":"emergencySavings","value":100,"proposedBy":"provider","source":{"kind":"manual"}}]}')) $$,
  '23514', null, 'a fact proposed by a provider is refused, whatever its source label'
);
select throws_ok(
  $$ select public.save_financial_profile('11111111-1111-4111-8111-111111111111', pg_temp.kept('alice_g1'), 3, pg_temp.doc(
       '{"ledger":[{"id":"f1","field":"emergencySavings","value":100,"provenance":"provider_verified","source":{"kind":"manual"}}]}')) $$,
  '23514', null, 'a provider-verified fact is refused, whatever its source label'
);
select throws_ok(
  $$ select public.save_financial_profile('11111111-1111-4111-8111-111111111111', pg_temp.kept('alice_g1'), 3,
       pg_temp.doc('{"progress":[{"provenance":"provider_verified"}]}')) $$,
  '23514', null, 'provider-verified progress is refused'
);
select throws_ok(
  $$ select public.save_financial_profile('11111111-1111-4111-8111-111111111111', pg_temp.kept('alice_g1'), 3, '[]'::jsonb) $$,
  '23514', null, 'a non-object document is refused'
);
-- Schema version: present, numeric and explicitly supported (1), or refused.
select throws_ok(
  $$ select public.save_financial_profile('11111111-1111-4111-8111-111111111111', pg_temp.kept('alice_g1'), 3,
       pg_temp.doc() - 'schemaVersion') $$,
  '23514', null, 'a document with no schemaVersion is refused'
);
select throws_ok(
  $$ select public.save_financial_profile('11111111-1111-4111-8111-111111111111', pg_temp.kept('alice_g1'), 3,
       pg_temp.doc('{"schemaVersion":null}')) $$,
  '23514', null, 'a null schemaVersion is refused'
);
select throws_ok(
  $$ select public.save_financial_profile('11111111-1111-4111-8111-111111111111', pg_temp.kept('alice_g1'), 3,
       pg_temp.doc('{"schemaVersion":"1"}')) $$,
  '23514', null, 'a string schemaVersion is refused'
);
select throws_ok(
  $$ select public.save_financial_profile('11111111-1111-4111-8111-111111111111', pg_temp.kept('alice_g1'), 3,
       pg_temp.doc('{"schemaVersion":"abc"}')) $$,
  '23514', null, 'a malformed schemaVersion is refused as a constraint violation, not a cast error'
);
select throws_ok(
  $$ select public.save_financial_profile('11111111-1111-4111-8111-111111111111', pg_temp.kept('alice_g1'), 3,
       pg_temp.doc('{"schemaVersion":1.5}')) $$,
  '23514', null, 'a fractional schemaVersion is refused'
);
select throws_ok(
  $$ select public.save_financial_profile('11111111-1111-4111-8111-111111111111', pg_temp.kept('alice_g1'), 3,
       pg_temp.doc('{"schemaVersion":{"v":1}}')) $$,
  '23514', null, 'a structured schemaVersion is refused'
);
select throws_ok(
  $$ select public.save_financial_profile('11111111-1111-4111-8111-111111111111', pg_temp.kept('alice_g1'), 3,
       pg_temp.doc('{"schemaVersion":2}')) $$,
  '23514', null, 'an unsupported schemaVersion is refused'
);
select throws_ok(
  $$ select public.save_financial_profile('11111111-1111-4111-8111-111111111111', pg_temp.kept('alice_g1'), 3,
       pg_temp.doc(jsonb_build_object('pad', repeat('x', 262144)))) $$,
  '23514', null, 'an oversized document is refused'
);

-- reset ("Delete my data"): empties the profile in place and rotates its generation, only for the
-- generation the request was made from (#77).
select is(
  (select count(*)::int from public.reset_financial_profile('11111111-1111-4111-8111-111111111111', gen_random_uuid())),
  0, 'a reset from a stale or unknown generation is refused'
);
select is(pg_temp.note('11111111-1111-4111-8111-111111111111'), 'writer-1', 'a refused reset changes nothing');
select results_eq(
  $$ select revision from public.reset_financial_profile('11111111-1111-4111-8111-111111111111', pg_temp.kept('alice_g1')) $$,
  $$ values (4::bigint) $$,
  'a reset from the current generation succeeds and advances the revision'
);
select pg_temp.keep('alice_g2', pg_temp.gen('11111111-1111-4111-8111-111111111111')::text);
select isnt(pg_temp.kept('alice_g2'), pg_temp.kept('alice_g1'), 'a reset rotates the generation');
select is(
  (select state from public.financial_profiles where user_id = '11111111-1111-4111-8111-111111111111'),
  pg_temp.empty_doc(), 'a reset leaves only the empty document: the financial content is gone'
);
select is(
  public.save_financial_profile('11111111-1111-4111-8111-111111111111', pg_temp.kept('alice_g1'), 3, pg_temp.doc('{"note":"resurrected"}')),
  null::bigint, 'a stale save from before the reset is refused'
);
select is(
  public.save_financial_profile('11111111-1111-4111-8111-111111111111', pg_temp.kept('alice_g1'), 4, pg_temp.doc('{"note":"resurrected"}')),
  null::bigint, 'an old generation is refused even at the post-reset revision'
);
select is(
  (select count(*)::int from public.reset_financial_profile('11111111-1111-4111-8111-111111111111', pg_temp.kept('alice_g1'))),
  0, 'a second reset from the old generation is refused'
);
select is(
  (select state from public.financial_profiles where user_id = '11111111-1111-4111-8111-111111111111'),
  pg_temp.empty_doc(), 'no stale save or reset brings the cleared data back'
);
select results_eq(
  $$ select generation, revision, state from public.ensure_financial_profile('11111111-1111-4111-8111-111111111111') $$,
  $$ values (pg_temp.kept('alice_g2'), 4::bigint, pg_temp.empty_doc()) $$,
  'a delayed ensure after the reset returns the reset profile, not a new or old one'
);
select is(
  public.save_financial_profile('11111111-1111-4111-8111-111111111111', pg_temp.kept('alice_g2'), 4, pg_temp.doc('{"note":"fresh"}')),
  5::bigint, 'saving from the new generation works'
);
select is(pg_temp.note('22222222-2222-4222-8222-222222222222'), 'bob', 'resetting one profile leaves others untouched');
select throws_ok(
  $$ select * from public.reset_financial_profile(null, pg_temp.kept('alice_g2')) $$,
  '22023', null, 'a reset without a user is refused'
);
select throws_ok(
  $$ select * from public.reset_financial_profile('11111111-1111-4111-8111-111111111111', null) $$,
  '22023', null, 'a reset without a generation is refused'
);

-- Signed-in users read only their own profile and cannot write at all.
select pg_temp.act_as('11111111-1111-4111-8111-111111111111');
select results_eq(
  $$ select user_id::text, state ->> 'note' from public.financial_profiles $$,
  $$ values ('11111111-1111-4111-8111-111111111111', 'fresh') $$,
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
  $$ select public.save_financial_profile('11111111-1111-4111-8111-111111111111', pg_temp.kept('alice_g2'), 5, pg_temp.doc()) $$,
  '42501', null, 'a user cannot call the server save function'
);
select throws_ok(
  $$ select * from public.reset_financial_profile('11111111-1111-4111-8111-111111111111', pg_temp.kept('alice_g2')) $$,
  '42501', null, 'a user cannot call the server reset function'
);
select throws_ok(
  $$ select * from public.ensure_financial_profile('33333333-3333-4333-8333-333333333333') $$,
  '42501', null, 'a user cannot call the server ensure function'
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

-- Bookkeeping, identity and account deletion (as the table owner, which bypasses the grants).
reset role;
select set_config('request.jwt.claims', '', true);
insert into public.financial_profiles (user_id, state, generation, revision)
values ('33333333-3333-4333-8333-333333333333', pg_temp.empty_doc(),
        '00000000-0000-4000-8000-000000000000', 42);
select ok(
  pg_temp.gen('33333333-3333-4333-8333-333333333333') <> '00000000-0000-4000-8000-000000000000'
  and pg_temp.rev('33333333-3333-4333-8333-333333333333') = 1,
  'the database, not the writer, chooses a new profile''s generation and revision'
);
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
  $$ select user_id::text from public.financial_profiles order by 1 $$,
  $$ values ('22222222-2222-4222-8222-222222222222'), ('33333333-3333-4333-8333-333333333333') $$,
  'deleting an account deletes its profile (cascade) and nothing else'
);
select pg_temp.as_server();
select is(
  public.save_financial_profile('11111111-1111-4111-8111-111111111111', pg_temp.kept('alice_g2'), 5, pg_temp.doc('{"note":"after-deletion"}')),
  null::bigint, 'a delayed save after account deletion restores nothing'
);
select throws_ok(
  $$ select * from public.ensure_financial_profile('11111111-1111-4111-8111-111111111111') $$,
  '23503', null, 'a delayed ensure after account deletion recreates nothing'
);

select * from finish();
rollback;
