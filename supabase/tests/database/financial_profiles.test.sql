-- public.financial_profiles: server-only access through three session-bound RPCs (S3.2a),
-- active-session authorization, privileges, #73, and the #77 profile generations (S3.1).
-- Runs with `supabase test db` against the local stack only. Users, sessions and data are
-- fictional. Real concurrent sessions: supabase/tests/concurrency.sh; real Auth:
-- supabase/tests/auth-integration.mjs.
begin;
create extension if not exists pgtap with schema extensions;
select plan(125);

-- Fictional accounts. dave is banned, erin's ban has expired, frank is soft-deleted, gina is an
-- anonymous user.
insert into auth.users (id, email, aud, role, banned_until, deleted_at, is_anonymous)
values
  ('11111111-1111-4111-8111-111111111111', 'alice@example.test', 'authenticated', 'authenticated', null, null, false),
  ('22222222-2222-4222-8222-222222222222', 'bob@example.test', 'authenticated', 'authenticated', null, null, false),
  ('33333333-3333-4333-8333-333333333333', 'carol@example.test', 'authenticated', 'authenticated', null, null, false),
  ('44444444-4444-4444-8444-444444444444', 'dave@example.test', 'authenticated', 'authenticated', now() + interval '1 day', null, false),
  ('55555555-5555-4555-8555-555555555555', 'erin@example.test', 'authenticated', 'authenticated', now() - interval '1 day', null, false),
  ('66666666-6666-4666-8666-666666666666', 'frank@example.test', 'authenticated', 'authenticated', null, now() - interval '1 hour', false),
  ('77777777-7777-4777-8777-777777777777', null, 'authenticated', 'authenticated', null, null, true);

-- Their Auth sessions (the `session_id` claim of their access tokens).
insert into auth.sessions (id, user_id, created_at, updated_at, not_after)
values
  ('a1000000-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', now(), now(), null),
  ('a2000000-0000-4000-8000-000000000002', '11111111-1111-4111-8111-111111111111', now(), now(), null),
  ('a3000000-0000-4000-8000-000000000003', '11111111-1111-4111-8111-111111111111', now(), now(), now() - interval '1 minute'),
  ('a4000000-0000-4000-8000-000000000004', '11111111-1111-4111-8111-111111111111', now(), now(), now() + interval '20 milliseconds'),
  ('b1000000-0000-4000-8000-000000000001', '22222222-2222-4222-8222-222222222222', now(), now(), null),
  ('c1000000-0000-4000-8000-000000000001', '33333333-3333-4333-8333-333333333333', now(), now(), null),
  ('d1000000-0000-4000-8000-000000000001', '44444444-4444-4444-8444-444444444444', now(), now(), null),
  ('e1000000-0000-4000-8000-000000000001', '55555555-5555-4555-8555-555555555555', now(), now(), null),
  ('f1000000-0000-4000-8000-000000000001', '66666666-6666-4666-8666-666666666666', now(), now(), null),
  ('91000000-0000-4000-8000-000000000001', '77777777-7777-4777-8777-777777777777', now(), now(), null);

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
-- Test-only inspection and revocation, as the table owner, whatever role is active.
create function pg_temp.gen(uid uuid) returns uuid language sql security definer set search_path = '' as $$
  select generation from public.financial_profiles where user_id = uid;
$$;
create function pg_temp.rev(uid uuid) returns bigint language sql security definer set search_path = '' as $$
  select revision from public.financial_profiles where user_id = uid;
$$;
create function pg_temp.note(uid uuid) returns text language sql security definer set search_path = '' as $$
  select state ->> 'note' from public.financial_profiles where user_id = uid;
$$;
create function pg_temp.stored(uid uuid) returns jsonb language sql security definer set search_path = '' as $$
  select state from public.financial_profiles where user_id = uid;
$$;
create function pg_temp.rows(uid uuid) returns int language sql security definer set search_path = '' as $$
  select count(*)::int from public.financial_profiles where user_id = uid;
$$;
create function pg_temp.revoke_session(sid uuid) returns void language sql security definer set search_path = '' as $$
  delete from auth.sessions where id = sid;
$$;
-- RPC results as 'status:revision' ('-' when absent), as the active role.
create function pg_temp.get(uid uuid, sid uuid) returns text language sql as $$
  select g.status || ':' || coalesce(g.revision::text, '-') from public.get_financial_profile(uid, sid) g;
$$;
create function pg_temp.save(uid uuid, sid uuid, g uuid, r bigint, d jsonb) returns text language sql as $$
  select s.status || ':' || coalesce(s.revision::text, '-') from public.save_financial_profile(uid, sid, g, r, d) s;
