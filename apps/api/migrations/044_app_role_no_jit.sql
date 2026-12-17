-- The app's connections run with JIT off (also set on each connection by the API). Every query on a CRM record carries row-level-security
-- sub-plans, which raises its estimated cost past PostgreSQL's JIT threshold; compiling them took about 30 seconds for the per-person
-- counters query, which runs in under half a second without it. JIT only helps long analytic queries.
ALTER ROLE crm_app SET jit = off;
