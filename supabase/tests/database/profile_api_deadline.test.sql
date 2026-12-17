-- S3.2b-1: the service_role deadline that bounds every profile RPC call made through the Data
-- API (migration 20261216000000). Its effect on a real Data API call is checked in
-- supabase/tests/auth-integration.mjs. Local stack only.
begin;
create extension if not exists pgtap with schema extensions;
select plan(3);

select is(
  (select count(*)::int
     from pg_db_role_setting s join pg_roles r on r.oid = s.setrole
    where r.rolname = 'service_role' and s.setdatabase = 0
      and 'statement_timeout=2500ms' = any (s.setconfig)),
  1,
  'service_role has statement_timeout = 2500ms for every database'
);

select is(
  (select count(*)::int
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in ('get_financial_profile', 'save_financial_profile', 'reset_financial_profile')
      and 'lock_timeout=2s' = any (p.proconfig)),
  3,
  'each profile RPC keeps its own 2 s lock_timeout, below the 2.5 s deadline (55P03 reports first)'
);

select is(
  (select array_length(s.setconfig, 1)
     from pg_db_role_setting s join pg_roles r on r.oid = s.setrole
    where r.rolname = 'service_role' and s.setdatabase = 0),
  1,
  'service_role carries no other role-level setting (nothing overrides the RPCs'' lock_timeout)'
);

select * from finish();
rollback;