$$;
create function pg_temp.reset(uid uuid, sid uuid, g uuid) returns text language sql as $$
  select r.status || ':' || coalesce(r.revision::text, '-') from public.reset_financial_profile(uid, sid, g) r;
$$;
-- Remembers a value across role switches (session settings are visible to every role).
create function pg_temp.keep(name text, value text) returns void language sql as $$
  select set_config('test.' || name, value, true);
$$;
create function pg_temp.kept(name text) returns uuid language sql as $$
  select current_setting('test.' || name)::uuid;
$$;
-- Every financial-profile function in public: the three RPCs and six internal helpers
-- (authorize, ensure, save, reset, empty state, bookkeeping trigger).
create function pg_temp.profile_functions() returns setof regprocedure language sql as $$
  select p.oid::regprocedure from pg_proc p
   where p.pronamespace = 'public'::regnamespace and p.proname like '%financial_profile%';
$$;

-- ---------------------------------------------------------------------------------------------
-- Structure and privileges.
select ok(
  (select relrowsecurity from pg_class where oid = 'public.financial_profiles'::regclass),
  'RLS stays enabled on financial_profiles'
);
select is(
  (select count(*)::int from pg_tables where schemaname = 'public' and not rowsecurity), 0,
  'every table in public has RLS enabled (default deny)'
);
select is(
  (select count(*)::int from pg_policy where polrelid = 'public.financial_profiles'::regclass), 0,
  'no policy grants any role rows: default deny even if a privilege were granted by mistake'
);
select ok(
  not has_table_privilege('anon', 'public.financial_profiles', 'select,insert,update,delete,truncate,references,trigger'),
  'anon has no privileges on financial_profiles'
);
select ok(
  not has_table_privilege('authenticated', 'public.financial_profiles', 'select,insert,update,delete,truncate,references,trigger'),
  'signed-in users have no direct access: profiles are server-only'
);
select ok(
  not has_table_privilege('service_role', 'public.financial_profiles', 'select,insert,update,delete,truncate,references,trigger'),
  'even the server key has no direct table access: only the three RPCs'
);
select ok(
  not has_table_privilege('authenticator', 'public.financial_profiles', 'select,insert,update,delete'),
  'the Data API login role has no access either'
);
select ok(
  has_table_privilege('postgres', 'public.financial_profiles', 'select,insert,update,delete'),
  'database administration (the owner) keeps full access'
);
select col_not_null('public', 'financial_profiles', 'generation', 'every profile has a generation');
select col_type_is('public', 'financial_profiles', 'generation', 'uuid', 'the generation is a uuid');
select hasnt_function('public', 'save_financial_profile', array['uuid', 'jsonb', 'bigint'], 'the S1 save signature is gone');
select hasnt_function('public', 'save_financial_profile', array['uuid', 'uuid', 'bigint', 'jsonb'], 'the S3.1 save signature is no longer public');
select hasnt_function('public', 'reset_financial_profile', array['uuid', 'uuid'], 'the S3.1 reset signature is no longer public');
select hasnt_function('public', 'ensure_financial_profile', array['uuid'], 'the S3.1 ensure function is no longer public');
select results_eq(
  $$ select f::text from pg_temp.profile_functions() f
      where has_function_privilege('service_role', f, 'execute') order by 1 $$,
  $$ values ('get_financial_profile(uuid,uuid)'),
            ('reset_financial_profile(uuid,uuid,uuid)'),
            ('save_financial_profile(uuid,uuid,uuid,bigint,jsonb)') $$,
  'the server key can execute exactly the three session-bound RPCs'
);
select is(
  (select count(*)::int from pg_temp.profile_functions() f, unnest(array['anon', 'authenticated', 'authenticator']) r
    where has_function_privilege(r, f, 'execute')),
  0, 'anon, signed-in users and the Data API login role can execute no profile function'
);
select is(
  (select count(*)::int from pg_temp.profile_functions() f join pg_proc p on p.oid = f
    where p.proacl is null or exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0)),
  0, 'no profile function has a PUBLIC (or default) execute grant'
);
select is(
  (select count(*)::int from pg_temp.profile_functions()), 9,
  'three RPCs plus six internal helpers (authorize, ensure, save, reset, empty state, bookkeeping)'
);
select ok(
  (select bool_and(p.prosecdef and p.proconfig @> array['search_path=""']) from pg_proc p
    where p.oid in (select f from pg_temp.profile_functions() f)
      and p.proname not in ('financial_profiles_empty_state', 'financial_profiles_bookkeeping')),
  'every profile function except the constant empty state and the trigger runs as definer with an empty search_path'
);
select ok(
  (select bool_and(p.proconfig @> array['lock_timeout=2s']) from pg_proc p
    where p.oid in ('public.get_financial_profile(uuid,uuid)'::regprocedure,
                    'public.save_financial_profile(uuid,uuid,uuid,bigint,jsonb)'::regprocedure,
                    'public.reset_financial_profile(uuid,uuid,uuid)'::regprocedure)),
  'every RPC bounds its lock waits (lock_timeout 2s)'
);
select is(
  (select provolatile::text from pg_proc where oid = 'public.financial_profile_authorize(uuid,uuid)'::regprocedure),
  'v', 'authorization is volatile: it takes row locks and reads the clock'
);

