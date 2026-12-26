import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { AssignmentRulesService } from '../src/assignment-rules/assignment-rules.service.js';
import { requestWho } from '../src/common/request-context.js';
import { CustomFieldsService } from '../src/custom-fields/custom-fields.service.js';
import { DatabaseService } from '../src/database/database.service.js';
import { BoardFieldsService } from '../src/form-layouts/board-fields.service.js';
import { LeadStagesService } from '../src/leads/lead-stages.service.js';
import { LeadsService } from '../src/leads/leads.service.js';

/** The boards' quick form and cards (CRM-03, CRM-06, ADM-13): whose choice counts, what is refused, and a lead that starts in a later stage. */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Board fields', () => {
  let admin: Pool;
  let db: DatabaseService;
  let boards: BoardFieldsService;
  let cf: CustomFieldsService;
  let leads: LeadsService;
  let tenantA: string, tenantB: string, owner: string, member: string, other: string;
  const stamp = Date.now();
  const as = (userId: string, tenantId = tenantA) => ({ tenantId, userId });
  const inName = <T>(userId: string, fn: () => Promise<T>) => requestWho.run({ tenantId: tenantA, userId }, fn);

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    [tenantA, tenantB] = (await admin.query(`INSERT INTO tenants (name) VALUES ('Boards A'), ('Boards B') RETURNING id`)).rows.map((r) => r.id);
    [owner, member, other] = (
      await admin.query(`INSERT INTO users (email, password_hash) VALUES ($1, 'x'), ($2, 'x'), ($3, 'x') RETURNING id`, [`own.b${stamp}@example.com`, `mem.b${stamp}@example.com`, `oth.b${stamp}@example.com`])
    ).rows.map((r) => r.id);
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $4, 'owner'), ($2, $4, 'member'), ($3, $5, 'owner')`, [owner, member, other, tenantA, tenantB]);
    db = new DatabaseService();
    await db.onModuleInit();
    cf = new CustomFieldsService(db);
    boards = new BoardFieldsService(db, cf);
    const notifications = { create: async () => undefined, notify: async () => undefined } as never;
    leads = new LeadsService(db, new AssignmentRulesService(db, notifications), notifications, new LeadStagesService(db), cf);
  });

  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id IN ($1, $2)', [tenantA, tenantB]);
    await admin.query('DELETE FROM users WHERE id IN ($1, $2, $3)', [owner, member, other]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('goes from the person’s choice to the company’s to the built-in set, for each list on its own', async () => {
    expect(await boards.get(as(member), 'lead')).toMatchObject({ quick: null, card: null, can_own: true, can_standard: false });
    await boards.save(as(owner), 'standard', { entity: 'lead', quick: ['phone', 'source'], card: ['source'] });
    expect(await boards.get(as(member), 'lead')).toMatchObject({ quick: ['phone', 'source'], card: ['source'] });
    await boards.save(as(member), 'me', { entity: 'lead', card: ['city', 'city', 'phone'] });
    expect(await boards.get(as(member), 'lead')).toMatchObject({ quick: ['phone', 'source'], card: ['city', 'phone'], mine: { quick: null } });
    // Nobody else sees one person's choice, and it can be taken back.
    expect(await boards.get(as(owner), 'lead')).toMatchObject({ card: ['source'], mine: { card: null } });
    expect((await boards.save(as(member), 'me', { entity: 'lead', card: null })).card).toEqual(['source']);
    // An empty list is a choice too: only the name shows.
    expect((await boards.save(as(member), 'me', { entity: 'lead', card: [] })).card).toEqual([]);
    expect(await boards.get(as(other, tenantB), 'lead')).toMatchObject({ quick: null, card: null });
  });

  it('refuses unknown kinds and fields, and a default from someone who may not set it', async () => {
    await expect(boards.get(as(owner), 'item')).rejects.toThrow(/Choose leads/);
    await expect(boards.save(as(owner), 'standard', { entity: 'lead', quick: ['nope'] })).rejects.toThrow(/no longer exists/);
    await expect(boards.save(as(owner), 'standard', { entity: 'lead', quick: 'phone' })).rejects.toThrow(/as a list/);
    await expect(boards.save(as(owner), 'standard', { entity: 'lead' })).rejects.toThrow(/Choose the fields/);
    await expect(boards.save(as(member), 'standard', { entity: 'lead', quick: [] })).rejects.toThrow(/permission/);
  });

  it('takes custom fields, but not one the person cannot see', async () => {
    const open = await cf.create(as(owner), { entity: 'deal', label: 'Fabric', type: 'text' });
    const hidden = await cf.create(as(owner), { entity: 'deal', label: 'Margin', type: 'number', visible_to: [owner] });
    expect((await boards.save(as(member), 'me', { entity: 'deal', quick: ['value', open.code] })).quick).toEqual(['value', open.code]);
    await expect(boards.save(as(member), 'me', { entity: 'deal', card: [hidden.code] })).rejects.toThrow(/no longer exists/);
  });

  it('starts a lead in the stage it was added to, with that stage’s fields filled in', async () => {
    await admin.query(`UPDATE lead_stages SET required_fields = '{source}' WHERE tenant_id = $1 AND code = (SELECT code FROM lead_stages WHERE tenant_id = $1 AND semantic = 'open' AND code <> 'new' ORDER BY position LIMIT 1)`, [tenantA]);
    const later = (await admin.query(`SELECT code FROM lead_stages WHERE tenant_id = $1 AND semantic = 'open' AND code <> 'new' ORDER BY position LIMIT 1`, [tenantA])).rows[0].code as string;
    const add = (body: Record<string, unknown>, who = owner) => inName(who, () => leads.createLead(tenantA, body as never, who));
    await expect(add({ name: 'Asha', status: later })).rejects.toThrow(/Fill in the/);
    expect((await add({ name: 'Asha', source: 'Call', status: later })).status).toBe(later);
    expect((await add({ name: 'Bina' })).status).toBe('new');
    await expect(add({ name: 'Chitra', status: 'converted' })).rejects.toThrow(/open stage/);
    await expect(add({ name: 'Chitra', status: 'nowhere' })).rejects.toThrow(/does not exist/);

    // A role that may not enter the stage cannot add straight into it, though it may still add in the first stage.
    const role = (await admin.query(`SELECT r.id FROM crm_roles r WHERE r.tenant_id = $1 AND r.is_default LIMIT 1`, [tenantA])).rows[0]?.id;
    expect(role).toBeTruthy();
    await admin.query(`INSERT INTO crm_role_stage_permissions (role_id, tenant_id, entity, stage, action, level) VALUES ($1, $2, 'lead', $3, 'enter', 'none')`, [role, tenantA, later]);
    await expect(add({ name: 'Dev', source: 'Call', status: later }, member)).rejects.toThrow(/straight into/);
    expect((await add({ name: 'Dev', source: 'Call' }, member)).status).toBe('new');
  });
});
