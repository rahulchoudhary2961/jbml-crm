import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { CustomFieldsService } from '../src/custom-fields/custom-fields.service.js';
import { DealsService } from '../src/deals/deals.service.js';
import { HistoryService } from '../src/history/history.service.js';
import { InvoicesService } from '../src/invoices/invoices.service.js';
import { ItemsService } from '../src/record-types/items.service.js';
import { RecordTypesService } from '../src/record-types/record-types.service.js';
import { requestWho } from '../src/common/request-context.js';

/** Focus (CRM-32) on invoices and own records, and from a to-do whose time has come. Ann owns the records, Raj is a colleague. */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Focus everywhere', () => {
  let admin: Pool, db: DatabaseService, deals: DealsService, invoices: InvoicesService, items: ItemsService, history: HistoryService;
  let tenant: string, ann: string, raj: string, pipe: string, type: string;
  const id: Record<string, string[]> = {};
  const q = async (sql: string, p: unknown[] = []) => (await admin.query(sql, p)).rows as any[];
  const ctx = (userId = ann) => ({ tenantId: tenant, userId });
  const as = <T>(fn: () => Promise<T>, who = ann) => requestWho.run({ tenantId: tenant, userId: who }, fn);
  /** Names in the order each list and each board column shows them, when nobody has sorted. */
  const lists: Record<string, (extra?: object) => Promise<string[]>> = {
    invoice: async (extra = {}) => (await as(() => invoices.list(ctx(), { type: 'invoice', ...extra }))).invoices.map((i: any) => i.invoice_number),
    item: async (extra = {}) => (await as(() => items.list(ctx(), type, { ...extra }))).items.map((i: any) => i.title),
    deal: async (extra = {}) => (await as(() => deals.list(ctx(), { pipeline_id: pipe, ...extra } as any))).deals.map((d: any) => d.name),
  };
  const boards: Record<string, () => Promise<string[]>> = {
    invoice: async () => (await as(() => invoices.board(ctx(), { type: 'invoice' }))).stages.flatMap((s: any) => s.invoices.map((i: any) => i.invoice_number)),
    item: async () => (await as(() => items.board(ctx(), type))).columns.flatMap((c: any) => c.items.map((i: any) => i.title)),
    deal: async () => Object.values((await as(() => deals.board(ctx(), { pipeline_id: pipe }))).stages).flatMap((s: any) => s.deals.map((d: any) => d.name)),
  };
  const both = async (kind: string) => [await lists[kind](), await boards[kind]()];
  const activity = async (kind: string, record: string, what: string, minutes: number | null, by = raj) =>
    (await q(`INSERT INTO crm_activities (tenant_id, ${kind}_id, kind, subject, deadline, created_by, responsible_id, incoming_kind) VALUES ($1, $2, $3::text, 'X', now() + make_interval(mins => $4), $5, $6, CASE WHEN $3::text = 'incoming' THEN 'chat' END) RETURNING id`, [tenant, record, what, minutes, by, ann]))[0].id as string;

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    await q(`SELECT set_config('app.system', 'on', false)`);
    tenant = (await q(`INSERT INTO tenants (name, plan) VALUES ('Focus', 'standard') RETURNING id`))[0].id;
    [ann, raj] = (await q(`INSERT INTO users (email, password_hash) SELECT n || '.fo${Date.now()}@example.com', 'x' FROM unnest(ARRAY['ann', 'raj']) WITH ORDINALITY x(n, o) ORDER BY o RETURNING id`)).map((r) => r.id);
    await q(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $3, 'owner'), ($2, $3, 'admin')`, [ann, raj, tenant]);
    pipe = (await q(`INSERT INTO pipelines (tenant_id, name) VALUES ($1, 'Sales') RETURNING id`, [tenant]))[0].id;
    const stage = (await q(`INSERT INTO pipeline_stages (pipeline_id, name, position) VALUES ($1, 'New', 1) RETURNING id`, [pipe]))[0].id;
    type = (await q(`INSERT INTO crm_record_types (tenant_id, name) VALUES ($1, 'Visits') RETURNING id`, [tenant]))[0].id;
    const itemStage = (await q(`INSERT INTO crm_record_type_stages (tenant_id, record_type_id, name, position) VALUES ($1, $2, 'Open', 1) RETURNING id`, [tenant, type]))[0].id;
    // C is the newest, so without focus the order is C, B, A.
    for (const n of ['A', 'B', 'C']) {
      const at = `2026-01-0${'ABC'.indexOf(n) + 1}`;
      (id.deal ??= []).push((await q(`INSERT INTO deals (tenant_id, name, pipeline_id, stage_id, owner_id, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $6) RETURNING id`, [tenant, n, pipe, stage, ann, at]))[0].id);
      (id.invoice ??= []).push((await q(`INSERT INTO invoices (tenant_id, invoice_number, invoice_type, financial_year, owner_id, invoice_date, created_at) VALUES ($1, $2, 'invoice', '2025-26', $3, $4::date, $4::timestamptz) RETURNING id`, [tenant, n, ann, at]))[0].id);
      (id.item ??= []).push((await q(`INSERT INTO crm_items (tenant_id, record_type_id, title, stage_id, owner_id, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $6) RETURNING id`, [tenant, type, n, itemStage, ann, at]))[0].id);
    }
    db = new DatabaseService();
    await db.onModuleInit();
    const cf = new CustomFieldsService(db);
    deals = new DealsService(db, { notify: vi.fn() } as any, cf);
    invoices = new InvoicesService(db, cf as any);
    items = new ItemsService(db, cf, new RecordTypesService(db));
    history = new HistoryService(db);
  });
  afterAll(async () => {
    await q('DELETE FROM tenants WHERE id = $1', [tenant]);
    await q('DELETE FROM users WHERE id = ANY($1::uuid[])', [[ann, raj]]);
    await admin.end();
    await db?.onModuleDestroy();
  });

  for (const kind of ['deal', 'invoice', 'item']) {
    it(`${kind}: a to-do brings it to the top from 15 minutes before its deadline until it is done`, async () => {
      expect(await both(kind)).toEqual([['C', 'B', 'A'], ['C', 'B', 'A']]);
      const later = await activity(kind, id[kind][0], 'todo', 60);
      expect(await both(kind)).toEqual([['C', 'B', 'A'], ['C', 'B', 'A']]);
      const soon = await activity(kind, id[kind][0], 'todo', 10);
      expect(await both(kind)).toEqual([['A', 'C', 'B'], ['A', 'C', 'B']]);
      // The minutes are the company's setting.
      await q(`INSERT INTO crm_settings (tenant_id, planned_window_minutes) VALUES ($1, 5) ON CONFLICT (tenant_id) DO UPDATE SET planned_window_minutes = 5`, [tenant]);
      expect((await lists[kind]())[0]).toBe('C');
      await q(`UPDATE crm_settings SET planned_window_minutes = 15 WHERE tenant_id = $1`, [tenant]);
      // A sort the person chose is left alone.
      expect((await lists[kind]({ sort: { deal: 'name', invoice: 'number', item: 'title' }[kind], dir: 'desc' }))[0]).toBe('C');
      await q('UPDATE crm_activities SET completed_at = now() WHERE id = ANY($1::uuid[])', [[later, soon]]);
      expect(await both(kind)).toEqual([['C', 'B', 'A'], ['C', 'B', 'A']]);
    });
    it(`${kind}: an incoming message brings it to the top until it is dealt with`, async () => {
      const a = await activity(kind, id[kind][1], 'incoming', null);
      expect((await both(kind)).map((x) => x[0])).toEqual(['B', 'B']);
      await q('UPDATE crm_activities SET completed_at = now() WHERE id = $1', [a]);
      expect((await both(kind)).map((x) => x[0])).toEqual(['C', 'C']);
    });
  }

  it('a colleague’s comment on an invoice or own record asks for attention; the responsible person’s own takes it away', async () => {
    const at = async (table: string, x: string) => (await q(`SELECT attention_at FROM ${table} WHERE id = $1`, [x]))[0].attention_at;
    for (const [kind, table] of [['invoice', 'invoices'], ['item', 'crm_items']] as const) {
      const x = id[kind][0];
      await as(() => history.add(ctx(raj), kind, x, { body: 'Please look' }), raj);
      expect(await at(table, x)).not.toBeNull();
      expect((await lists[kind]())[0]).toBe('A');
      await as(() => history.add(ctx(), kind, x, { body: 'Done' }));
      expect(await at(table, x)).toBeNull();
    }
  });
});
