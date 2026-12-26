import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { HttpException } from '@nestjs/common';
import { Pool } from 'pg';
import { requestWho } from '../src/common/request-context.js';
import { DatabaseService } from '../src/database/database.service.js';
import { CustomFieldsService } from '../src/custom-fields/custom-fields.service.js';
import { InvoicesController } from '../src/invoices/invoices.controller.js';
import { InvoicesService } from '../src/invoices/invoices.service.js';

/**
 * One set of status rules for quotes and invoices (CRM-39): choosing a stage (PUT /invoices/:id/stage) and setting a status by name
 * (PUT /invoices/:id/status) must give the same answer, the same document, the same timeline and the same automation events, for every
 * status to every status. The calls go through the controller with only what a request carries, so the person comes from there.
 */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

type Kind = 'quote' | 'invoice';
const QUOTE = ['draft', 'sent', 'viewed', 'accepted', 'rejected'];
const INVOICE = ['draft', 'sent', 'viewed', 'overdue', 'paid', 'cancelled'];
const OPEN = ['draft', 'sent', 'viewed', 'overdue'];

describe('Quote and invoice status rules', () => {
  let admin: Pool;
  let db: DatabaseService;
  let http: InvoicesController;
  let tenant: string, other: string, ann: string, raj: string, sue: string, vic: string, zed: string;
  const stages: Record<Kind, Record<string, string>> = { quote: {}, invoice: {} };
  const stamp = Date.now();
  let n = 0;
  const req = (userId: string, t = tenant) => ({ tenantId: t, userId });
  const q = async (sql: string, params: unknown[] = []) => (await admin.query(sql, params)).rows;

  /** A document straight in the state a case starts from. The database's trigger puts it in the stage of its status. */
  const doc = async (kind: Kind, status: string, extra: { paid?: number; payment?: string; source?: string; owner?: string } = {}) =>
    (await q(
      `INSERT INTO invoices (tenant_id, invoice_type, invoice_number, financial_year, invoice_date, status, owner_id, total_in_paise, paid_amount_in_paise, payment_status, source_quote_id)
       VALUES ($1, $2, $3, '2031-32', '2031-05-01', $4, $5, 100000, $6, $7, $8) RETURNING id`,
      [tenant, kind, `S/${++n}`, status, extra.owner ?? raj, extra.paid ?? 0, extra.payment ?? (extra.paid ? 'partial' : 'unpaid'), extra.source ?? null]
    ))[0].id as string;
  /** What happened to a document since it was made: where it is now, what its timeline says and what automation was told. */
  const after = async (id: string) => {
    const d = (await q(`SELECT i.status, s.code AS stage, i.sent_at IS NOT NULL AS sent, i.payment_status FROM invoices i JOIN document_stages s ON s.id = i.stage_id WHERE i.id = $1`, [id]))[0];
    const lines = await q(`SELECT kind, field, old_value, new_value, user_id FROM crm_history WHERE invoice_id = $1 AND kind <> 'created' ORDER BY field, new_value`, [id]);
    const events = (await q(`SELECT payload FROM crm_jobs WHERE tenant_id = $1 AND payload ->> 'record_id' = $2 AND payload -> 'data' ->> 'created' IS NULL`, [tenant, id])).map(({ payload: p }) => ({ event: p.event, entity: p.entity, stage: p.data.stage, from: p.data.from, actor: p.actor }));
    return { ...d, lines, events };
  };
  const answer = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      return { code: 200, message: '' };
    } catch (err) {
      return { code: (err as HttpException).getStatus?.() ?? 500, message: (err as Error).message };
    }
  };
  /** Both ways of asking for the same move, on two fresh documents that start alike. */
  const both = async (kind: Kind, make: () => Promise<string>, to: string, who = raj) => {
    const [a, b] = [await make(), await make()];
    const byStage = await answer(() => http.moveStage(req(who), a, { stage_id: stages[kind][to] }));
    const byStatus = await answer(() => http.updateStatus(req(who), b, { status: to }));
    return { byStage: { ...byStage, ...(await after(a)) }, byStatus: { ...byStatus, ...(await after(b)) } };
  };
  /** Runs a row of the table: from one status to every status of its kind; `refused` says which are refused, and why. */
  const row = async (kind: Kind, from: string, make: () => Promise<string>, refused: (to: string) => RegExp | null) => {
    for (const to of kind === 'quote' ? QUOTE : INVOICE) {
      const { byStage, byStatus } = await both(kind, make, to);
      const what = `${kind} ${from} → ${to}`;
      expect(byStatus, what).toEqual(byStage);
      const no = refused(to);
      if (no) {
        expect(byStatus, what).toMatchObject({ code: 400, message: expect.stringMatching(no), status: from, stage: from, lines: [], events: [] });
      } else if (from === to) {
        expect(byStatus, what).toMatchObject({ code: 200, status: from, stage: from, lines: [], events: [] });
      } else {
        expect(byStatus, what).toMatchObject({
          code: 200, status: to, stage: to, sent: to === 'sent',
          lines: [{ kind: 'status_change', field: 'Status', old_value: from, new_value: to, user_id: raj }],
          events: [{ event: 'entered', entity: kind, stage: stages[kind][to], from: stages[kind][from], actor: raj }],
        });
      }
    }
  };

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    await q(`SELECT set_config('app.system', 'on', false)`);
    [tenant, other] = (await q(`INSERT INTO tenants (name) VALUES ('Status A'), ('Status B') RETURNING id`)).map((r) => r.id);
    [ann, raj, sue, vic, zed] = (
      await q(`INSERT INTO users (email, password_hash) VALUES ($1, 'x'), ($2, 'x'), ($3, 'x'), ($4, 'x'), ($5, 'x') RETURNING id`, ['ann', 'raj', 'sue', 'vic', 'zed'].map((x) => `${x}.strules${stamp}@example.com`))
    ).map((r) => r.id);
    await q(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $5, 'owner'), ($2, $5, 'member'), ($3, $5, 'member'), ($4, $5, 'member'), ($6, $7, 'owner')`, [ann, raj, sue, vic, tenant, zed, other]);
    // Vic reads every quote and invoice, and changes only his own.
    const role = (await q(`INSERT INTO crm_roles (tenant_id, name) VALUES ($1, 'Reads all') RETURNING id`, [tenant]))[0].id;
    await q(
      `INSERT INTO crm_role_permissions (role_id, tenant_id, entity, action, level)
       SELECT $1, $2, e, a, CASE a WHEN 'read' THEN 'all' ELSE 'own' END FROM unnest(ARRAY['quote', 'invoice']) e, unnest(ARRAY['read', 'edit', 'delete']) a`,
      [role, tenant]
    );
    await q(`DELETE FROM crm_role_members WHERE tenant_id = $1 AND user_id = $2`, [tenant, vic]);
    await q(`INSERT INTO crm_role_members (tenant_id, role_id, user_id) VALUES ($1, $2, $3)`, [tenant, role, vic]);
    for (const s of await q(`SELECT id, kind, code FROM document_stages WHERE tenant_id = $1`, [tenant])) stages[s.kind as Kind][s.code] = s.id;
    // A rule on each kind of document, so the database tells automation about every move. Nothing runs it here.
    await q(
      `INSERT INTO automation_rules (tenant_id, entity, stage, kind, type, name, settings, timing) VALUES
        ($1, 'quote', $2, 'rule', 'comment', 'Listen', '{"text":"x"}', '{"kind":"now"}'), ($1, 'invoice', $3, 'rule', 'comment', 'Listen', '{"text":"x"}', '{"kind":"now"}')`,
      [tenant, stages.quote.draft, stages.invoice.draft]
    );
    db = new DatabaseService();
    await db.onModuleInit();
    http = new InvoicesController(new InvoicesService(db, new CustomFieldsService(db)), undefined as never);
  });

  afterAll(async () => {
    await q('DELETE FROM tenants WHERE id IN ($1, $2)', [tenant, other]);
    await q('DELETE FROM users WHERE id = ANY($1::uuid[])', [[ann, raj, sue, vic, zed]]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('a quote goes anywhere, both ways alike', async () => {
    for (const from of QUOTE) await row('quote', from, () => doc('quote', from), () => null);
  }, 60_000);

  it('an accepted quote with an invoice stays accepted, both ways alike', async () => {
    const withInvoice = async () => {
      const id = await doc('quote', 'accepted');
      await doc('invoice', 'draft', { source: id });
      return id;
    };
    await row('quote', 'accepted', withInvoice, (to) => (to === 'accepted' ? null : /already has an invoice, so it stays accepted/));
    // Once that invoice is cancelled the quote is free again.
    const { byStage, byStatus } = await both('quote', async () => {
      const id = await doc('quote', 'accepted');
      await doc('invoice', 'cancelled', { source: id });
      return id;
    }, 'sent');
    expect(byStatus).toEqual(byStage);
    expect(byStatus).toMatchObject({ code: 200, status: 'sent' });
  }, 60_000);

  it('an unpaid invoice moves and is cancelled, but is paid only by recording its payments, both ways alike', async () => {
    for (const from of OPEN) await row('invoice', from, () => doc('invoice', from), (to) => (to === 'paid' ? /payments are recorded. Record the payment instead/ : null));
  }, 60_000);

  it('an invoice with a payment cannot be cancelled, both ways alike', async () => {
    for (const from of OPEN) await row('invoice', from, () => doc('invoice', from, { paid: 40000 }), (to) => (to === 'paid' ? /payments are recorded/ : to === 'cancelled' ? /An invoice with payments cannot be cancelled/ : null));
  }, 60_000);

  it('a paid invoice stays paid and a cancelled one stays cancelled, both ways alike', async () => {
    await row('invoice', 'paid', () => doc('invoice', 'paid', { paid: 100000, payment: 'paid' }), (to) => (to === 'paid' ? null : /A paid invoice stays paid/));
    await row('invoice', 'cancelled', () => doc('invoice', 'cancelled'), (to) => (to === 'cancelled' ? null : /cancelled and its number stays used, so it cannot come back/));
    // An older invoice can be paid in full while its status still says sent: that one stays put as well.
    await row('invoice', 'sent', () => doc('invoice', 'sent', { paid: 100000, payment: 'paid' }), (to) => (to === 'sent' ? null : /A paid invoice stays paid/));
  }, 60_000);

  it('refuses a status of the other kind, and anything that is no status, and says which there are', async () => {
    const quote = await doc('quote', 'sent');
    const invoice = await doc('invoice', 'sent');
    const odd: unknown[] = ['unpaid', 'SENT', ' sent', '', null, undefined, 5, true, ['sent'], { status: 'sent' }, '__proto__'];
    for (const status of ['overdue', 'paid', 'cancelled', ...odd]) {
      expect(await answer(() => http.updateStatus(req(raj), quote, { status }))).toEqual({ code: 400, message: 'A quote can be draft, sent, viewed, accepted or rejected' });
    }
    for (const status of ['accepted', 'rejected', ...odd]) {
      expect(await answer(() => http.updateStatus(req(raj), invoice, { status }))).toEqual({ code: 400, message: 'An invoice can be draft, sent, viewed, overdue, paid or cancelled' });
    }
    expect((await answer(() => http.updateStatus(req(raj), quote, undefined))).code).toBe(400);
    // The other way: a stage of the other kind, of another company, or none.
    for (const code of INVOICE) expect(await answer(() => http.moveStage(req(raj), quote, { stage_id: stages.invoice[code] }))).toEqual({ code: 400, message: 'That is not a quote stage' });
    for (const code of QUOTE) expect(await answer(() => http.moveStage(req(raj), invoice, { stage_id: stages.quote[code] }))).toEqual({ code: 400, message: 'That is not an invoice stage' });
    const theirs = (await q(`SELECT id FROM document_stages WHERE tenant_id = $1 AND kind = 'quote' AND code = 'draft'`, [other]))[0].id;
    expect((await answer(() => http.moveStage(req(raj), quote, { stage_id: theirs }))).code).toBe(400);
    for (const stage_id of ['nonsense', '', null, undefined, 5]) expect(await answer(() => http.moveStage(req(raj), quote, { stage_id }))).toEqual({ code: 400, message: 'Choose a stage' });
    for (const id of [quote, invoice]) expect(await after(id)).toMatchObject({ status: 'sent', stage: 'sent', lines: [], events: [] });
  });

  it('answers the same to someone who may not: not found when they cannot see it, a clear no when they can', async () => {
    for (const kind of ['quote', 'invoice'] as const) {
      const id = await doc(kind, 'sent', { owner: sue });
      const ways = (who: string, t?: string) => [
        () => http.moveStage(req(who, t), id, { stage_id: stages[kind].viewed }),
        () => http.updateStatus(req(who, t), id, { status: 'viewed' }),
      ];
      // Raj sees only his own documents; Zed is in another company.
      for (const way of [...ways(raj), ...ways(zed, other)]) expect(await answer(way)).toEqual({ code: 404, message: 'Quote or invoice not found' });
      for (const way of ways(vic)) expect(await answer(way)).toEqual({ code: 403, message: `You can see this ${kind} but your role does not let you change it.` });
      expect(await after(id)).toMatchObject({ status: 'sent', lines: [], events: [] });
    }
    for (const way of [() => http.moveStage(req(raj), '00000000-0000-0000-0000-000000000000', { stage_id: stages.quote.sent }), () => http.updateStatus(req(raj), '00000000-0000-0000-0000-000000000000', { status: 'sent' })]) {
      expect((await answer(way)).code).toBe(404);
    }
  });

  it('knows about an invoice the person cannot see, so one quote never becomes two invoices', async () => {
    const id = await doc('quote', 'sent');
    await q(`INSERT INTO invoice_line_items (invoice_id, description, quantity, unit_price_in_paise, gst_rate, line_total_in_paise, position) VALUES ($1, 'Work', 1, 100000, 18, 100000, 0)`, [id]);
    // Ann turns Raj's quote into an invoice of her own; Raj, who sees only his documents, cannot see it.
    const made = (await http.convert(req(ann), id)) as { id: string };
    await q(`UPDATE invoices SET owner_id = $2 WHERE id = $1`, [made.id, ann]);
    expect(await answer(() => requestWho.run(req(raj), () => http.get(req(raj), made.id)))).toMatchObject({ code: 404 });
    for (const way of [() => http.moveStage(req(raj), id, { stage_id: stages.quote.sent }), () => http.updateStatus(req(raj), id, { status: 'sent' })]) {
      expect(await answer(way)).toEqual({ code: 400, message: 'This quote already has an invoice, so it stays accepted' });
    }
    expect(await answer(() => http.convert(req(raj), id))).toEqual({ code: 400, message: 'This quote already has an invoice' });
    expect((await q(`SELECT count(*)::int AS n FROM invoices WHERE source_quote_id = $1`, [id]))[0].n).toBe(1);
  });

  it('keeps the rules when two people act at the same moment', async () => {
    for (let i = 0; i < 6; i++) {
      const id = await doc('quote', 'sent');
      await q(`INSERT INTO invoice_line_items (invoice_id, description, quantity, unit_price_in_paise, gst_rate, line_total_in_paise, position) VALUES ($1, 'Work', 1, 1000, 18, 1000, 0)`, [id]);
      const no = () => answer(() => http.updateStatus(req(raj), id, { status: 'rejected' }));
      const yes = () => answer(() => http.convert(req(ann), id));
      await Promise.all(i % 2 ? [no(), yes()] : [yes(), no()]);
      // Whoever was first, a quote with an invoice ends accepted.
      expect((await after(id)).status).toBe('accepted');
      expect((await q(`SELECT count(*)::int AS n FROM invoices WHERE source_quote_id = $1`, [id]))[0].n).toBe(1);
    }
  });

  it('cancels an invoice from its Cancel button under the same rules', async () => {
    const mine = await doc('invoice', 'sent');
    expect(await http.remove(req(raj), mine)).toEqual({ cancelled: true });
    expect(await after(mine)).toMatchObject({ status: 'cancelled', stage: 'cancelled', lines: [{ field: 'Status', old_value: 'sent', new_value: 'cancelled', user_id: raj }] });
    // Again changes nothing.
    expect(await http.remove(req(raj), mine)).toEqual({ cancelled: true });
    expect((await after(mine)).lines).toHaveLength(1);
    expect(await answer(async () => http.remove(req(raj), await doc('invoice', 'sent', { paid: 100 })))).toEqual({ code: 400, message: 'An invoice with payments cannot be cancelled' });
    // Seen but not hers to change: it used to say "cancelled" and leave the invoice as it was.
    const theirs = await doc('invoice', 'sent', { owner: sue });
    expect(await answer(() => http.remove(req(vic), theirs))).toEqual({ code: 403, message: 'You can see this invoice but your role does not let you change it.' });
    expect(await after(theirs)).toMatchObject({ status: 'sent', lines: [] });
  });

  it('keeps the first day a document was sent', async () => {
    const id = await doc('quote', 'draft');
    await http.updateStatus(req(raj), id, { status: 'sent' });
    await q(`UPDATE invoices SET sent_at = '2031-05-02T10:00:00Z' WHERE id = $1`, [id]);
    await http.updateStatus(req(raj), id, { status: 'viewed' });
    await http.updateStatus(req(raj), id, { status: 'sent' });
    expect((await q(`SELECT sent_at FROM invoices WHERE id = $1`, [id]))[0].sent_at.toISOString()).toBe('2031-05-02T10:00:00.000Z');
  });
});
