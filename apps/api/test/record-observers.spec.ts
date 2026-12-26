import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { ChatService } from '../src/collab/chat.service.js';
import { NotificationsService } from '../src/collab/notifications.service.js';
import { bulkObservers, getObservers, openRecordChat, setObservers, type ObservedType } from '../src/collab/observers.js';
import { canEditSql } from '../src/common/access.js';
import { bulkRecords } from '../src/common/bulk.js';
import { requestWho } from '../src/common/request-context.js';
import { PeopleService } from '../src/tasks/people.service.js';

/**
 * Observers and the chat of every kind of record (CRM-25, COL-03, ADM-05). Ann owns the company; Raj and Sue hold a role that reaches
 * only their own records; Vic's role reaches none; Zed is in another company.
 */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';
const TABLES = { lead: 'leads', deal: 'deals', contact: 'contacts', company: 'companies', invoice: 'invoices', item: 'crm_items' } as const;
const TYPES = Object.keys(TABLES) as ObservedType[];

describe('Observers and record chats', () => {
  let admin: Pool, db: DatabaseService, chat: ChatService;
  let tenant: string, other: string, ann: string, raj: string, sue: string, vic: string, zed: string, role: string, itemType: string, quote: string;
  const id = {} as Record<ObservedType, string>;
  const ctx = (userId: string, tenantId = tenant) => ({ tenantId, userId });
  const as = <T>(who: string, fn: () => Promise<T>, t = tenant) => requestWho.run({ tenantId: t, userId: who }, fn);
  const q = async (sql: string, p: unknown[] = []) => (await admin.query(sql, p)).rows as any[];
  const set = (who: string, type: ObservedType, users: string[], rec = id[type]) => as(who, () => setObservers(db, ctx(who), type, rec, users));
  const sees = async (who: string, type: ObservedType) => (await as(who, () => db.query(`SELECT ${canEditSql(TABLES[type], 'r')} AS can_edit FROM ${TABLES[type]} r WHERE id = $1`, [id[type]], ctx(who)))).rows[0]?.can_edit;
  const writes = async (who: string, type: ObservedType) => (await as(who, () => db.query(`UPDATE ${TABLES[type]} SET updated_at = now() WHERE id = $1`, [id[type]], ctx(who)))).rowCount;
  const level = (entity: string, action: string, value: string) => (entity === 'item'
    ? q(`INSERT INTO crm_role_type_permissions (role_id, tenant_id, record_type_id, action, level) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (role_id, record_type_id, action) DO UPDATE SET level = EXCLUDED.level`, [role, tenant, itemType, action, value])
    : q(`INSERT INTO crm_role_permissions (role_id, tenant_id, entity, action, level) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (role_id, entity, action) DO UPDATE SET level = EXCLUDED.level`, [role, tenant, entity, action, value]));
  const told = async (who: string) => (await q(`SELECT title FROM notifications WHERE user_id = $1 ORDER BY created_at DESC, id LIMIT 1`, [who]))[0]?.title;

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    await q(`SELECT set_config('app.system', 'on', false)`);
    [tenant, other] = (await q(`INSERT INTO tenants (name, plan) VALUES ('Observers', 'standard'), ('Observers B', 'standard') RETURNING id`)).map((r) => r.id);
    const stamp = Date.now();
    [ann, raj, sue, vic, zed] = (await q(`INSERT INTO users (email, password_hash) SELECT n || '.ob${stamp}@example.com', 'x' FROM unnest(ARRAY['ann', 'raj', 'sue', 'vic', 'zed']) WITH ORDINALITY x(n, o) ORDER BY o RETURNING id`)).map((r) => r.id);
    await q(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $6, 'owner'), ($2, $6, 'member'), ($3, $6, 'member'), ($4, $6, 'member'), ($5, $7, 'owner')`, [ann, raj, sue, vic, zed, tenant, other]);
    role = (await q(`INSERT INTO crm_roles (tenant_id, name) VALUES ($1, 'Own only') RETURNING id`, [tenant]))[0].id;
    const none = (await q(`INSERT INTO crm_roles (tenant_id, name) VALUES ($1, 'Nothing') RETURNING id`, [tenant]))[0].id;
    await q(`INSERT INTO crm_role_members (tenant_id, role_id, user_id) VALUES ($1, $2, $3), ($1, $2, $4), ($1, $5, $6)`, [tenant, role, raj, sue, none, vic]);
    itemType = (await q(`INSERT INTO crm_record_types (tenant_id, name) VALUES ($1, 'Visits') RETURNING id`, [tenant]))[0].id;
    for (const e of ['lead', 'deal', 'contact', 'company', 'invoice', 'quote', 'item']) for (const a of ['read', 'edit']) await level(e, a, 'own');
    const pipe = (await q(`INSERT INTO pipelines (tenant_id, name) VALUES ($1, 'Sales') RETURNING id`, [tenant]))[0].id;
    const stage = (await q(`INSERT INTO pipeline_stages (pipeline_id, name, position) VALUES ($1, 'New', 1) RETURNING id`, [pipe]))[0].id;
    id.lead = (await q(`INSERT INTO leads (tenant_id, name, status, owner_id) VALUES ($1, 'Lead', 'new', $2) RETURNING id`, [tenant, ann]))[0].id;
    id.deal = (await q(`INSERT INTO deals (tenant_id, name, pipeline_id, stage_id, owner_id) VALUES ($1, 'Deal', $2, $3, $4) RETURNING id`, [tenant, pipe, stage, ann]))[0].id;
    id.contact = (await q(`INSERT INTO contacts (tenant_id, first_name, owner_id) VALUES ($1, 'Asha', $2) RETURNING id`, [tenant, ann]))[0].id;
    id.company = (await q(`INSERT INTO companies (tenant_id, name, owner_id) VALUES ($1, 'Acme', $2) RETURNING id`, [tenant, ann]))[0].id;
    const doc = async (type: string) => (await q(`INSERT INTO invoices (tenant_id, invoice_number, invoice_type, financial_year, owner_id) VALUES ($1, 'OB-' || $2::text, $2::text, '2026-27', $3) RETURNING id`, [tenant, type, ann]))[0].id;
    id.invoice = await doc('invoice');
    quote = await doc('quote');
    const itemStage = (await q(`INSERT INTO crm_record_type_stages (tenant_id, record_type_id, name, position) VALUES ($1, $2, 'Open', 1) RETURNING id`, [tenant, itemType]))[0].id;
    id.item = (await q(`INSERT INTO crm_items (tenant_id, record_type_id, title, stage_id, owner_id) VALUES ($1, $2, 'Visit', $3, $4) RETURNING id`, [tenant, itemType, itemStage, ann]))[0].id;
    db = new DatabaseService();
    await db.onModuleInit();
    chat = new ChatService(db, new PeopleService(db), {} as any, new NotificationsService(db));
  });
  afterAll(async () => {
    await q('DELETE FROM tenants WHERE id IN ($1, $2)', [tenant, other]);
    await q('DELETE FROM users WHERE id = ANY($1::uuid[])', [[ann, raj, sue, vic, zed]]);
    await admin.end();
    await db?.onModuleDestroy();
  });

  for (const type of TYPES) {
    it(`${type}: an observer may open it, changes it only with the switch, and is told when added and removed`, async () => {
      expect(await sees(raj, type)).toBeUndefined();
      expect((await set(ann, type, [raj, vic])).map((o) => o.user_id).sort()).toEqual([raj, vic].sort());
      expect(await told(raj)).toMatch(/^You are now watching /);
      expect(await sees(raj, type)).toBe(false);
      expect(await writes(raj, type)).toBe(0);
      expect(await sees(sue, type)).toBeUndefined();
      // A role that reads none of this kind of record keeps its holder out.
      expect(await sees(vic, type)).toBeUndefined();
      // Someone who can only look cannot bring a colleague in, through the service or around it.
      await expect(set(raj, type, [raj, sue])).rejects.toThrow(/does not let you change/);
      const ins = type === 'lead' ? `INSERT INTO lead_observers (tenant_id, lead_id, user_id) VALUES ($1, $2, $3)` : `INSERT INTO crm_observers (tenant_id, record_id, user_id, record_type) VALUES ($1, $2, $3, '${type}')`;
      await expect(as(raj, () => db.query(ins, [tenant, id[type], sue], ctx(raj)))).rejects.toThrow(/cannot choose who observes it/);
      await level(type, 'observer', 'all');
      expect(await sees(raj, type)).toBe(true);
      expect(await writes(raj, type)).toBe(1);
      expect(await writes(sue, type)).toBe(0);
      await level(type, 'observer', 'none');
      // Another company neither sees nor changes the list.
      await expect(as(zed, () => getObservers(db, ctx(zed, other), type, id[type]), other)).rejects.toThrow(/not found/);
      await expect(as(zed, () => setObservers(db, ctx(zed, other), type, id[type], [zed]), other)).rejects.toThrow(/not found/);
      await expect(set(ann, type, [zed])).rejects.toThrow(/active in your team/);
      expect(await set(ann, type, [])).toEqual([]);
      expect(await told(raj)).toMatch(/^You are no longer watching /);
      expect(await sees(raj, type)).toBeUndefined();
    });
  }

  it('writes the change on the record’s history, also when it takes the person who makes it off the record', async () => {
    await level('contact', 'observer', 'all');
    await set(ann, 'contact', [raj]);
    expect(await set(raj, 'contact', [])).toEqual([]);
    expect(await sees(raj, 'contact')).toBeUndefined();
    await level('contact', 'observer', 'none');
    const h = await q(`SELECT old_value, new_value, user_id FROM crm_history WHERE contact_id = $1 AND field = 'Observers' ORDER BY created_at DESC LIMIT 1`, [id.contact]);
    expect(h[0]).toMatchObject({ new_value: null, user_id: raj });
    expect(h[0].old_value).toMatch(/raj/i);
    expect((await q(`SELECT 1 FROM deal_activities WHERE deal_id = $1 AND body LIKE 'Changed observers%'`, [id.deal])).length).toBeGreaterThan(0);
  });

  it('quotes have none, and an unknown kind is refused', async () => {
    await expect(set(ann, 'invoice', [raj], quote)).rejects.toThrow(/not found/);
    expect(await as(ann, () => bulkObservers(db, ctx(ann), 'invoice', [quote], [raj]))).toMatchObject({ updated: 0 });
    await expect(as(ann, () => db.query(`INSERT INTO crm_observers (tenant_id, record_id, user_id, record_type) VALUES ($1, $2, $3, 'invoice')`, [tenant, quote, raj], ctx(ann)))).rejects.toThrow(/cannot choose/);
    await expect(set(ann, 'toString' as any, [raj], quote)).rejects.toThrow(/no observers/);
  });

  it('adds, removes and replaces for many records, leaving alone those the person may not change', async () => {
    const [a, b] = (await q(`INSERT INTO contacts (tenant_id, first_name, owner_id) VALUES ($1, 'A', $2), ($1, 'B', $3) RETURNING id`, [tenant, raj, ann])).map((r) => r.id);
    const run = (who: string, mode: 'add' | 'remove' | 'replace', users: string[]) => as(who, () => bulkRecords(db, ctx(who), 'contacts', { ids: [a, b], action: 'observers', user_ids: users, mode }, async () => []));
    expect(await run(raj, 'add', [sue])).toMatchObject({ updated: 1, skipped: [{ id: b }] });
    expect(await run(ann, 'add', [vic])).toEqual({ updated: 2, skipped: [] });
    const now = async (x: string) => (await as(ann, () => getObservers(db, ctx(ann), 'contact', x))).map((o) => o.user_id).sort();
    expect([await now(a), await now(b)]).toEqual([[sue, vic].sort(), [vic]]);
    await run(ann, 'remove', [vic]);
    expect([await now(a), await now(b)]).toEqual([[sue], []]);
    await run(ann, 'replace', [raj]);
    expect([await now(a), await now(b)]).toEqual([[raj], [raj]]);
    await expect(run(ann, 'add', [])).rejects.toThrow(/at least one person/);
  });

  it('has one chat for a record, with the responsible person and the observers, and the list moves the chat', async () => {
    await set(ann, 'deal', [raj]);
    const first = await as(raj, () => openRecordChat(db, ctx(raj), 'deal', id.deal));
    expect(first.created).toBe(true);
    const members = async () => (await q(`SELECT user_id FROM chat_members WHERE chat_id = $1`, [first.id])).map((r) => r.user_id).sort();
    expect(await members()).toEqual([ann, raj].sort());
    expect(await as(ann, () => openRecordChat(db, ctx(ann), 'deal', id.deal))).toEqual({ id: first.id, created: false });
    await expect(as(sue, () => openRecordChat(db, ctx(sue), 'deal', id.deal))).rejects.toThrow(/not found/);
    expect((await as(raj, () => chat.getMessages(ctx(raj), first.id))).chat).toMatchObject({ name: 'Deal: Deal', record: { type: 'deal', id: id.deal, link: `/deals/${id.deal}` } });
    await set(ann, 'deal', [raj, sue]);
    expect(await members()).toEqual([ann, raj, sue].sort());
    await set(ann, 'deal', [sue]);
    expect(await members()).toEqual([ann, sue].sort());
    // The responsible person stays, even when taken off the observers.
    await set(ann, 'deal', [ann, sue]);
    await set(ann, 'deal', [sue]);
    expect(await members()).toEqual([ann, sue].sort());
  });

  it('makes whoever joins the chat an observer, hides earlier messages when asked, and keeps an observer who is taken out', async () => {
    const { id: c } = await as(ann, () => openRecordChat(db, ctx(ann), 'deal', id.deal));
    await as(ann, () => chat.send(ctx(ann), c, { body: 'Before' }));
    // Sue only observes: she may talk, not let people in.
    await expect(as(sue, () => chat.addMembers(ctx(sue), c, [raj]))).rejects.toThrow(/cannot add people to its chat/);
    expect(await q(`SELECT 1 FROM chat_members WHERE chat_id = $1 AND user_id = $2`, [c, raj])).toEqual([]);
    await as(ann, () => chat.addMembers(ctx(ann), c, [raj], false));
    expect(await sees(raj, 'deal')).toBe(false);
    await as(ann, () => chat.send(ctx(ann), c, { body: 'After' }));
    const read = async (u: string) => (await as(u, () => chat.getMessages(ctx(u), c))).messages.map((m: any) => m.body);
    expect(await read(raj)).toEqual(['After']);
    expect(await read(sue)).toEqual(['Before', 'After']);
    await expect(as(sue, () => chat.removeMember(ctx(sue), c, raj))).rejects.toThrow(/can take people out/);
    await as(ann, () => chat.removeMember(ctx(ann), c, raj));
    await expect(read(raj)).rejects.toThrow(/not found/);
    expect(await sees(raj, 'deal')).toBe(false);
  });

  it('forgets the observers of a record deleted for good and keeps its chat', async () => {
    await set(ann, 'item', [raj]);
    const { id: c } = await as(ann, () => openRecordChat(db, ctx(ann), 'item', id.item));
    await q('DELETE FROM crm_items WHERE id = $1', [id.item]);
    expect(await q('SELECT 1 FROM crm_observers WHERE record_id = $1', [id.item])).toEqual([]);
    expect(await q('SELECT record_id FROM chats WHERE id = $1', [c])).toEqual([{ record_id: null }]);
  });
});
