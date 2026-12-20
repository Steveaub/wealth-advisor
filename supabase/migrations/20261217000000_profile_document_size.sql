-- S3.2b-2: revised D3 (founder decision, December 17, 2026). The stored profile document may
-- reach 1 MiB in jsonb's text form (the constraint measures octet_length(state::text)).
--
-- The application refuses any schema-parsed document whose compact JSON exceeds 512 KiB before
-- the database is called. jsonb's text form adds at most one space after each ':' and ',', so it
-- stays under twice the compact size: this constraint is defense in depth, not the primary limit.
-- Measured (T-V9): the heavy realistic profile is 232,133 bytes compact and 248,182 as jsonb text.
--
-- Only the size constraint changes. Every other constraint, the RPCs and the grants are unchanged.
-- Applied locally only; a hosted project needs separate founder approval.
alter table public.financial_profiles drop constraint state_size;
alter table public.financial_profiles
  add constraint state_size check (octet_length(state::text) <= 1048576);