-- ---------------------------------------------------------------------------------------------
-- Session authorization (as the server).
select pg_temp.as_server();
select results_eq(
  $$ select status, revision, state from public.get_financial_profile(
       '11111111-1111-4111-8111-111111111111', 'a1000000-0000-4000-8000-000000000001') $$,
  $$ values ('ok'::text, 1::bigint, pg_temp.empty_doc()) $$,
  'an active session gets (and initializes) an empty profile at revision 1'
);
select pg_temp.keep('alice_g1', pg_temp.gen('11111111-1111-4111-8111-111111111111')::text);
select isnt(pg_temp.kept('alice_g1'), null::uuid, 'the new profile has a generation');
select results_eq(
  $$ select generation, revision from public.get_financial_profile(
       '11111111-1111-4111-8111-111111111111', 'a2000000-0000-4000-8000-000000000002') $$,
  $$ values (pg_temp.kept('alice_g1'), 1::bigint) $$,
  'get is idempotent across the same account''s sessions: nothing recreated'
);
select is(pg_temp.rows('11111111-1111-4111-8111-111111111111'), 1, 'get never creates a second row');
select is(
  pg_temp.get('22222222-2222-4222-8222-222222222222', 'b1000000-0000-4000-8000-000000000001'),
  'ok:1', 'another account gets its own profile'
);
select isnt(pg_temp.gen('22222222-2222-4222-8222-222222222222'), pg_temp.kept('alice_g1'), 'each profile has its own generation');
select throws_ok(
  $$ select * from public.get_financial_profile(null, 'a1000000-0000-4000-8000-000000000001') $$,
  '22023', null, 'a request without a user is invalid'
);
select throws_ok(
  $$ select * from public.get_financial_profile('11111111-1111-4111-8111-111111111111', null) $$,
  '22023', null, 'a request without a session is invalid'
);
select is(
  pg_temp.get('33333333-3333-4333-8333-333333333333', gen_random_uuid()),
  'session_inactive:-', 'a session that does not exist is inactive'
);
select is(pg_temp.rows('33333333-3333-4333-8333-333333333333'), 0, 'an unauthorized get creates no profile');
select is(
  pg_temp.get('11111111-1111-4111-8111-111111111111', 'b1000000-0000-4000-8000-000000000001'),
  'session_inactive:-', 'another account''s session never authorizes this account'
);
select is(
  pg_temp.get('22222222-2222-4222-8222-222222222222', 'a1000000-0000-4000-8000-000000000001'),
  'session_inactive:-', 'and the reverse'
);
select is(
  pg_temp.get('11111111-1111-4111-8111-111111111111', 'a3000000-0000-4000-8000-000000000003'),
  'session_inactive:-', 'a session past its not_after is inactive'
);
select pg_sleep(0.05);
select is(
  pg_temp.get('11111111-1111-4111-8111-111111111111', 'a4000000-0000-4000-8000-000000000004'),
  'session_inactive:-', 'expiry is judged on the clock after locking, not the transaction start time'
);
select is(
  pg_temp.get('44444444-4444-4444-8444-444444444444', 'd1000000-0000-4000-8000-000000000001'),
  'session_inactive:-', 'a banned account is refused'
);
select is(
  pg_temp.get('55555555-5555-4555-8555-555555555555', 'e1000000-0000-4000-8000-000000000001'),
  'ok:1', 'an account whose ban has expired is allowed again'
);
select is(
  pg_temp.get('66666666-6666-4666-8666-666666666666', 'f1000000-0000-4000-8000-000000000001'),
  'session_inactive:-', 'a deleted account is refused'
);
select is(
  pg_temp.get('77777777-7777-4777-8777-777777777777', '91000000-0000-4000-8000-000000000001'),
  'session_inactive:-', 'an anonymous account is refused'
);
select is(
  pg_temp.get('99999999-9999-4999-8999-999999999999', gen_random_uuid()),
  'session_inactive:-', 'an account that does not exist is inactive, not an error'
);
select is(
  pg_temp.get('11111111-1111-4111-8111-111111111111', 'a2000000-0000-4000-8000-000000000002'),
  'ok:1', 'a second active session of the same account works'
);
select pg_temp.revoke_session('a2000000-0000-4000-8000-000000000002');
select is(
  pg_temp.get('11111111-1111-4111-8111-111111111111', 'a2000000-0000-4000-8000-000000000002'),
  'session_inactive:-', 'a revoked (deleted) session is refused immediately'
);
select is(
  pg_temp.get('11111111-1111-4111-8111-111111111111', 'a1000000-0000-4000-8000-000000000001'),
  'ok:1', 'revoking one session leaves the account''s other sessions working'
);

