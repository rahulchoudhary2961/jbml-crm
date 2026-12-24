// Applies apps/api/migrations/*.sql in name order, each once, each in its own transaction.
//
// Connects as a database superuser (MIGRATION_DATABASE_URL), because the migrations
// create roles and RLS policies. The app itself connects as crm_app (DATABASE_URL).
//
//   node scripts/migrate.mjs             apply pending migrations
//   node scripts/migrate.mjs --baseline  record every migration as applied without running
//                                        it (for a database migrated by hand before this script)
//
// If CRM_APP_PASSWORD is set, the crm_app role's password is changed to it afterwards,
// replacing the development password that 001 sets.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const apiDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const migrationsDir = path.join(apiDir, 'migrations');
const envFile = path.join(apiDir, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const url = process.env.MIGRATION_DATABASE_URL;
if (!url) {
  console.error('Set MIGRATION_DATABASE_URL to a superuser connection string, e.g.');
  console.error('  postgresql://postgres:postgres@localhost:5433/jbml_crm');
  process.exit(1);
}
const baseline = process.argv.includes('--baseline');

const client = new pg.Client({ connectionString: url });
await client.connect();
// A hosted database (such as Neon) gives a role that may create roles but is not a superuser. This makes it a member of each role
// the migrations create, which ALTER DEFAULT PRIVILEGES FOR that role needs. It changes nothing for a superuser.
await client.query("SET createrole_self_grant = 'set, inherit'");
const me = (await client.query('SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user')).rows[0];
// The security functions run as this role and must see every company's rows.
if (!me.rolsuper && !me.rolbypassrls) {
  console.error('This database role can neither act as a superuser nor bypass row security. Use the database owner.');
  process.exit(1);
}
try {
  await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    name TEXT PRIMARY KEY,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`);
  const { rows } = await client.query('SELECT name FROM schema_migrations');
  const applied = new Set(rows.map((r) => r.name));

  const files = readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
  const pending = files.filter((f) => !applied.has(f));

  if (pending.length > 0 && applied.size === 0 && !baseline) {
    const { rows: existing } = await client.query("SELECT to_regclass('public.tenants') AS t");
    if (existing[0].t) {
      console.error('The schema already exists but schema_migrations is empty.');
      console.error('If every migration was applied by hand, run with --baseline once.');
      process.exit(1);
    }
  }

  for (const file of pending) {
    // Some objects are handed to crm_owner, which needs CREATE on the schema for that. A superuser does not need the grant.
    if (!me.rolsuper && (await client.query("SELECT 1 FROM pg_roles WHERE rolname = 'crm_owner'")).rows.length) {
      await client.query('GRANT CREATE ON SCHEMA public TO crm_owner');
    }
    await client.query('BEGIN');
    try {
      if (!baseline) await client.query(readFileSync(path.join(migrationsDir, file), 'utf8'));
      await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file]);
      await client.query('COMMIT');
      console.log(`${baseline ? 'recorded' : 'applied'} ${file}`);
    } catch (err) {
      await client.query('ROLLBACK');
      console.error(`failed ${file}: ${err.message}`);
      process.exit(1);
    }
  }
  if (pending.length === 0) console.log('No pending migrations.');

  if (process.env.CRM_APP_PASSWORD) {
    const quoted = (await client.query('SELECT quote_literal($1) AS q', [process.env.CRM_APP_PASSWORD])).rows[0].q;
    await client.query(`ALTER ROLE crm_app WITH PASSWORD ${quoted}`);
    console.log('Set the crm_app password.');
  }
} finally {
  await client.end();
}
