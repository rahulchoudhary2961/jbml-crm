import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { CrmSettingsController } from '../src/crm-lists/crm-settings.controller.js';

/** How people's names are written on screen (CRM-28): the company chooses, the stored name never changes. */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Name format', () => {
  let admin: Pool, db: DatabaseService, settings: CrmSettingsController;
  let tenant: string, other: string, owner: string;
  const req = (tenantId: string) => ({ tenantId, userId: owner });
  const person = async (t: string, first: string | null, last: string | null, salutation: string | null) =>
    (await db.query(`SELECT crm_person_name($1, $2, $3) AS n`, [first, last, salutation], { tenantId: t })).rows[0].n;
  const lead = async (name: string, first: string, last: string | null, company: string | null) =>
    (await db.query(`SELECT crm_lead_name($1, $2, $3, 'Mr.', $4) AS n`, [name, first, last, company], { tenantId: tenant })).rows[0].n;

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    await admin.query(`SELECT set_config('app.system', 'on', false)`);
    [tenant, other] = (await admin.query(`INSERT INTO tenants (name) VALUES ('Names A'), ('Names B') RETURNING id`)).rows.map((r) => r.id);
    owner = (await admin.query(`INSERT INTO users (email, full_name, password_hash) VALUES ($1, 'Ann', 'x') RETURNING id`, [`names.${Date.now()}@example.com`])).rows[0].id;
    await admin.query(`INSERT INTO memberships (tenant_id, user_id, role) VALUES ($1, $3, 'owner'), ($2, $3, 'owner')`, [tenant, other, owner]);
    db = new DatabaseService();
    await db.onModuleInit();
    settings = new CrmSettingsController(db);
  });
  afterAll(async () => {
    await admin.query(`DELETE FROM tenants WHERE id = ANY($1::uuid[])`, [[tenant, other]]);
    await admin.query(`DELETE FROM users WHERE id = $1`, [owner]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('writes first name then last name until the company chooses', async () => {
    expect(await person(tenant, 'Amit', 'Sharma', 'Mr.')).toBe('Amit Sharma');
    expect(await person(tenant, 'Amit', null, null)).toBe('Amit');
    // A deal without a contact has no name, not an empty one.
    expect(await person(tenant, null, null, null)).toBeNull();
  });

  it('writes the salutation and last name, and keeps the full name when one is missing', async () => {
    await settings.save(req(tenant), { name_format: 'salutation_last' });
    expect(await person(tenant, 'Amit', 'Sharma', 'Mr.')).toBe('Mr. Sharma');
    expect(await person(tenant, 'Amit', 'Sharma', null)).toBe('Amit Sharma');
    expect(await person(tenant, 'Amit', null, 'Mr.')).toBe('Amit');
    expect(await person(other, 'Amit', 'Sharma', 'Mr.')).toBe('Amit Sharma');
  });

  it('writes the last name first, but never turns a business name round', async () => {
    await settings.save(req(tenant), { name_format: 'last_first' });
    expect(await person(tenant, 'Amit', 'Sharma', 'Mr.')).toBe('Sharma Amit');
    expect(await lead('Amit Sharma', 'Amit', 'Sharma', 'Acme')).toBe('Sharma Amit');
    expect(await lead('Acme Traders', 'Acme', 'Traders', 'acme traders')).toBe('Acme Traders');
  });

  it('keeps the choice when another setting is saved, and refuses an unknown one', async () => {
    expect((await settings.save(req(tenant), { relative_times: true })).name_format).toBe('last_first');
    await expect(settings.save(req(tenant), { name_format: 'shouting' })).rejects.toThrow(/name_format/);
  });
});