-- ---------------------------------------------------------------------------------------------
-- save: compare-and-set on generation and revision together (S3.1), never a create.
select is(
  pg_temp.save('11111111-1111-4111-8111-111111111111', 'a1000000-0000-4000-8000-000000000001', pg_temp.kept('alice_g1'), 1, pg_temp.doc('{"note":"alice"}')),
  'ok:2', 'saving at the current generation and revision advances the revision'
);
select is(
  pg_temp.save('22222222-2222-4222-8222-222222222222', 'b1000000-0000-4000-8000-000000000001', pg_temp.gen('22222222-2222-4222-8222-222222222222'), 1, pg_temp.doc('{"note":"bob"}')),
  'ok:2', 'the other account saves its own profile'
);
select is(
  pg_temp.save('11111111-1111-4111-8111-111111111111', 'a1000000-0000-4000-8000-000000000001', pg_temp.kept('alice_g1'), 1, pg_temp.doc('{"note":"stale"}')),
  'conflict:-', 'saving at a stale revision is a conflict'
);
select is(
  pg_temp.save('11111111-1111-4111-8111-111111111111', 'a1000000-0000-4000-8000-000000000001', gen_random_uuid(), 2, pg_temp.doc('{"note":"wrong-generation"}')),
  'conflict:-', 'saving with another generation is a conflict'
);
select is(
  pg_temp.save('11111111-1111-4111-8111-111111111111', 'a1000000-0000-4000-8000-000000000001', pg_temp.gen('22222222-2222-4222-8222-222222222222'), 2, pg_temp.doc('{"note":"cross-account"}')),
  'conflict:-', 'another account''s generation never matches'
);
select is(pg_temp.note('11111111-1111-4111-8111-111111111111'), 'alice', 'conflicting saves change nothing');
select is(
  pg_temp.save('11111111-1111-4111-8111-111111111111', 'a1000000-0000-4000-8000-000000000001', pg_temp.kept('alice_g1'), 2, pg_temp.doc('{"note":"writer-1"}')),
  'ok:3', 'the first of two writers from the same version wins'
);
select is(
  pg_temp.save('11111111-1111-4111-8111-111111111111', 'a1000000-0000-4000-8000-000000000001', pg_temp.kept('alice_g1'), 2, pg_temp.doc('{"note":"writer-2"}')),
  'conflict:-', 'the second writer from the same version is refused'
);
select is(pg_temp.note('11111111-1111-4111-8111-111111111111'), 'writer-1', 'only the winning write is stored');
select throws_ok(
  $$ select * from public.save_financial_profile('11111111-1111-4111-8111-111111111111', 'a1000000-0000-4000-8000-000000000001', pg_temp.kept('alice_g1'), 0, pg_temp.doc()) $$,
  '22023', null, 'there is no create path: expected revision 0 is invalid'
);
select is(
  pg_temp.save('33333333-3333-4333-8333-333333333333', 'c1000000-0000-4000-8000-000000000001', gen_random_uuid(), 1, pg_temp.doc('{"note":"delayed"}')),
  'conflict:-', 'an authorized save for an account with no profile creates nothing'
);
select is(pg_temp.rows('33333333-3333-4333-8333-333333333333'), 0, 'still no profile for that account');
select throws_ok(
  $$ select * from public.save_financial_profile(null, 'a1000000-0000-4000-8000-000000000001', pg_temp.kept('alice_g1'), 3, pg_temp.doc()) $$,
  '22023', null, 'a save without a user is invalid'
);
select throws_ok(
  $$ select * from public.save_financial_profile('11111111-1111-4111-8111-111111111111', null, pg_temp.kept('alice_g1'), 3, pg_temp.doc()) $$,
  '22023', null, 'a save without a session is invalid'
);
select throws_ok(
  $$ select * from public.save_financial_profile('11111111-1111-4111-8111-111111111111', 'a1000000-0000-4000-8000-000000000001', null, 3, pg_temp.doc()) $$,
  '22023', null, 'a save without a generation is invalid'
);
select throws_ok(
  $$ select * from public.save_financial_profile('11111111-1111-4111-8111-111111111111', 'a1000000-0000-4000-8000-000000000001', pg_temp.kept('alice_g1'), 3, null) $$,
  '22023', null, 'a save without a document is invalid'
);
select is(
  pg_temp.save('11111111-1111-4111-8111-111111111111', 'a3000000-0000-4000-8000-000000000003', pg_temp.kept('alice_g1'), 3, pg_temp.doc('{"note":"expired-session"}')),
  'session_inactive:-', 'a save from an expired session is refused'
);
select is(
  pg_temp.save('11111111-1111-4111-8111-111111111111', 'b1000000-0000-4000-8000-000000000001', pg_temp.kept('alice_g1'), 3, pg_temp.doc('{"note":"foreign-session"}')),
  'session_inactive:-', 'a save with another account''s session is refused'
);
select is(
  pg_temp.save('11111111-1111-4111-8111-111111111111', 'a2000000-0000-4000-8000-000000000002', pg_temp.kept('alice_g1'), 3, pg_temp.doc('{"note":"revoked-session"}')),
  'session_inactive:-', 'a save from a revoked session is refused'
);
select is(pg_temp.note('11111111-1111-4111-8111-111111111111'), 'writer-1', 'refused saves change nothing');
select throws_ok(
  $$ insert into public.financial_profiles (user_id, state) values ('33333333-3333-4333-8333-333333333333', pg_temp.doc()) $$,
  '42501', null, 'the server key cannot insert around the RPCs'
);
select throws_ok(
  $$ update public.financial_profiles set state = pg_temp.doc() $$,
  '42501', null, 'the server key cannot update around the RPCs'
);
select throws_ok(
  $$ delete from public.financial_profiles $$,
  '42501', null, 'the server key cannot delete a profile directly'
);
select throws_ok(
  $$ select * from public.financial_profiles $$,
  '42501', null, 'the server key cannot read profiles directly'
);

