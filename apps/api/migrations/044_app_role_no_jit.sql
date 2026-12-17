-- The app runs with JIT off: the API turns it off in every transaction it opens. This also sets it for the app's role, for tools and
-- scripts that connect as it. Every query on a CRM record carries row-level-security sub-plans, which raises its estimated cost past
-- PostgreSQL's JIT threshold; compiling them took about 30 seconds for the per-person counters query, which runs in under half a
-- second without it. JIT only helps long analytic queries.
-- A database login that may not change role settings must not fail the deploy: the per-transaction setting is what the app relies on.
DO $$
BEGIN
  ALTER ROLE crm_app SET jit = off;
EXCEPTION WHEN insufficient_privilege THEN
  RAISE NOTICE 'Could not set jit = off on the crm_app role (not enough privilege); the API sets it per transaction.';
END
$$;
