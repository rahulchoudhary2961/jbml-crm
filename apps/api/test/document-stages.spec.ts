import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { CustomFieldsService } from '../src/custom-fields/custom-fields.service.js';
import { InvoicesService } from '../src/invoices/invoices.service.js';
import { DocumentStagesService } from '../src/invoices/document-stages.service.js';
import { CompaniesService } from '../src/contacts/companies.service.js';
import { ContactsService } from '../src/contacts/contacts.service.js';
import { requestWho } from '../src/common/request-context.js';

/** Quote and invoice stages (CRM-39): seeded from the statuses, kept in step with them, board, deadline view and creating from a deal. */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Quote and invoice stages', () => {
  let admin: Pool;
  let db: DatabaseService;
  let invoices: InvoicesService, stages: DocumentStagesService, companies: CompaniesService, contacts: ContactsService;
  let tenant: string, other: string, ann: string, raj: string, sue: string, zed: string;
  let pipeline: string;
  const stamp = Date.now();
  const as = <T>(userId: string, fn: () => Promise<T>, t = tenant) => requestWho.run({ tenantId: t, userId }, fn);
  const ctx = (userId: string, t = tenant) => ({ tenantId: t, userId });
  const stage = async (kind: string, code: string, t = tenant) => (await admin.query(`SELECT * FROM document_stages WHERE tenant_id = $1 AND kind = $2 AND code = $3`, [t, kind, code])).rows[0];
  const row = async (id: string) => (await admin.query(`SELECT i.status, i.stage_id, s.code AS stage_code, i.paid_amount_in_paise, i.payment_status FROM invoices i LEFT JOIN document_stages s ON s.id = i.stage_id WHERE i.id = $1`, [id])).rows[0];
  const make = (user: string, type: 'quote' | 'invoice', extra: Record<string, unknown> = {}) => as(user, () => invoices.createInvoice(tenant, { invoice_type: type, ...extra } as any, user));
  const withTotal = async (id: string, paise: number) => admin.query(`UPDATE invoices SET total_in_paise = $2 WHERE id = $1`, [id, paise]);

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    await admin.query(`SELECT set_config('app.system', 'on', false)`);
    [tenant, other] = (await admin.query(`INSERT INTO tenants (name) VALUES ('Stages A'), ('Stages B') RETURNING id`)).rows.map((r) => r.id);
    [ann, raj, sue, zed] = (
      await admin.query(`INSERT INTO users (email, password_hash) VALUES ($1, 'x'), ($2, 'x'), ($3, 'x'), ($4, 'x') RETURNING id`, ['ann', 'raj', 'sue', 'zed'].map((n) => `${n}.dstage${stamp}@example.com`))
    ).rows.map((r) => r.id);
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $4, 'owner'), ($2, $4, 'member'), ($3, $4, 'member'), ($5, $6, 'owner')`, [ann, raj, sue, tenant, zed, other]);
    pipeline = (await admin.query(`INSERT INTO pipelines (tenant_id, name) VALUES ($1, 'Sales') RETURNING id`, [tenant])).rows[0].id;
    db = new DatabaseService();
    await db.onModuleInit();
    const cf = new CustomFieldsService(db);
    invoices = new InvoicesService(db, cf);
    stages = new DocumentStagesService(db);
    companies = new CompaniesService(db, cf);
    contacts = new ContactsService(db, cf);
  });

  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id IN ($1, $2)', [tenant, other]);
    await admin.query('DELETE FROM users WHERE id IN ($1, $2, $3, $4)', [ann, raj, sue, zed]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('gives every company stages for quotes and for invoices, one per status', async () => {
    const q = await stages.list(tenant, 'quote');
    expect(q.stages.map((s: any) => [s.code, s.semantic])).toEqual([['draft', 'open'], ['sent', 'open'], ['viewed', 'open'], ['accepted', 'won'], ['rejected', 'lost']]);
    const i = await stages.list(tenant, 'invoice');
    expect(i.stages.map((s: any) => [s.code, s.semantic])).toEqual([['draft', 'open'], ['sent', 'open'], ['viewed', 'open'], ['overdue', 'open'], ['paid', 'won'], ['cancelled', 'lost']]);
    // Every document in the database already has a stage that stands for its status.
    const loose = (await admin.query(`SELECT count(*)::int AS n FROM invoices WHERE stage_id IS NULL`)).rows[0].n;
    expect(loose).toBe(0);
    const wrong = (await admin.query(`SELECT count(*)::int AS n FROM invoices i JOIN document_stages s ON s.id = i.stage_id WHERE s.kind <> i.invoice_type OR s.tenant_id <> i.tenant_id`)).rows[0].n;
    expect(wrong).toBe(0);
  });

  it('keeps the stage in step with the status through the existing flows', async () => {
    const quote = await make(raj, 'quote');
    expect(await row(quote.id)).toMatchObject({ status: 'draft', stage_code: 'draft' });
    await as(raj, () => invoices.updateInvoiceStatus(tenant, quote.id, 'sent'));
    expect(await row(quote.id)).toMatchObject({ status: 'sent', stage_code: 'sent' });
    await as(raj, () => invoices.updateInvoiceStatus(tenant, quote.id, 'rejected'));
    expect(await row(quote.id)).toMatchObject({ stage_code: 'rejected' });

    const inv = await make(raj, 'invoice');
    await withTotal(inv.id, 100000);
    await as(raj, () => invoices.recordPayment(tenant, inv.id, { amount_in_paise: 40000 }));
    expect(await row(inv.id)).toMatchObject({ status: 'draft', stage_code: 'draft', payment_status: 'partial' });
    await as(raj, () => invoices.recordPayment(tenant, inv.id, { amount_in_paise: 60000 }));
    expect(await row(inv.id)).toMatchObject({ status: 'paid', stage_code: 'paid' });

    const cancelled = await make(raj, 'invoice');
    await as(raj, () => invoices.removeInvoice(tenant, cancelled.id, raj));
    expect(await row(cancelled.id)).toMatchObject({ status: 'cancelled', stage_code: 'cancelled' });

    // Turning a quote into an invoice accepts the quote.
    const q2 = await make(raj, 'quote');
    await as(raj, () => invoices.addLineItem(tenant, q2.id, { description: 'Work', quantity: 1, unit_price_in_paise: 5000 }));
    const converted = await as(raj, () => invoices.convertQuote(tenant, q2.id, raj));
    expect(await row(q2.id)).toMatchObject({ status: 'accepted', stage_code: 'accepted' });
    expect(await row(converted!.id)).toMatchObject({ stage_code: 'draft' });
  });

  it('moves a document by choosing a stage, and the status follows', async () => {
    const quote = await make(raj, 'quote');
    const sent = await stage('quote', 'sent');
    const moved = await as(raj, () => invoices.moveToStage(ctx(raj), quote.id, sent.id));
    expect(moved).toMatchObject({ status: 'sent', stage_name: 'Sent' });
    expect((await admin.query(`SELECT sent_at FROM invoices WHERE id = $1`, [quote.id])).rows[0].sent_at).not.toBeNull();
    const accepted = await stage('quote', 'accepted');
    await as(raj, () => invoices.moveToStage(ctx(raj), quote.id, accepted.id));
    expect(await row(quote.id)).toMatchObject({ status: 'accepted', stage_code: 'accepted' });
    // A quote's stage is not an invoice's, nor another company's.
    await expect(as(raj, async () => invoices.moveToStage(ctx(raj), quote.id, (await stage('invoice', 'paid')).id))).rejects.toThrow(/not a quote stage/);
    await expect(as(raj, () => invoices.moveToStage(ctx(raj), quote.id, 'nonsense'))).rejects.toThrow(/Choose a stage/);
    await expect(db.query(`UPDATE invoices SET stage_id = $2 WHERE id = $1`, [quote.id, (await stage('quote', 'sent', other)).id], { tenantId: tenant })).rejects.toThrow();
  });

  it('applies the status rules to stage moves: paid and cancelled invoices stay, payments are recorded not dragged', async () => {
    const inv = await make(raj, 'invoice');
    await withTotal(inv.id, 100000);
    const sent = await stage('invoice', 'sent');
    await as(raj, () => invoices.moveToStage(ctx(raj), inv.id, sent.id));
    // Paid by dragging is refused: payments make an invoice paid.
    await expect(as(raj, async () => invoices.moveToStage(ctx(raj), inv.id, (await stage('invoice', 'paid')).id))).rejects.toThrow(/payments are recorded/);
    await as(raj, () => invoices.recordPayment(tenant, inv.id, { amount_in_paise: 30000 }));
    // With a payment it cannot be cancelled by moving either.
    await expect(as(raj, async () => invoices.moveToStage(ctx(raj), inv.id, (await stage('invoice', 'cancelled')).id))).rejects.toThrow(/payments cannot be cancelled/);
    await as(raj, () => invoices.recordPayment(tenant, inv.id, { amount_in_paise: 70000 }));
    await expect(as(raj, () => invoices.moveToStage(ctx(raj), inv.id, sent.id))).rejects.toThrow(/stays paid/);
    // A cancelled invoice keeps its number and cannot come back.
    const gone = await make(raj, 'invoice');
    await as(raj, async () => invoices.moveToStage(ctx(raj), gone.id, (await stage('invoice', 'cancelled')).id));
    expect(await row(gone.id)).toMatchObject({ status: 'cancelled' });
    await expect(as(raj, () => invoices.moveToStage(ctx(raj), gone.id, sent.id))).rejects.toThrow(/cancelled/);
    // A quote that has an invoice stays accepted.
    const q = await make(raj, 'quote');
    await as(raj, () => invoices.addLineItem(tenant, q.id, { description: 'Work', quantity: 1, unit_price_in_paise: 5000 }));
    await as(raj, () => invoices.convertQuote(tenant, q.id, raj));
    await expect(as(raj, async () => invoices.moveToStage(ctx(raj), q.id, (await stage('quote', 'sent')).id))).rejects.toThrow(/already has an invoice/);
  });

  it('keeps stage moves to the roles: someone who cannot edit the quote cannot move it', async () => {
    const hers = await make(sue, 'quote');
    // Raj is an Employee: he sees only his own quotes, so Sue's is not even found.
    await expect(as(raj, async () => invoices.moveToStage(ctx(raj), hers.id, (await stage('quote', 'sent')).id))).rejects.toThrow(/not found/i);
    // Another company never sees it either.
    await expect(as(zed, async () => invoices.moveToStage(ctx(zed, other), hers.id, (await stage('quote', 'sent', other)).id), other)).rejects.toThrow(/not found/i);
  });

  it('asks for the custom fields a stage needs, also when the status is set by name, and forgets a removed stage (ADM-13)', async () => {
    const cf = new CustomFieldsService(db);
    const [sent, rejected] = [await stage('quote', 'sent'), await stage('quote', 'rejected')];
    await expect(as(ann, () => cf.create(ctx(ann), { entity: 'quote', label: 'Wrong', type: 'text', required_stages: [(sent.id as string).replace(/^./, (c) => (c === 'a' ? 'b' : 'a'))] }))).rejects.toThrow(/no longer exists/);
    const f = await as(ann, () => cf.create(ctx(ann), { entity: 'quote', label: 'Why not', type: 'text', required_stages: [rejected.id] }));
    const id = (await make(ann, 'quote')).id as string;
    await as(ann, () => invoices.moveToStage(ctx(ann), id, sent.id));
    await expect(as(ann, () => invoices.moveToStage(ctx(ann), id, rejected.id))).rejects.toThrow(/Fill in Why not before moving to/);
    await expect(as(ann, () => invoices.updateInvoiceStatus(tenant, id, 'rejected', ann))).rejects.toThrow(/Fill in Why not/);
    expect((await row(id)).status).toBe('sent');
    await as(ann, () => invoices.updateInvoice(tenant, id, { custom: { [f.code]: 'Too dear' } } as any, ann));
    await as(ann, () => invoices.moveToStage(ctx(ann), id, rejected.id));
    expect((await row(id)).status).toBe('rejected');
    await as(ann, () => cf.remove(ctx(ann), f.id));
  });

  it('adds, renames, reorders, recolours and removes stages, moving documents out of a removed one', async () => {
    const before = (await stages.list(tenant, 'quote')).stages as any[];
    const body = (extra: any[], moveTo?: Record<string, string>) => ({
      kind: 'quote',
      stages: [...before.slice(0, 3).map((s) => ({ code: s.code, name: s.name, color: s.color })), ...extra, ...before.slice(3).map((s) => ({ code: s.code, name: s.name, color: s.color }))],
      move_to: moveTo,
    });
    const saved = await stages.save(ctx(ann), body([{ name: 'Negotiation', semantic: 'open', color: 'warning' }, { name: 'Lost to rival', semantic: 'lost' }]));
    const neg = saved.stages.find((s: any) => s.name === 'Negotiation');
    expect(saved.stages.length).toBe(7);
    expect(neg).toMatchObject({ semantic: 'open', status: 'sent', color: 'warning', is_system: false });
    expect(saved.stages.find((s: any) => s.name === 'Lost to rival')).toMatchObject({ semantic: 'lost', status: 'rejected' });

    // A quote moved there is sent; dragging a viewed quote there leaves it viewed.
    const quote = await make(raj, 'quote');
    await as(raj, () => invoices.moveToStage(ctx(raj), quote.id, neg.id));
    expect(await row(quote.id)).toMatchObject({ status: 'sent', stage_code: neg.code });
    const viewed = await make(raj, 'quote');
    await as(raj, () => invoices.updateInvoiceStatus(tenant, viewed.id, 'viewed'));
    await as(raj, () => invoices.moveToStage(ctx(raj), viewed.id, neg.id));
    expect(await row(viewed.id)).toMatchObject({ status: 'viewed', stage_code: neg.code });
    // The status moving on takes it to the stage of that status.
    await as(raj, () => invoices.updateInvoiceStatus(tenant, viewed.id, 'sent'));
    expect(await row(viewed.id)).toMatchObject({ status: 'sent', stage_code: 'sent' });

    // Rename and recolour a system stage; removing one is refused; draft must stay first.
    const renamed = { ...body([]), stages: body([]).stages.map((s: any) => (s.code === 'accepted' ? { ...s, name: 'Won', color: 'ai' } : s)) };
    const r = await stages.save(ctx(ann), { ...renamed, stages: [...renamed.stages.slice(0, 3), { code: neg.code, name: 'Negotiation', color: 'warning' }, ...renamed.stages.slice(3)] });
    expect(r.stages.find((s: any) => s.code === 'accepted')).toMatchObject({ name: 'Won', color: 'ai' });
    await expect(stages.save(ctx(ann), { kind: 'quote', stages: r.stages.filter((s: any) => s.code !== 'accepted') })).rejects.toThrow(/cannot be removed/);
    await expect(stages.save(ctx(ann), { kind: 'quote', stages: [...r.stages].reverse() })).rejects.toThrow(/stays the first/);
    await expect(stages.save(ctx(ann), { kind: 'quote', stages: r.stages.map((s: any) => ({ ...s, name: 'Same' })) })).rejects.toThrow(/Two stages/);

    // Removing a stage in use needs a stage of the same kind to move its quotes to.
    const without = r.stages.filter((s: any) => s.code !== neg.code);
    await expect(stages.save(ctx(ann), { kind: 'quote', stages: without })).rejects.toThrow(/2 quotes are in “Negotiation”|1 quote is in/);
    await expect(stages.save(ctx(ann), { kind: 'quote', stages: without, move_to: { [neg.code]: 'accepted' } })).rejects.toThrow(/Choose another/);
    const done = await stages.save(ctx(ann), { kind: 'quote', stages: without, move_to: { [neg.code]: 'viewed' } });
    expect(done.stages.some((s: any) => s.code === neg.code)).toBe(false);
    expect(await row(quote.id)).toMatchObject({ stage_code: 'viewed' });
    // The invoice stages were not touched.
    expect((await stages.list(tenant, 'invoice')).stages.length).toBe(6);
  });

  it('refuses a new "paid" stage for invoices and a bad colour, and is not reachable across companies', async () => {
    const cur = (await stages.list(tenant, 'invoice')).stages as any[];
    const keep = cur.map((s) => ({ code: s.code, name: s.name, color: s.color }));
    await expect(stages.save(ctx(ann), { kind: 'invoice', stages: [...keep, { name: 'Settled', semantic: 'won' }] })).rejects.toThrow(/payments are recorded/);
    await expect(stages.save(ctx(ann), { kind: 'invoice', stages: [...keep, { name: 'Odd', semantic: 'open', color: 'pink' }] })).rejects.toThrow(/colour/);
    await expect(stages.save(ctx(ann), { kind: 'wrong', stages: keep })).rejects.toThrow(/kind must be/);
    // Company B's stages are its own.
    expect((await stages.list(other, 'quote')).stages.length).toBe(5);
    await expect(stages.save(ctx(zed, other), { kind: 'quote', stages: [{ code: (await stage('quote', 'sent')).code, name: 'x' }, { name: 'y', semantic: 'open' }] })).rejects.toThrow();
  });

  it('shows the board with a column per stage, real counts and rupee totals, and pages a column', async () => {
    const boardTenant = (await admin.query(`INSERT INTO tenants (name) VALUES ('Stages board') RETURNING id`)).rows[0].id as string;
    const u = (await admin.query(`INSERT INTO users (email, password_hash) VALUES ($1, 'x') RETURNING id`, [`bd.dstage${stamp}@example.com`])).rows[0].id as string;
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $2, 'owner')`, [u, boardTenant]);
    try {
      const mk = async (status: string, total: number, due?: string) => {
        const inv = await as(u, () => invoices.createInvoice(boardTenant, { invoice_type: 'quote', due_date: due } as any, u), boardTenant);
        await admin.query(`UPDATE invoices SET total_in_paise = $2, status = $3 WHERE id = $1`, [inv.id, total, status]);
        return inv.id as string;
      };
      for (let i = 0; i < 3; i++) await mk('sent', 10000 * (i + 1));
      await mk('draft', 500);
      await mk('accepted', 7000);
      const b = await as(u, () => invoices.board(ctx(u, boardTenant), { type: 'quote' }, 2), boardTenant);
      expect(b.stages.map((s: any) => s.code)).toEqual(['draft', 'sent', 'viewed', 'accepted', 'rejected']);
      const sent = b.stages.find((s: any) => s.code === 'sent');
      expect(sent).toMatchObject({ total: 3, value: 60000 });
      expect(sent.invoices.length).toBe(2);
      expect(b.stages.find((s: any) => s.code === 'viewed')).toMatchObject({ total: 0, value: 0, invoices: [] });
      // The rest of a column comes from the list, in the same order.
      const more = await as(u, () => invoices.list(ctx(u, boardTenant), { type: 'quote', stage: 'sent' }, { skip: 2, take: 25 }), boardTenant);
      expect(more.total).toBe(3);
      expect(more.invoices.length).toBe(1);
      expect([...sent.invoices, ...more.invoices].map((x: any) => x.id).length).toBe(new Set([...sent.invoices, ...more.invoices].map((x: any) => x.id)).size);
      expect(more.invoices[0]).toMatchObject({ stage_name: 'Sent', stage_semantic: 'open' });
      await expect(as(u, () => invoices.list(ctx(u, boardTenant), { type: 'quote', bucket: 'soon' }), boardTenant)).rejects.toThrow(/bucket must be/);
    } finally {
      await admin.query('DELETE FROM tenants WHERE id = $1', [boardTenant]);
      await admin.query('DELETE FROM users WHERE id = $1', [u]);
    }
  });

  it('shows the deadline view: open documents by due date in India time, weeks Monday to Sunday', async () => {
    const dayTenant = (await admin.query(`INSERT INTO tenants (name) VALUES ('Stages deadlines') RETURNING id`)).rows[0].id as string;
    const u = (await admin.query(`INSERT INTO users (email, password_hash) VALUES ($1, 'x') RETURNING id`, [`dl.dstage${stamp}@example.com`])).rows[0].id as string;
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $2, 'owner')`, [u, dayTenant]);
    try {
      const today = (await admin.query(`SELECT (now() AT TIME ZONE 'Asia/Kolkata')::date::text AS d, date_trunc('week', (now() AT TIME ZONE 'Asia/Kolkata')::date::timestamp)::date::text AS monday`)).rows[0];
      const plus = (days: number, from: string = today.d) => new Date(Date.parse(`${from}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
      const mk = async (due: string | null, status = 'sent', type: 'invoice' | 'quote' = 'invoice') => {
        const inv = await as(u, () => invoices.createInvoice(dayTenant, { invoice_type: type } as any, u), dayTenant);
        await admin.query(`UPDATE invoices SET due_date = $2, status = $3 WHERE id = $1`, [inv.id, due, status]);
        return inv.id as string;
      };
      const late = await mk(plus(-3));
      const now = await mk(plus(0));
      const nextMonday = plus(7, today.monday);
      const nextWeek = await mk(nextMonday);
      const later = await mk(plus(15, today.monday));
      const undated = await mk(null);
      const settled = await mk(plus(-1), 'paid');
      const gone = await mk(plus(-1), 'cancelled');
      const d = await as(u, () => invoices.deadlines(ctx(u, dayTenant), { type: 'invoice' }, 25), dayTenant);
      const ids = (b: string) => d.columns[b].invoices.map((x: any) => x.id);
      expect(ids('overdue')).toEqual([late]);
      expect(ids('today')).toEqual([now]);
      expect(ids('next_week')).toEqual([nextWeek]);
      expect(ids('later')).toEqual([later]);
      expect(ids('none')).toEqual([undated]);
      // Paid and cancelled invoices are in no column.
      const all = Object.values(d.columns).flatMap((c: any) => c.invoices.map((x: any) => x.id));
      expect(all).not.toContain(settled);
      expect(all).not.toContain(gone);
      // A column's rest comes from the list with the same bucket.
      const list = await as(u, () => invoices.list(ctx(u, dayTenant), { type: 'invoice', bucket: 'overdue', sort: 'due', dir: 'asc' }), dayTenant);
      expect(list.invoices.map((x: any) => x.id)).toEqual([late]);
      expect(d.columns.overdue).toMatchObject({ total: 1 });
      // A quote has the same columns by its valid-until date.
      const qd = await mk(plus(-1), 'sent', 'quote');
      const dq = await as(u, () => invoices.deadlines(ctx(u, dayTenant), { type: 'quote' }, 25), dayTenant);
      expect(dq.columns.overdue.invoices.map((x: any) => x.id)).toEqual([qd]);
    } finally {
      await admin.query('DELETE FROM tenants WHERE id = $1', [dayTenant]);
      await admin.query('DELETE FROM users WHERE id = $1', [u]);
    }
  });

  it('makes a quote from a deal with its client and content, and shows it on the deal timeline', async () => {
    const co = await as(raj, () => companies.createCompany(tenant, { name: 'Stage Traders', gstin: '27AAAAA0000A1Z5', billing_address: '1 Mill Rd, Pune', state_code: '27' } as any, raj));
    const ct = await as(raj, () => contacts.createContact(tenant, { first_name: 'Asha', last_name: 'Rao', company_id: co.id, email: 'asha@example.com' } as any, raj));
    const deal = (await admin.query(`INSERT INTO deals (tenant_id, pipeline_id, name, value, contact_id, company_id, owner_id, status) VALUES ($1, $2, 'Boiler upgrade', 25000000, $3, $4, $5, 'open') RETURNING id`, [tenant, pipeline, ct.id, co.id, raj])).rows[0].id as string;
    const quote = await make(raj, 'quote', { deal_id: deal });
    expect(quote).toMatchObject({ deal_id: deal, contact_id: ct.id, bill_to_gstin: '27AAAAA0000A1Z5', status: 'draft' });
    expect(quote.bill_to_name).toContain('Stage Traders');
    // Deals have no product lines yet, so the deal itself is the line: its name and value.
    expect(quote.line_items.length).toBe(1);
    expect(quote.line_items[0]).toMatchObject({ description: 'Boiler upgrade', unit_price_in_paise: 25000000 });
    expect(Number(quote.subtotal_in_paise)).toBe(25000000);
    const acts = (await admin.query(`SELECT activity_type, body FROM deal_activities WHERE deal_id = $1`, [deal])).rows;
    expect(acts).toContainEqual({ activity_type: 'activity', body: `Quote ${quote.invoice_number} created` });
    // Opting out gives an empty document; a company alone is billed directly.
    const empty = await make(raj, 'quote', { deal_id: deal, from_deal: false });
    expect(empty.line_items.length).toBe(0);
    const forCompany = await make(raj, 'invoice', { company_id: co.id });
    expect(forCompany).toMatchObject({ bill_to_name: 'Stage Traders', bill_to_gstin: '27AAAAA0000A1Z5', place_of_supply: '27', contact_id: null });
    // Turning the quote into an invoice does not copy the deal line twice.
    const conv = await as(raj, () => invoices.convertQuote(tenant, quote.id, raj));
    expect(conv!.line_items.length).toBe(1);
    await expect(make(raj, 'invoice', { company_id: '00000000-0000-0000-0000-000000000000' })).rejects.toThrow(/company does not exist/);
  });
});