-- #73 and shape checks apply to every save; a refused save leaves no partial change.
select throws_ok(
  $$ select * from public.save_financial_profile('11111111-1111-4111-8111-111111111111', 'a1000000-0000-4000-8000-000000000001', pg_temp.kept('alice_g1'), 3, pg_temp.doc(
       '{"ledger":[{"id":"f1","field":"emergencySavings","value":100,"source":{"kind":"provider_import"}}]}')) $$,
  '23514', null, 'a provider_import fact is refused'
);
select throws_ok(
  $$ select * from public.save_financial_profile('11111111-1111-4111-8111-111111111111', 'a1000000-0000-4000-8000-000000000001', pg_temp.kept('alice_g1'), 3, pg_temp.doc(
       '{"ledger":[{"id":"f1","field":"emergencySavings","value":100,"proposedBy":"provider","source":{"kind":"manual"}}]}')) $$,
  '23514', null, 'a fact proposed by a provider is refused, whatever its source label'
);
select throws_ok(
  $$ select * from public.save_financial_profile('11111111-1111-4111-8111-111111111111', 'a1000000-0000-4000-8000-000000000001', pg_temp.kept('alice_g1'), 3, pg_temp.doc(
       '{"ledger":[{"id":"f1","field":"emergencySavings","value":100,"provenance":"provider_verified","source":{"kind":"manual"}}]}')) $$,
  '23514', null, 'a provider-verified fact is refused, whatever its source label'
);
select throws_ok(
  $$ select * from public.save_financial_profile('11111111-1111-4111-8111-111111111111', 'a1000000-0000-4000-8000-000000000001', pg_temp.kept('alice_g1'), 3,
       pg_temp.doc('{"progress":[{"provenance":"provider_verified"}]}')) $$,
  '23514', null, 'provider-verified progress is refused'
);
select throws_ok(
  $$ select * from public.save_financial_profile('11111111-1111-4111-8111-111111111111', 'a1000000-0000-4000-8000-000000000001', pg_temp.kept('alice_g1'), 3, '[]'::jsonb) $$,
  '23514', null, 'a non-object document is refused'
);
select throws_ok(
  $$ select * from public.save_financial_profile('11111111-1111-4111-8111-111111111111', 'a1000000-0000-4000-8000-000000000001', pg_temp.kept('alice_g1'), 3,
       pg_temp.doc() - 'schemaVersion') $$,
  '23514', null, 'a document with no schemaVersion is refused'
);
select throws_ok(
  $$ select * from public.save_financial_profile('11111111-1111-4111-8111-111111111111', 'a1000000-0000-4000-8000-000000000001', pg_temp.kept('alice_g1'), 3,
       pg_temp.doc('{"schemaVersion":null}')) $$,
  '23514', null, 'a null schemaVersion is refused'
);
select throws_ok(
  $$ select * from public.save_financial_profile('11111111-1111-4111-8111-111111111111', 'a1000000-0000-4000-8000-000000000001', pg_temp.kept('alice_g1'), 3,
       pg_temp.doc('{"schemaVersion":"1"}')) $$,
  '23514', null, 'a string schemaVersion is refused'
);
select throws_ok(
  $$ select * from public.save_financial_profile('11111111-1111-4111-8111-111111111111', 'a1000000-0000-4000-8000-000000000001', pg_temp.kept('alice_g1'), 3,
       pg_temp.doc('{"schemaVersion":"abc"}')) $$,
  '23514', null, 'a malformed schemaVersion is refused as a constraint violation, not a cast error'
);
select throws_ok(
  $$ select * from public.save_financial_profile('11111111-1111-4111-8111-111111111111', 'a1000000-0000-4000-8000-000000000001', pg_temp.kept('alice_g1'), 3,
       pg_temp.doc('{"schemaVersion":1.5}')) $$,
  '23514', null, 'a fractional schemaVersion is refused'
);
select throws_ok(
  $$ select * from public.save_financial_profile('11111111-1111-4111-8111-111111111111', 'a1000000-0000-4000-8000-000000000001', pg_temp.kept('alice_g1'), 3,
       pg_temp.doc('{"schemaVersion":{"v":1}}')) $$,
  '23514', null, 'a structured schemaVersion is refused'
);
select throws_ok(
  $$ select * from public.save_financial_profile('11111111-1111-4111-8111-111111111111', 'a1000000-0000-4000-8000-000000000001', pg_temp.kept('alice_g1'), 3,
       pg_temp.doc('{"schemaVersion":2}')) $$,
  '23514', null, 'an unsupported schemaVersion is refused'
);
select throws_ok(
  $$ select * from public.save_financial_profile('11111111-1111-4111-8111-111111111111', 'a1000000-0000-4000-8000-000000000001', pg_temp.kept('alice_g1'), 3,
       pg_temp.doc(jsonb_build_object('pad', repeat('x', 1048576)))) $$,
  '23514', null, 'a document over 1 MiB (jsonb text) is refused'
);
select ok(
  pg_temp.note('11111111-1111-4111-8111-111111111111') = 'writer-1' and pg_temp.rev('11111111-1111-4111-8111-111111111111') = 3,
  'every refused save rolled back completely: document and revision unchanged'
);

