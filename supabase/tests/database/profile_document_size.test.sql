-- S3.2b-2, revised D3: the stored document's size bound is exactly 1 MiB of jsonb text.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;

select plan(4);

select is(
  (select pg_get_constraintdef(c.oid) from pg_constraint c
    where c.conrelid = 'public.financial_profiles'::regclass and c.conname = 'state_size'),
  'CHECK ((octet_length((state)::text) <= 1048576))',
  'state_size allows at most 1 MiB of jsonb text'
);

-- Boundary, measured on the same expression the constraint uses. A document whose jsonb text is
-- exactly 1,048,576 bytes is allowed; one byte more is not.
create temp table sized on commit drop as
  select n, ('{"schemaVersion": 1, "pad": "' || repeat('x', n) || '"}')::jsonb as state
    from (values (1048576 - length('{"pad": "", "schemaVersion": 1}'))) v(n);
select is(
  (select octet_length(state::text) from sized), 1048576, 'the boundary document is exactly 1 MiB'
);
select ok(
  (select octet_length(state::text) <= 1048576 from sized),
  'a document of exactly 1 MiB satisfies the constraint expression'
);
select ok(
  (select not (octet_length((state || '{"x": 1}'::jsonb)::text) <= 1048576) from sized),
  'one more key exceeds it'
);

select * from finish();
rollback;
