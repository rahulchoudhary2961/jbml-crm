import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { OwnCompaniesService } from '../src/crm-lists/own-companies.service.js';
import { CompaniesService } from '../src/contacts/companies.service.js';
import { InvoicesService } from '../src/invoices/invoices.service.js';
import { DocumentsService } from '../src/documents/documents.service.js';
import { DocumentSettingsService } from '../src/documents/document-settings.service.js';
import { PostgresFileStorage } from '../src/documents/storage.js';
import { ExportsService } from '../src/exports/exports.service.js';
import { CustomFieldsService } from '../src/custom-fields/custom-fields.service.js';
import { DocumentImportService } from '../src/invoices/document-import.service.js';
import { requestWho } from '../src/common/request-context.js';

/** Several own companies with a default seller (CRM-11), on the real database with row-level security and roles on. */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

describe('Own companies', () => {
  let admin: Pool, db: DatabaseService, own: OwnCompaniesService, invoices: InvoicesService, docs: DocumentsService, settings: DocumentSettingsService;
  let tenant: string, other: string, ann: string, raj: string, zed: string, deal: string, south: any;
  const stamp = Date.now();
  const as = <T>(userId: string, fn: () => Promise<T>, t = tenant) => requestWho.run({ tenantId: t, userId }, fn);
  const ctx = (userId: string, t = tenant) => ({ tenantId: t, userId });
  const KA = '29AAPFU0939F1ZR', MH = '27AAPFU0939F1ZV';
  const line = [{ description: 'Work', quantity: 1, unit_price_in_paise: 100000, gst_rate: 18 }];
  const save = (id: string | null, b: Record<string, unknown>, who = ann, t = tenant) => as(who, () => own.save(ctx(who, t), id, b), t);
  const setDefault = (id: string | null) => as(ann, () => own.setDefault(ctx(ann), id));
  const list = (who = ann, t = tenant) => as(who, () => own.list(ctx(who, t)), t);
  const bill = (b: Record<string, unknown> = {}, who = ann, t = tenant) => as(who, () => invoices.createInvoice(t, { invoice_type: 'invoice', place_of_supply: '29', line_items: line, ...b } as any, who), t) as Promise<any>;
  const seq = (n: string) => Number(n.slice(-5));

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1, idleTimeoutMillis: 0 });
    await admin.query(`SELECT set_config('app.system', 'on', false)`);
    [tenant, other] = (await admin.query(`INSERT INTO tenants (name, state, gstin, address, bank_details, invoice_terms) VALUES ('Main House', '27', $1, 'Pune', 'Main bank text', 'Main terms'), ('Other House', '27', NULL, NULL, NULL, NULL) RETURNING id`, [MH])).rows.map((r) => r.id);
    [ann, raj, zed] = (await admin.query(`INSERT INTO users (email, password_hash) VALUES ($1, 'x'), ($2, 'x'), ($3, 'x') RETURNING id`, ['ann', 'raj', 'zed'].map((n) => `${n}.own${stamp}@example.com`))).rows.map((r) => r.id);
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $4, 'owner'), ($2, $4, 'member'), ($3, $5, 'owner')`, [ann, raj, zed, tenant, other]);
    const p = (await admin.query(`INSERT INTO pipelines (tenant_id, name) VALUES ($1, 'Sales') RETURNING id`, [tenant])).rows[0].id;
    const s = (await admin.query(`INSERT INTO pipeline_stages (pipeline_id, name, position) VALUES ($1, 'New', 1) RETURNING id`, [p])).rows[0].id;
    deal = (await admin.query(`INSERT INTO deals (tenant_id, pipeline_id, stage_id, name, owner_id) VALUES ($1, $2, $3, 'Loom deal', $4) RETURNING id`, [tenant, p, s, ann])).rows[0].id;
    db = new DatabaseService();
    await db.onModuleInit();
    const storage = new PostgresFileStorage(db);
    own = new OwnCompaniesService(db);
    invoices = new InvoicesService(db);
    docs = new DocumentsService(db, storage);
    settings = new DocumentSettingsService(db, storage);
    south = await save(null, { name: 'South Traders', prefix: 'st', gstin: KA.toLowerCase(), address: 'Bengaluru', invoice_terms: 'South terms' });
  });
  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id IN ($1, $2)', [tenant, other]);
    await admin.query('DELETE FROM users WHERE id IN ($1, $2, $3)', [ann, raj, zed]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('checks a company and keeps its details apart from the main profile', async () => {
    expect(south).toMatchObject({ prefix: 'ST', gstin: KA, state: '29', pan: 'AAPFU0939F' });
    await expect(save(null, { name: 'X', prefix: 'Q' })).rejects.toThrow(/Q marks quotes/);
    await expect(save(null, { name: 'X', prefix: 'ABC' })).rejects.toThrow(/one or two/);
    await expect(save(null, { name: 'X', prefix: 'ST' })).rejects.toThrow(/number prefix/);
    await expect(save(null, { name: 'south traders', prefix: 'S2' })).rejects.toThrow(/this name/);
    await expect(save(null, { name: ' ', prefix: 'S2' })).rejects.toThrow(/name/);
    const main = (await admin.query(`SELECT name, gstin, state, address, invoice_terms FROM tenants WHERE id = $1`, [tenant])).rows[0];
    expect(main).toEqual({ name: 'Main House', gstin: MH, state: '27', address: 'Pune', invoice_terms: 'Main terms' });
  });

  it('numbers each company in its own series and splits GST by the state of the one that sells', async () => {
    const m1 = await bill();
    const s1 = await bill({ own_company_id: south.id });
    const m2 = await bill({ own_company_id: null });
    const s2 = await bill({ own_company_id: south.id });
    const q1 = await bill({ invoice_type: 'quote', own_company_id: south.id });
    expect(m1.invoice_number).toMatch(/^\d{4}-\d\d\/00001$/);
    expect(s1.invoice_number).toMatch(/^ST\/\d{4}-\d\d\/00001$/);
    expect(s1.invoice_number.length).toBeLessThanOrEqual(16);
    expect(q1.invoice_number).toMatch(/^Q\/ST\/\d{4}-\d\d\/00001$/);
    expect([seq(m2.invoice_number), seq(s2.invoice_number)]).toEqual([2, 2]);
    expect(m1).toMatchObject({ igst_amount_in_paise: 18000, cgst_amount_in_paise: 0, terms_conditions: 'Main terms' });
    expect(s1).toMatchObject({ igst_amount_in_paise: 0, cgst_amount_in_paise: 9000, sgst_amount_in_paise: 9000, terms_conditions: 'South terms' });
    expect(s1.seller).toMatchObject({ name: 'South Traders', gstin: KA, address: 'Bengaluru', bank_details: null });
    // Changing a line later still goes by the seller.
    await as(ann, () => invoices.addLineItem(tenant, s1.id, line[0] as any));
    expect(await as(ann, () => invoices.getInvoice(tenant, s1.id))).toMatchObject({ igst_amount_in_paise: 0, cgst_amount_in_paise: 18000 });
  });

  it('gives no number twice and leaves no gap when many are made at once', async () => {
    const made = await Promise.all(Array.from({ length: 8 }, (_, i) => bill({ own_company_id: i % 2 ? south.id : null })));
    for (const mine of [made.filter((_, i) => i % 2), made.filter((_, i) => !(i % 2))]) {
      const n = mine.map((x) => seq(x.invoice_number)).sort((a, b) => a - b);
      expect(n).toEqual([n[0], n[0] + 1, n[0] + 2, n[0] + 3]);
    }
  });

  it('sells as the default company unless one is chosen, and a quote is billed by the company that quoted', async () => {
    const mainQuote = await bill({ invoice_type: 'quote' });
    await setDefault(south.id);
    expect((await bill()).own_company_id).toBe(south.id);
    expect((await bill({ own_company_id: null })).own_company_id).toBeNull();
    const inv = (await as(ann, () => invoices.convertQuote(tenant, mainQuote.id, ann))) as any;
    expect(inv.own_company_id).toBeNull();
    expect(inv.invoice_number).not.toContain('ST/');
    expect(inv.igst_amount_in_paise).toBe(18000);
    await expect(save(south.id, { is_active: false })).rejects.toThrow(/default seller/);
    await expect(as(ann, () => own.remove(ctx(ann), south.id))).rejects.toThrow(/default seller/);
    await setDefault(null);
    expect((await list()).default_seller_id).toBeNull();
  });

  it('a company that is switched off sells nothing new, but still bills its own quote', async () => {
    const q = await bill({ invoice_type: 'quote', own_company_id: south.id });
    await save(south.id, { is_active: false });
    await expect(bill({ own_company_id: south.id })).rejects.toThrow(/switched off/);
    await expect(setDefault(south.id)).rejects.toThrow(/Switch this company on/);
    const inv = (await as(ann, () => invoices.convertQuote(tenant, q.id, ann))) as any;
    expect(inv).toMatchObject({ own_company_id: south.id, cgst_amount_in_paise: 9000 });
    expect((await save(south.id, { is_active: true })).gstin).toBe(KA);
  });

  it('keeps the prefix and the company once it has issued something, and deletes an unused one with its files', async () => {
    await expect(save(south.id, { prefix: 'SX' })).rejects.toThrow(/prefix stays/);
    await expect(as(ann, () => own.remove(ctx(ann), south.id))).rejects.toThrow(/Switch it off/);
    const spare = await save(null, { name: 'Spare', prefix: 'S9' });
    expect((await save(spare.id, { prefix: 'S8' })).prefix).toBe('S8');
    const acc = await as(ann, () => settings.addAccount(ctx(ann), { own_company_id: spare.id, label: 'Spare', account_name: 'Spare', bank_name: 'Spare Bank', account_number: '123456789012', ifsc: 'HDFC0001234' }));
    await as(ann, () => settings.setAsset(ctx(ann), 'logo', PNG, spare.id));
    const file = (await admin.query(`SELECT logo_file_id AS f FROM own_companies WHERE id = $1`, [spare.id])).rows[0].f;
    const tpl = await as(ann, () => settings.createTemplate(ctx(ann), { name: 'Zz spare', record_type: 'invoice', body: '{{bank_block}}', bank_mode: 'chosen', bank_account_ids: [acc.id] }));
    await as(ann, () => own.remove(ctx(ann), spare.id));
    expect((await admin.query(`SELECT 1 FROM stored_files WHERE id = $1`, [file])).rows).toEqual([]);
    expect((await admin.query(`SELECT bank_mode, bank_account_ids FROM document_templates WHERE id = $1`, [tpl.id])).rows[0]).toEqual({ bank_mode: 'default', bank_account_ids: [] });
    await as(ann, () => settings.deleteTemplate(ctx(ann), tpl.id));
  });

  it('prints only what belongs to the company that issues: its bank, its logo, or none', async () => {
    const account = (label: string, number: string, o?: string) => as(ann, () => settings.addAccount(ctx(ann), { own_company_id: o, label, account_name: label, bank_name: `${label} Bank`, account_number: number, ifsc: 'HDFC0001234' }));
    const mainAcc = await account('Mainland', '111122223333');
    await as(ann, () => settings.setAsset(ctx(ann), 'logo', PNG));
    await as(ann, () => settings.setSignatory(ctx(ann), 'Main Signer'));
    const tpl = (await as(ann, () => settings.createTemplate(ctx(ann), { name: 'Zz bank', record_type: 'invoice', body: '{{company_name}}\n{{bank_block}}', bank_mode: 'chosen', bank_account_ids: [mainAcc.id] }))).id;
    const s = await bill({ own_company_id: south.id }), m = await bill();
    const show = (id: string, type = 'invoice', key = tpl, extra = {}) => as(ann, () => docs.preview(ctx(ann), { record_type: type, record_id: id, template_key: key, ...extra }));
    const bare = await show(s.id);
    expect(bare.html).toContain('South Traders');
    expect(bare.html).not.toMatch(/111122223333|Mainland|data:image/);
    expect((await show(m.id)).html).toContain('111122223333');
    const mine = await as(ann, () => settings.company(ctx(ann), south.id));
    expect(mine).toMatchObject({ accounts: [], assets: { logo: false } });
    // With an account of its own, the template that chose only the main one's prints that.
    await account('Southern', '444455556666', south.id);
    const own2 = await show(s.id);
    expect(own2.html).toContain('444455556666');
    expect(own2.html).not.toContain('111122223333');
    // Both companies have a default account.
    expect((await as(ann, () => settings.company(ctx(ann)))).accounts.map((a: any) => [a.label, a.is_default])).toEqual([['Mainland', true]]);
    expect((await as(ann, () => settings.allAccounts(ctx(ann)))).accounts.map((a: any) => [a.label, a.company_name, a.is_default])).toEqual([['Mainland', null, true], ['Southern', 'South Traders', true]]);
  });

  it('a deal’s document is of the chosen company, and its public page names that one with its own logo', async () => {
    const make = (extra = {}) => as(ann, () => docs.save(ctx(ann), { record_type: 'deal', record_id: deal, template_key: 'builtin:proforma', ...extra }));
    const show = (extra = {}) => as(ann, () => docs.preview(ctx(ann), { record_type: 'deal', record_id: deal, template_key: 'builtin:proforma', ...extra }));
    expect((await show()).html).toContain('Main House');
    expect((await show({ own_company_id: south.id })).html).toContain('South Traders');
    const saved = await make({ own_company_id: south.id });
    const token = `own${stamp}`.padEnd(40, 'x');
    await admin.query(`UPDATE documents SET public_token = $2 WHERE id = $1`, [saved.id, token]);
    expect(await docs.publicPage(token)).toMatchObject({ company: 'South Traders', has_logo: false });
    await expect(docs.publicLogo(token)).rejects.toThrow(/no logo/);
    await as(ann, () => settings.setAsset(ctx(ann), 'logo', PNG, south.id));
    expect(await docs.publicPage(token)).toMatchObject({ has_logo: true });
    const main = await make();
    await admin.query(`UPDATE documents SET public_token = $2 WHERE id = $1`, [main.id, `m${token.slice(1)}`]);
    expect(await docs.publicPage(`m${token.slice(1)}`)).toMatchObject({ company: 'Main House', has_logo: true });
  });

  it('splits GST on a deal’s document by the state of the chosen company', async () => {
    const client = (await as(ann, () => new CompaniesService(db).createCompany(tenant, { name: 'Mysuru Mill', gstin: KA }, ann))) as any;
    await admin.query(`UPDATE deals SET company_id = $2 WHERE id = $1`, [deal, client.id]);
    await admin.query(
      `INSERT INTO record_products (tenant_id, deal_id, name, quantity, unit_price_in_paise, discount_percent, tax_rate, discount_in_paise, line_total_in_paise, tax_in_paise, position)
       VALUES ($1, $2, 'Loom', 1, 100000, 0, 18, 0, 100000, 18000, 1)`, [tenant, deal]);
    const totals = async (own_company_id?: string | null) => (await as(ann, () => docs.preview(ctx(ann), { record_type: 'deal', record_id: deal, template_key: 'builtin:proforma', own_company_id }))).totals;
    expect(await totals(null)).toMatchObject({ igst: 18000, cgst: 0, sgst: 0, total: 118000 });
    expect(await totals(south.id)).toMatchObject({ igst: 0, cgst: 9000, sgst: 9000, total: 118000 });
  });

  it('moves a saved document to another company: its next number, tax, usual terms and history', async () => {
    const change = (id: string, own_company_id: unknown, extra = {}) => as(ann, () => invoices.updateInvoice(tenant, id, { own_company_id, ...extra }, ann)) as Promise<any>;
    const inv = await bill();
    const next = seq((await bill({ own_company_id: south.id })).invoice_number) + 1;
    const moved = await change(inv.id, south.id);
    expect(moved.invoice_number).toMatch(new RegExp(`^ST/.*${String(next).padStart(5, '0')}$`));
    expect(moved).toMatchObject({ own_company_id: south.id, terms_conditions: 'South terms', cgst_amount_in_paise: 9000, igst_amount_in_paise: 0, seller: { name: 'South Traders' } });
    const said = (await admin.query("SELECT field, old_value, new_value FROM crm_history WHERE invoice_id = $1 AND kind = 'field' AND field IN ('My company', 'Number') ORDER BY field", [inv.id])).rows;
    expect(said).toEqual([{ field: 'My company', old_value: 'Main House', new_value: 'South Traders' }, { field: 'Number', old_value: inv.invoice_number, new_value: moved.invoice_number }]);
    // The same company again changes nothing.
    expect((await change(inv.id, south.id)).invoice_number).toBe(moved.invoice_number);
    // The number that was the last of the main company is free again, so its series has no gap.
    expect((await change(inv.id, null)).invoice_number).toBe(inv.invoice_number);
    // A number the customer has already seen is not given to anybody else.
    const sent = await bill();
    await as(ann, () => invoices.updateInvoiceStatus(tenant, sent.id, 'sent', ann));
    await change(sent.id, south.id);
    expect(seq((await bill()).invoice_number)).toBe(seq(sent.invoice_number) + 1);
    // Terms somebody wrote stay.
    const own2 = await bill({ terms_conditions: 'By hand' });
    expect((await change(own2.id, south.id)).terms_conditions).toBe('By hand');
    await expect(change(own2.id, tenant)).rejects.toThrow(/does not exist/);
    const q = await bill({ invoice_type: 'quote' });
    expect((await change(q.id, south.id)).invoice_number).toMatch(/^Q\/ST\//);
    await as(ann, () => invoices.recordPayment(tenant, own2.id, { amount_in_paise: 100, payment_method: 'cash' } as any));
    await expect(change(own2.id, null)).rejects.toThrow(/payments cannot be changed/);
  });

  it('prints the chosen details of the client on a deal’s document', async () => {
    const client = (await as(ann, () => new CompaniesService(db).createCompany(tenant, { name: 'Two State Mill', gstin: MH, detail_sets: [{ name: 'Karnataka', gstin: KA, address: 'Mysuru' }] }, ann))) as any;
    await admin.query(`UPDATE deals SET company_id = $2 WHERE id = $1`, [deal, client.id]);
    const body = { record_type: 'deal', record_id: deal, template_key: 'builtin:proforma', own_company_id: south.id };
    const show = (extra = {}) => as(ann, () => docs.preview(ctx(ann), { ...body, ...extra }));
    const usual = await show();
    expect(usual.bill_sets.map((s) => s.name)).toEqual(['Main details', 'Karnataka']);
    expect(usual).toMatchObject({ detail_set_id: null, totals: { igst: 18000, cgst: 0 } });
    const chosen = await show({ detail_set_id: client.detail_sets[0].id });
    expect(chosen).toMatchObject({ detail_set_id: client.detail_sets[0].id, totals: { igst: 0, cgst: 9000 } });
    expect(chosen.content).toContain('Mysuru');
    const saved = await as(ann, () => docs.save(ctx(ann), { ...body, detail_set_id: client.detail_sets[0].id }));
    expect((await admin.query('SELECT content FROM documents WHERE id = $1', [saved.id])).rows[0].content).toContain('Mysuru');
    await expect(show({ detail_set_id: tenant })).rejects.toThrow(/not this customer/);
  });

  it('imports documents for the company each row names, else the one chosen for the file', async () => {
    const imp = new DocumentImportService(db, invoices);
    const run = (rows: Record<string, unknown>[], extra = {}) => as(ann, () => imp.importRows(ctx(ann), { kind: 'invoice', rows: rows.map((r) => ({ company: 'Sheet Buyer', item: 'Work', price: '100', ...r })), ...extra }));
    expect(await run([{ number: 'S-1', seller: 'south  traders' }, { number: 'S-2', seller: 'st' }, { number: 'S-3', seller: 'Main House' }, { number: 'S-4' }, { number: 'S-5', seller: 'Nobody' }], { own_company_id: south.id }))
      .toMatchObject({ created: 4, errors: [{ row: 6, message: expect.stringMatching(/no company called “Nobody”/) }] });
    const by = Object.fromEntries((await admin.query("SELECT import_number, own_company_id FROM invoices WHERE tenant_id = $1 AND import_number LIKE 'S-%'", [tenant])).rows.map((r) => [r.import_number, r.own_company_id]));
    expect(by).toEqual({ 'S-1': south.id, 'S-2': south.id, 'S-3': null, 'S-4': south.id });
    await run([{ number: 'S-6' }]);
    expect((await admin.query("SELECT own_company_id FROM invoices WHERE tenant_id = $1 AND import_number = 'S-6'", [tenant])).rows[0].own_company_id).toBeNull();
    await expect(run([{ number: 'S-7' }], { own_company_id: tenant })).rejects.toThrow(/does not exist/);
  });

  it('filters the list and names the company in the export', async () => {
    const got = async (seller: string) => (await as(ann, () => invoices.list(ctx(ann), { type: 'invoice', seller }))).invoices.map((i: any) => i.own_company_id);
    expect(new Set(await got(south.id))).toEqual(new Set([south.id]));
    expect(new Set(await got('main'))).toEqual(new Set([null]));
    await expect(got('nonsense')).rejects.toThrow(/seller/);
    const exp = new ExportsService(db, new CustomFieldsService(db), vi.fn() as any, vi.fn() as any, vi.fn() as any, vi.fn() as any, invoices);
    const f = (await as(ann, () => exp.file(ctx(ann), 'invoices', { seller: south.id, format: 'csv' }))) as any;
    const text = f.csv as string;
    expect(text).toContain('My company');
    expect(text).toContain('South Traders');
    expect(text).not.toContain('Main House');
  });

  it('is changed only with the CRM settings right, and never reaches another account', async () => {
    const seen = await list(raj);
    expect(seen.companies.map((c: any) => c.name)).toEqual(['South Traders']);
    expect(seen.can_change).toBe(false);
    await expect(save(south.id, { name: 'Mine' }, raj)).rejects.toThrow();
    await expect(as(raj, () => own.setDefault(ctx(raj), south.id))).rejects.toThrow();
    await expect(as(raj, () => own.remove(ctx(raj), south.id))).rejects.toThrow();
    expect((await list(zed, other)).companies).toEqual([]);
    await expect(save(south.id, { name: 'Theirs' }, zed, other)).rejects.toThrow(/not found/i);
    await expect(bill({ own_company_id: south.id }, zed, other)).rejects.toThrow(/does not exist/);
    await expect(as(zed, () => own.setDefault(ctx(zed, other), south.id), other)).rejects.toThrow(/not found/i);
    await expect(as(zed, () => settings.company(ctx(zed, other), south.id), other)).rejects.toThrow(/not found/i);
  });
});