-- ---------------------------------------------------------------------------------------------
-- reset ("Delete my data"): empties in place and rotates the generation, only from the current
-- generation and only for an active session (#77).
select is(
  pg_temp.reset('11111111-1111-4111-8111-111111111111', 'a1000000-0000-4000-8000-000000000001', gen_random_uuid()),
  'conflict:-', 'a reset from a stale or unknown generation is a conflict'
);
select is(pg_temp.note('11111111-1111-4111-8111-111111111111'), 'writer-1', 'a refused reset changes nothing');
select is(
  pg_temp.reset('11111111-1111-4111-8111-111111111111', 'a3000000-0000-4000-8000-000000000003', pg_temp.kept('alice_g1')),
  'session_inactive:-', 'a reset from an expired session is refused'
);
select is(
  pg_temp.reset('11111111-1111-4111-8111-111111111111', 'b1000000-0000-4000-8000-000000000001', pg_temp.kept('alice_g1')),
  'session_inactive:-', 'a reset with another account''s session is refused'
);
select is(pg_temp.note('11111111-1111-4111-8111-111111111111'), 'writer-1', 'unauthorized resets change nothing');
select is(
  pg_temp.reset('11111111-1111-4111-8111-111111111111', 'a1000000-0000-4000-8000-000000000001', pg_temp.kept('alice_g1')),
  'ok:4', 'a reset from the current generation succeeds and advances the revision'
);
select pg_temp.keep('alice_g2', pg_temp.gen('11111111-1111-4111-8111-111111111111')::text);
select isnt(pg_temp.kept('alice_g2'), pg_temp.kept('alice_g1'), 'a reset rotates the generation');
select is(pg_temp.stored('11111111-1111-4111-8111-111111111111'), pg_temp.empty_doc(), 'a reset leaves only the empty document');
select is(
  pg_temp.save('11111111-1111-4111-8111-111111111111', 'a1000000-0000-4000-8000-000000000001', pg_temp.kept('alice_g1'), 3, pg_temp.doc('{"note":"resurrected"}')),
  'conflict:-', 'a stale save from before the reset is refused'
);
select is(
  pg_temp.save('11111111-1111-4111-8111-111111111111', 'a1000000-0000-4000-8000-000000000001', pg_temp.kept('alice_g1'), 4, pg_temp.doc('{"note":"resurrected"}')),
  'conflict:-', 'an old generation is refused even at the post-reset revision'
);
select is(
  pg_temp.reset('11111111-1111-4111-8111-111111111111', 'a1000000-0000-4000-8000-000000000001', pg_temp.kept('alice_g1')),
  'conflict:-', 'a second reset from the old generation is refused'
);
select is(pg_temp.stored('11111111-1111-4111-8111-111111111111'), pg_temp.empty_doc(), 'no stale save or reset brings cleared data back');
select results_eq(
  $$ select status, generation, revision, state from public.get_financial_profile(
       '11111111-1111-4111-8111-111111111111', 'a1000000-0000-4000-8000-000000000001') $$,
  $$ values ('ok'::text, pg_temp.kept('alice_g2'), 4::bigint, pg_temp.empty_doc()) $$,
  'a get after the reset returns the reset profile, not a new or old one'
);
select is(
  pg_temp.save('11111111-1111-4111-8111-111111111111', 'a1000000-0000-4000-8000-000000000001', pg_temp.kept('alice_g2'), 4, pg_temp.doc('{"note":"fresh"}')),
  'ok:5', 'saving from the new generation works'
);
select is(pg_temp.note('22222222-2222-4222-8222-222222222222'), 'bob', 'resetting one profile leaves others untouched');
select throws_ok(
  $$ select * from public.reset_financial_profile(null, 'a1000000-0000-4000-8000-000000000001', pg_temp.kept('alice_g2')) $$,
  '22023', null, 'a reset without a user is invalid'
);
select throws_ok(
  $$ select * from public.reset_financial_profile('11111111-1111-4111-8111-111111111111', null, pg_temp.kept('alice_g2')) $$,
  '22023', null, 'a reset without a session is invalid'
);
select throws_ok(
  $$ select * from public.reset_financial_profile('11111111-1111-4111-8111-111111111111', 'a1000000-0000-4000-8000-000000000001', null) $$,
  '22023', null, 'a reset without a generation is invalid'
);

-- Internal helpers are not callable by the server key either.
select throws_ok(
  $$ select public.financial_profile_authorize('11111111-1111-4111-8111-111111111111', 'a1000000-0000-4000-8000-000000000001') $$,
  '42501', null, 'the server key cannot call the authorization helper directly'
);
select throws_ok(
  $$ select * from public.financial_profile_ensure('33333333-3333-4333-8333-333333333333') $$,
  '42501', null, 'the server key cannot call the internal ensure (no unauthorized creation)'
);
select throws_ok(
  $$ select public.financial_profile_save_cas('11111111-1111-4111-8111-111111111111', pg_temp.kept('alice_g2'), 5, pg_temp.doc()) $$,
  '42501', null, 'the server key cannot call the internal save (no unauthorized write)'
);
select throws_ok(
  $$ select * from public.financial_profile_reset_cas('11111111-1111-4111-8111-111111111111', pg_temp.kept('alice_g2')) $$,
  '42501', null, 'the server key cannot call the internal reset'
);
select throws_ok(
  $$ select public.financial_profiles_empty_state() $$,
  '42501', null, 'the server key cannot call the empty-document helper'
);
select ok(
  (select bool_and(not p.prosecdef and p.proconfig @> array['search_path=""']) from pg_proc p
    where p.proname in ('financial_profiles_empty_state', 'financial_profiles_bookkeeping')
      and p.pronamespace = 'public'::regnamespace),
  'the empty state and the trigger run as invoker with an empty search_path'
);

-- ---------------------------------------------------------------------------------------------
-- Signed-in users and anonymous visitors: no direct access and no RPCs.
select pg_temp.act_as('11111111-1111-4111-8111-111111111111');
select throws_ok($$ select * from public.financial_profiles $$, '42501', null, 'a user cannot read even their own profile directly');
select throws_ok(
  $$ update public.financial_profiles set state = pg_temp.doc('{"note":"direct"}') $$,
  '42501', null, 'a user cannot update directly'
);
select throws_ok(
  $$ insert into public.financial_profiles (user_id, state) values ('11111111-1111-4111-8111-111111111111', pg_temp.doc()) $$,
  '42501', null, 'a user cannot insert directly'
);
select throws_ok($$ delete from public.financial_profiles $$, '42501', null, 'a user cannot delete directly');
select throws_ok(
  $$ select * from public.get_financial_profile('11111111-1111-4111-8111-111111111111', 'a1000000-0000-4000-8000-000000000001') $$,
  '42501', null, 'a user cannot call the get RPC'
);
select throws_ok(
  $$ select * from public.save_financial_profile('11111111-1111-4111-8111-111111111111', 'a1000000-0000-4000-8000-000000000001', pg_temp.kept('alice_g2'), 5, pg_temp.doc()) $$,
  '42501', null, 'a user cannot call the save RPC'
);
select throws_ok(
  $$ select * from public.reset_financial_profile('11111111-1111-4111-8111-111111111111', 'a1000000-0000-4000-8000-000000000001', pg_temp.kept('alice_g2')) $$,
  '42501', null, 'a user cannot call the reset RPC'
);
select throws_ok(
  $$ select public.financial_profile_authorize('11111111-1111-4111-8111-111111111111', 'a1000000-0000-4000-8000-000000000001') $$,
  '42501', null, 'a user cannot call the authorization helper'
);
select throws_ok(
  $$ select * from public.financial_profile_ensure('11111111-1111-4111-8111-111111111111') $$,
  '42501', null, 'a user cannot call the internal ensure'
);
select set_config('role', 'anon', true), set_config('request.jwt.claims', '{"role":"anon"}', true);
select throws_ok($$ select * from public.financial_profiles $$, '42501', null, 'anonymous visitors cannot read profiles');
select throws_ok(
  $$ select * from public.get_financial_profile('11111111-1111-4111-8111-111111111111', 'a1000000-0000-4000-8000-000000000001') $$,
  '42501', null, 'anonymous visitors cannot call the get RPC'
);

-- ---------------------------------------------------------------------------------------------
-- Bookkeeping, identity and account deletion (as the table owner, which bypasses the grants).
reset role;
select set_config('request.jwt.claims', '', true);
insert into public.financial_profiles (user_id, state, generation, revision)
values ('33333333-3333-4333-8333-333333333333', pg_temp.empty_doc(), '00000000-0000-4000-8000-000000000000', 42);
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
  $$ update public.financial_profiles set schema_version = 2, state = pg_temp.doc('{"schemaVersion":2}')
      where user_id = '22222222-2222-4222-8222-222222222222' $$,
  '23514', null, 'an unsupported stored version is refused even when document and column agree'
);
delete from auth.users where id = '11111111-1111-4111-8111-111111111111';
select results_eq(
  $$ select user_id::text from public.financial_profiles order by 1 $$,
  $$ values ('22222222-2222-4222-8222-222222222222'), ('33333333-3333-4333-8333-333333333333'),
            ('55555555-5555-4555-8555-555555555555') $$,
  'deleting an account deletes its profile (cascade) and nothing else'
);
select is(
  (select count(*)::int from auth.sessions where user_id = '11111111-1111-4111-8111-111111111111'), 0,
  'deleting an account removes its sessions'
);
select pg_temp.as_server();
select is(
  pg_temp.save('11111111-1111-4111-8111-111111111111', 'a1000000-0000-4000-8000-000000000001', pg_temp.kept('alice_g2'), 5, pg_temp.doc('{"note":"after-deletion"}')),
  'session_inactive:-', 'a delayed save after account deletion is refused'
);
select is(
  pg_temp.get('11111111-1111-4111-8111-111111111111', 'a1000000-0000-4000-8000-000000000001'),
  'session_inactive:-', 'a delayed get after account deletion recreates nothing'
);
select is(
  pg_temp.reset('11111111-1111-4111-8111-111111111111', 'a1000000-0000-4000-8000-000000000001', pg_temp.kept('alice_g2')),
  'session_inactive:-', 'a delayed reset after account deletion is refused'
);
select is(pg_temp.rows('11111111-1111-4111-8111-111111111111'), 0, 'the deleted account has no profile');

select * from finish();
rollback;
