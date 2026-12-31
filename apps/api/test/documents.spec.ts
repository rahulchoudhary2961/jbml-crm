import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool } from 'pg';
import JSZip from 'jszip';
import { DatabaseService } from '../src/database/database.service.js';
import { InvoicesService } from '../src/invoices/invoices.service.js';
import { DocumentsService } from '../src/documents/documents.service.js';
import { DocumentSettingsService } from '../src/documents/document-settings.service.js';
import { PostgresFileStorage } from '../src/documents/storage.js';
import { fillDocx, fillXml, docxFields } from '../src/documents/docx-fill.js';
import { amountInWords } from '../src/documents/words.js';
import { documentValues, type DocData } from '../src/documents/model.js';
import { renderHtml } from '../src/documents/render-html.js';
import { mergeBody, rupeeText } from '../src/email-templates/merge.js';
import { requestWho } from '../src/common/request-context.js';

/** Documents from templates (CRM-40) on the real database with row-level security and CRM roles on. */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

const sample = (over: Partial<DocData> = {}): DocData => ({
  kind: 'invoice', title: 'Tax invoice', number: 'INV-1', date: '21 Dec 2026', dueDate: null,
  seller: { name: 'Seller & Co', address: null, gstin: '27AAPFU0939F1ZV', phone: null, email: null, state: '27', pan: null, stateName: 'Maharashtra' },
  printCompany: true,
  billTo: { name: '<b>Client</b>', address: null, gstin: null, phone: null, email: null, state: null },
  placeOfSupply: null,
  lines: [{ description: 'Thing <i>one</i> & more', hsn: '9983', quantity: 2, unit: 'nos', rate: 100000, gstRate: 18, amount: 200000 }],
  totals: { subtotal: 200000, cgst: 18000, sgst: 18000, igst: 0, tax: 36000, total: 236000 },
  banks: [], upiLink: null, dealTitle: null, notes: null, terms: null, owner: { name: null, email: null }, me: { name: null, email: null }, signatory: null,
  ...over,
});

describe('Document text rules', () => {
  const flags = { stamp: false, signature: false, qr: false };

  it('merges fields, drops lines whose only fields are empty, and keeps no placeholder', () => {
    const v = documentValues(sample(), flags, '21 Dec 2026');
    const m = mergeBody('Bill to {{client_name}}\nGSTIN: {{client_gstin}}\nDue: {{document_due_date}}\nTotal {{total}} {{nothing_like_this}}', v, 40000);
    expect(m.text).toBe('Bill to Client\nTotal ₹2,360');
    expect(m.text).not.toContain('{{');
  });

  it('escapes everything a person typed when drawing the preview', () => {
    const d = sample();
    const html = renderHtml('# A & B <script>alert(1)</script>\n[[items_table]]', d, {});
    expect(html).not.toContain('<script>');
    expect(html).toContain('A &amp; B &lt;script&gt;');
    expect(html).toContain('Thing &lt;i&gt;one&lt;/i&gt; &amp; more');
  });

  it('says amounts in words the Indian way', () => {
    expect(rupeeText(16788050)).toBe('₹1,67,880.50');
    expect(amountInWords(16788050)).toBe('One Lakh Sixty-Seven Thousand Eight Hundred Eighty Rupees and Fifty Paise Only');
    expect(amountInWords(16788000)).toBe('One Lakh Sixty-Seven Thousand Eight Hundred Eighty Rupees Only');
    expect(amountInWords(1000000000)).toBe('One Crore Rupees Only');
    expect(amountInWords(12345678900)).toBe('Twelve Crore Thirty-Four Lakh Fifty-Six Thousand Seven Hundred Eighty-Nine Rupees Only');
    expect(amountInWords(0)).toBe('Zero Rupees Only');
    expect(amountInWords(5)).toBe('Zero Rupees and Five Paise Only');
  });
});

describe('DOCX merge fields', () => {
  const make = async (paragraphs: string) => {
    const zip = new JSZip();
    zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>');
    zip.file('word/document.xml', `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraphs}</w:body></w:document>`);
    return zip.generateAsync({ type: 'nodebuffer' });
  };
  const textOf = (xml: string) => [...xml.matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map((m) => m[1]).join('');

  it('fills a field Word split over several runs, and keeps the formatting of the first run', async () => {
    const file = await make(
      '<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Dear {{cli</w:t></w:r><w:r><w:t>ent_na</w:t></w:r><w:r><w:t>me}}, total {{ total }}.</w:t></w:r></w:p><w:p><w:r><w:t>GSTIN {{company_gstin}} {{unknown}}end</w:t></w:r></w:p>'
    );
    expect((await docxFields(file)).sort()).toEqual(['client_name', 'company_gstin', 'total', 'unknown']);
    const out = await fillDocx(file, { client_name: 'A & B <Ltd>', total: '₹2,360', company_gstin: '27AAPFU0939F1ZV' });
    const xml = await (await JSZip.loadAsync(out)).files['word/document.xml'].async('string');
    expect(textOf(xml)).toBe('Dear A &amp; B &lt;Ltd&gt;, total ₹2,360.GSTIN 27AAPFU0939F1ZV end');
    expect(xml).toContain('<w:rPr><w:b/></w:rPr><w:t xml:space="preserve">Dear A &amp; B &lt;Ltd&gt;');
    expect(xml).not.toContain('{{');
  });

  it('turns line breaks in a value into Word line breaks, and leaves text without fields alone', () => {
    const p = '<w:p><w:r><w:t>Items: {{items}}</w:t></w:r></w:p><w:p><w:r><w:t>Plain &amp; simple</w:t></w:r></w:p>';
    const xml = fillXml(p, { items: 'one\ntwo' });
    expect(xml).toContain('Items: one</w:t><w:br/><w:t');
    expect(xml.endsWith('<w:p><w:r><w:t>Plain &amp; simple</w:t></w:r></w:p>')).toBe(true);
  });

  it('refuses a file that is not a DOCX', async () => {
    await expect(docxFields(Buffer.from('not a zip'))).rejects.toThrow(/not a DOCX/);
  });
});

describe('Documents from templates', () => {
  let admin: Pool;
  let db: DatabaseService;
  let invoices: InvoicesService, docs: DocumentsService, settings: DocumentSettingsService, storage: PostgresFileStorage;
  let tenant: string, other: string, ann: string, raj: string, zed: string, pipeline: string, stageId: string;
  const stamp = Date.now();
  const as = <T>(userId: string, fn: () => Promise<T>, t = tenant) => requestWho.run({ tenantId: t, userId }, fn);
  const ctx = (userId: string, t = tenant) => ({ tenantId: t, userId });
  const total = async (id: string) => (await admin.query(`SELECT subtotal_in_paise, cgst_amount_in_paise, sgst_amount_in_paise, igst_amount_in_paise, total_tax_in_paise, total_in_paise FROM invoices WHERE id = $1`, [id])).rows[0];

  const make = async (userId: string, type: 'quote' | 'invoice', place: string) => {
    const inv = await as(userId, () => invoices.createInvoice(tenant, { invoice_type: type, place_of_supply: place } as any, userId));
    await as(userId, () => invoices.addLineItem(tenant, inv!.id, { description: 'Website design', quantity: 1, unit_price_in_paise: 1234567, gst_rate: 18, hsn_sac_code: '998314' } as any));
    await as(userId, () => invoices.addLineItem(tenant, inv!.id, { description: 'Hosting <1 year>', quantity: 3, unit_price_in_paise: 33333, gst_rate: 12, unit: 'nos' } as any));
    await as(userId, () => invoices.addLineItem(tenant, inv!.id, { description: 'Support', quantity: 1, unit_price_in_paise: 999, gst_rate: 5 } as any));
    return inv!.id as string;
  };
  const deal = async (name: string, owner: string, value = 5000000) =>
    (await admin.query(`INSERT INTO deals (tenant_id, pipeline_id, stage_id, name, owner_id, value, status) VALUES ($1, $2, $3, $4, $5, $6, 'open') RETURNING id`, [tenant, pipeline, stageId, name, owner, value])).rows[0].id as string;
  const preview = (userId: string, type: string, id: string, key: string, extra: Record<string, unknown> = {}) =>
    as(userId, () => docs.preview(ctx(userId), { record_type: type, record_id: id, template_key: key, ...extra }));
  const make_tpl = (b: Record<string, unknown>) => as(ann, () => settings.createTemplate(ctx(ann), { body: 'Hello {{client_name}}\n{{bank_block}}\n{{qr_block}}', ...b }));

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    // The connection must not be dropped when idle: a new one would not have app.system set.
    admin = new Pool({ connectionString: adminUrl, max: 1, idleTimeoutMillis: 0 });
    await admin.query(`SELECT set_config('app.system', 'on', false)`);
    [tenant, other] = (await admin.query(`INSERT INTO tenants (name, state, gstin, upi_id) VALUES ('Docs A', '27', '27AAPFU0939F1ZV', 'docs@okbank'), ('Docs B', '27', null, null) RETURNING id`)).rows.map((r) => r.id);
    [ann, raj, zed] = (await admin.query(`INSERT INTO users (email, password_hash, full_name) VALUES ($1, 'x', 'Ann'), ($2, 'x', 'Raj'), ($3, 'x', 'Zed') RETURNING id`, ['ann', 'raj', 'zed'].map((n) => `${n}.docs${stamp}@example.com`))).rows.map((r) => r.id);
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $4, 'owner'), ($2, $4, 'member'), ($3, $5, 'owner')`, [ann, raj, zed, tenant, other]);
    pipeline = (await admin.query(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales', true) RETURNING id`, [tenant])).rows[0].id;
    stageId = (await admin.query(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'New', 1, 10, '[]') RETURNING id`, [pipeline])).rows[0].id;
    db = new DatabaseService();
    await db.onModuleInit();
    storage = new PostgresFileStorage(db);
    invoices = new InvoicesService(db);
    docs = new DocumentsService(db, storage);
    settings = new DocumentSettingsService(db, storage);
  });

  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id IN ($1, $2)', [tenant, other]);
    await admin.query('DELETE FROM users WHERE id IN ($1, $2, $3)', [ann, raj, zed]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('lists every line and prints the record\'s own totals to the paisa, split as CGST and SGST inside the state', async () => {
    const id = await make(ann, 'invoice', '27');
    const t = await total(id);
    expect(Number(t.igst_amount_in_paise)).toBe(0);
    const p = await preview(ann, 'invoice', id, 'builtin:tax_invoice');
    expect(p.totals).toEqual({ subtotal: Number(t.subtotal_in_paise), cgst: Number(t.cgst_amount_in_paise), sgst: Number(t.sgst_amount_in_paise), igst: 0, tax: Number(t.total_tax_in_paise), total: Number(t.total_in_paise) });
    for (const d of ['Website design', 'Hosting &lt;1 year&gt;', 'Support', '998314']) expect(p.html).toContain(d);
    expect(p.html).toContain('CGST');
    expect(p.html).toContain('SGST');
    expect(p.html).not.toContain('IGST');
    expect(p.html).toContain(rupeeText(Number(t.total_in_paise)).replace('₹', '₹'));
    expect(p.content).toContain('Total in words:');
    expect(p.content).not.toContain('{{');
  });

  it('prints only the goods or only the services of a quote or a deal, with a total of those lines', async () => {
    const id = await make(ann, 'quote', '29');
    // A product marked as a service counts as one whatever its code; a typed line goes by its code (a SAC starts with 99).
    const product = (await admin.query(`INSERT INTO products (tenant_id, name, sku, price_in_paise, gst_rate, kind) VALUES ($1, 'Training', 'TR-1', 100000, 18, 'service') RETURNING id`, [tenant])).rows[0].id as string;
    await as(ann, () => invoices.addLineItem(tenant, id, { product_id: product, quantity: 1 } as any));
    const services = (await make_tpl({ name: 'Zz services', record_type: 'quote', bank_mode: 'none', body: '{{items_table}}', item_kind: 'service' })).id;
    const goods = (await make_tpl({ name: 'Zz goods', record_type: 'quote', bank_mode: 'none', body: '{{items_table}}', item_kind: 'goods' })).id;
    const s = await preview(ann, 'quote', id, services);
    for (const d of ['Website design', 'Training']) expect(s.html).toContain(d);
    expect(s.html).not.toContain('Support');
    expect(s.totals.subtotal).toBe(1334567);
    expect(s.totals.igst).toBe(222222 + 18000);
    const g = await preview(ann, 'quote', id, goods);
    expect(g.html).not.toContain('Website design');
    // The two halves are the whole quote.
    expect(s.totals.total + g.totals.total).toBe(Number((await total(id)).total_in_paise));
    const deals_ = (await make_tpl({ name: 'Zz deal services', record_type: 'deal', bank_mode: 'none', body: '{{items_table}}', item_kind: 'service' })).id;
    await expect(preview(ann, 'deal', await deal('No lines', ann), deals_)).rejects.toThrow(/prints only services/);
    await expect(make_tpl({ name: 'Zz half an invoice', record_type: 'invoice', bank_mode: 'none', item_kind: 'goods' })).rejects.toThrow(/everything the invoice bills/);
    for (const t of [services, goods, deals_]) await as(ann, () => settings.deleteTemplate(ctx(ann), t));
  });

  it('prints IGST for another state', async () => {
    const id = await make(ann, 'quote', '29');
    const t = await total(id);
    expect(Number(t.igst_amount_in_paise)).toBeGreaterThan(0);
    const p = await preview(ann, 'quote', id, 'builtin:quotation');
    expect(p.totals.igst).toBe(Number(t.igst_amount_in_paise));
    expect(p.totals.total).toBe(Number(t.total_in_paise));
    expect(p.html).toContain('IGST');
    expect(p.html).not.toContain('CGST');
  });

  it('offers templates in their order, not those switched off, and on a deal only those of its pipeline', async () => {
    const service = (await admin.query(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Service', false) RETURNING id`, [tenant])).rows[0].id as string;
    const deal = (await admin.query(`INSERT INTO deals (tenant_id, name, pipeline_id, stage_id, owner_id) VALUES ($1, 'For templates', $2, $3, $4) RETURNING id`, [tenant, pipeline, stageId, ann])).rows[0].id as string;
    const make = async (name: string, extra: Record<string, unknown>) => (await make_tpl({ name, record_type: 'deal', bank_mode: 'none', ...extra })).id;
    const last = await make('Zz last', { sort: 900 });
    const first = await make('Zz first', { sort: 1, pipeline_ids: [pipeline] });
    const off = await make('Zz off', { is_active: false });
    const elsewhere = await make('Zz service', { pipeline_ids: [service] });
    const offered = (await as(ann, () => docs.templates(ctx(ann), 'deal', deal))).templates.filter((t) => !t.builtin).map((t) => t.key);
    expect(offered).toEqual([first, last]);
    await expect(preview(ann, 'deal', deal, off)).rejects.toThrow(/switched off/);
    await expect(preview(ann, 'deal', deal, elsewhere)).rejects.toThrow(/pipeline/);
    await expect(as(ann, () => docs.save(ctx(ann), { record_type: 'deal', record_id: deal, template_key: elsewhere }))).rejects.toThrow(/pipeline/);
    await expect(make('Zz bad', { sort: -1 })).rejects.toThrow(/sort order/);
    await expect(make('Zz ghost', { pipeline_ids: [deal] })).rejects.toThrow(/does not exist/);
    await as(ann, () => settings.updateTemplate(ctx(ann), off, { is_active: true }));
    expect((await preview(ann, 'deal', deal, off)).template.key).toBe(off);
    for (const id of [last, first, off, elsewhere]) await as(ann, () => settings.deleteTemplate(ctx(ann), id));
  });

  it('keeps a template to chosen people and departments, and the departments under them', async () => {
    const deal = (await admin.query(`INSERT INTO deals (tenant_id, name, pipeline_id, stage_id, owner_id) VALUES ($1, 'For access', $2, $3, $4) RETURNING id`, [tenant, pipeline, stageId, raj])).rows[0].id as string;
    const sales = (await admin.query(`INSERT INTO departments (tenant_id, name) VALUES ($1, 'Sales') RETURNING id`, [tenant])).rows[0].id as string;
    const north = (await admin.query(`INSERT INTO departments (tenant_id, name, parent_id) VALUES ($1, 'North', $2) RETURNING id`, [tenant, sales])).rows[0].id as string;
    const offered = async (who: string) => (await as(who, () => docs.templates(ctx(who), 'deal', deal))).templates.filter((t) => !t.builtin).map((t) => t.key);
    const tpl = (await make_tpl({ name: 'Zz sales only', record_type: 'deal', bank_mode: 'none', department_ids: [sales] })).id;
    expect(await offered(raj)).not.toContain(tpl);
    await expect(preview(raj, 'deal', deal, tpl)).rejects.toThrow(/other people or departments/);
    // The owner may use any.
    expect(await offered(ann)).toContain(tpl);
    await admin.query(`INSERT INTO department_members (tenant_id, department_id, user_id) VALUES ($1, $2, $3)`, [tenant, north, raj]);
    expect(await offered(raj)).toContain(tpl);
    await as(ann, () => settings.updateTemplate(ctx(ann), tpl, { department_ids: [], user_ids: [ann] }));
    expect(await offered(raj)).not.toContain(tpl);
    await as(ann, () => settings.updateTemplate(ctx(ann), tpl, { user_ids: [ann, raj] }));
    expect((await preview(raj, 'deal', deal, tpl)).template.key).toBe(tpl);
    await expect(make_tpl({ name: 'Zz outsider', record_type: 'deal', bank_mode: 'none', user_ids: [zed] })).rejects.toThrow(/does not exist/);
    await as(ann, () => settings.deleteTemplate(ctx(ann), tpl));
    await admin.query('DELETE FROM departments WHERE id IN ($1, $2)', [north, sales]);
  });

  it('prints only the bank accounts and QR code the template chooses', async () => {
    const a = await as(ann, () => settings.addAccount(ctx(ann), { label: 'Main', account_name: 'Docs A', bank_name: 'First Bank', account_number: '111122223333', ifsc: 'HDFC0001234', upi_id: 'main@okbank' }));
    const b = await as(ann, () => settings.addAccount(ctx(ann), { label: 'Second', account_name: 'Docs A', bank_name: 'Other Bank', account_number: '999988887777', ifsc: 'ICIC0004321' }));
    const c = await as(ann, () => settings.company(ctx(ann)));
    expect(c.accounts.map((x: any) => [x.label, x.is_default])).toEqual([['Main', true], ['Second', false]]);
    const id = await make(ann, 'invoice', '27');
    const run = async (o: Record<string, unknown>) => (await preview(ann, 'invoice', id, (await make_tpl({ name: `T ${Math.random()}`, record_type: 'invoice', ...o })).id)).html;
    const none = await run({ bank_mode: 'none', print_qr: false });
    expect(none).not.toContain('111122223333');
    expect(none).not.toContain('UPI QR code');
    const def = await run({ bank_mode: 'default', print_qr: true });
    expect(def).toContain('111122223333');
    expect(def).not.toContain('999988887777');
    expect(def).toContain('UPI QR code');
    const second = await run({ bank_mode: 'chosen', bank_account_ids: [b.id] });
    expect(second).toContain('999988887777');
    expect(second).not.toContain('111122223333');
    const all = await run({ bank_mode: 'all' });
    expect(all).toContain('111122223333');
    expect(all).toContain('999988887777');
    // The built-in quotation prints no QR code, and a quote never gets one.
    const q = await make(ann, 'quote', '27');
    expect((await preview(ann, 'quote', q, 'builtin:quotation')).html).not.toContain('UPI QR code');
    await expect(as(ann, () => settings.updateAccount(ctx(ann), a.id, { label: 'Main', ifsc: 'bad' }))).rejects.toThrow(/IFSC/);
  });

  it('saves the document with its PDF and DOCX, lists it, and writes the timeline line', async () => {
    const id = await make(ann, 'invoice', '27');
    const p = await preview(ann, 'invoice', id, 'builtin:tax_invoice');
    const edited = p.content.replace('Total in words:', 'Amount chargeable in words:');
    const saved = await as(ann, () => docs.save(ctx(ann), { record_type: 'invoice', record_id: id, template_key: 'builtin:tax_invoice', name: 'Invoice for Acme', content: edited }));
    const list = await as(ann, () => docs.list(ctx(ann), 'invoice', id));
    expect(list.documents.map((d: any) => [d.name, d.template_name, d.user_name, d.link_token])).toEqual([['Invoice for Acme', 'Tax invoice', 'Ann', null]]);
    const pdf = await as(ann, () => docs.file(ctx(ann), saved.id, 'pdf'));
    expect(pdf.data.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdf.filename).toBe('Invoice_for_Acme.pdf');
    const docx = await as(ann, () => docs.file(ctx(ann), saved.id, 'docx'));
    expect(docx.data.subarray(0, 2).toString()).toBe('PK');
    const body = await JSZip.loadAsync(docx.data).then((z) => z.files['word/document.xml'].async('string'));
    expect(body).toContain('Amount chargeable in words:');
    expect(body).toContain('Website design');
    const h = await admin.query(`SELECT kind, body, user_id FROM crm_history WHERE invoice_id = $1 AND body LIKE 'Document%'`, [id]);
    expect(h.rows).toEqual([{ kind: 'activity', body: "Document 'Invoice for Acme' saved", user_id: ann }]);
    const fileIds = (await admin.query(`SELECT pdf_file_id, docx_file_id FROM documents WHERE id = $1`, [saved.id])).rows[0];
    await as(ann, () => docs.remove(ctx(ann), saved.id));
    expect((await as(ann, () => docs.list(ctx(ann), 'invoice', id))).documents).toEqual([]);
    // The files go with the document.
    expect((await admin.query(`SELECT count(*)::int AS n FROM stored_files WHERE id IN ($1, $2)`, [fileIds.pdf_file_id, fileIds.docx_file_id])).rows[0].n).toBe(0);
  });

  it('makes documents from a deal through the deal-lines adapter, and writes the deal timeline line', async () => {
    const d = await deal('Big project', ann, 5000000);
    const p = await preview(ann, 'deal', d, 'builtin:proposal');
    expect(p.html).toContain('Big project');
    expect(p.totals.total).toBe(5000000);
    expect(p.html).toContain('₹50,000');
    const saved = await as(ann, () => docs.save(ctx(ann), { record_type: 'deal', record_id: d, template_key: 'builtin:proforma' }));
    expect((await admin.query(`SELECT body FROM deal_activities WHERE deal_id = $1 AND body LIKE 'Document%'`, [d])).rows[0].body).toBe("Document 'Proforma invoice Big project' saved");
    expect((await as(ann, () => docs.list(ctx(ann), 'deal', d))).documents.length).toBe(1);
    await expect(preview(ann, 'invoice', d, 'builtin:proposal')).rejects.toThrow(/for deals/);
    await as(ann, () => docs.remove(ctx(ann), saved.id));
  });

  it("prints a deal's product lines with their own GST, to the paisa of its totals", async () => {
    const d = await deal('Product deal', ann, 0);
    await admin.query(
      `INSERT INTO record_products (tenant_id, deal_id, name, hsn_sac_code, quantity, unit_price_in_paise, discount_percent, tax_rate, discount_in_paise, line_total_in_paise, tax_in_paise, position)
       VALUES ($1, $2, 'Boiler', '8419', 2, 1234500, 0, 18, 0, 2469000, 444420, 1),
              ($1, $2, 'Filter', '8421', 1.5, 99900, 10, 5, 14985, 134915, 6746, 2)`,
      [tenant, d]
    );
    const p = await preview(ann, 'deal', d, 'builtin:proposal');
    expect(p.html).toContain('Boiler');
    expect(p.html).toContain('Filter');
    expect(p.totals.subtotal).toBe(2469000 + 134915);
    expect(p.totals.tax).toBe(444420 + 6746);
    expect(p.totals.total).toBe(2469000 + 134915 + 444420 + 6746);
  });

  it('serves a public link without sign-in until it is turned off, and says "not found" to a guess', async () => {
    const id = await make(ann, 'quote', '27');
    const saved = await as(ann, () => docs.save(ctx(ann), { record_type: 'quote', record_id: id, template_key: 'builtin:quotation' }));
    expect((await docs.publicPdf('A'.repeat(32)).catch((e) => e.message))).toMatch(/not available/);
    const on = await as(ann, () => docs.setLink(ctx(ann), saved.id, true));
    expect(on.link_token).toMatch(/^[A-Za-z0-9_-]{32}$/);
    const again = await as(ann, () => docs.setLink(ctx(ann), saved.id, true));
    expect(again.link_token).toBe(on.link_token);
    const f = await docs.publicPdf(on.link_token!);
    expect(f.data.subarray(0, 5).toString()).toBe('%PDF-');
    // A wrong token, a near miss and rubbish are all the same answer.
    for (const t of [on.link_token!.slice(0, -1) + (on.link_token!.endsWith('A') ? 'B' : 'A'), 'short', "x' OR '1'='1", '../../etc/passwd']) await expect(docs.publicPdf(t)).rejects.toThrow(/not available/);
    // Another company cannot read or switch it.
    await expect(as(zed, () => docs.setLink(ctx(zed, other), saved.id, false), other)).rejects.toThrow(/not found/i);
    await expect(as(zed, () => docs.file(ctx(zed, other), saved.id, 'pdf'), other)).rejects.toThrow(/not found/i);
    // In the recycle bin the link stops, and comes back with the record.
    await admin.query(`UPDATE invoices SET deleted_at = now() WHERE id = $1`, [id]);
    await expect(docs.publicPdf(on.link_token!)).rejects.toThrow(/not available/);
    await expect(as(ann, () => docs.list(ctx(ann), 'quote', id))).rejects.toThrow(/not found/i);
    await admin.query(`UPDATE invoices SET deleted_at = NULL WHERE id = $1`, [id]);
    expect((await docs.publicPdf(on.link_token!)).data.length).toBeGreaterThan(500);
    await as(ann, () => docs.setLink(ctx(ann), saved.id, false));
    await expect(docs.publicPdf(on.link_token!)).rejects.toThrow(/not available/);
    // Turned on again it is a different link.
    const second = await as(ann, () => docs.setLink(ctx(ann), saved.id, true));
    expect(second.link_token).not.toBe(on.link_token);
  });

  it('keeps a colleague\'s record out of reach, and bank accounts for people with the settings right', async () => {
    const annQuote = await make(ann, 'quote', '27');
    const rajQuote = await make(raj, 'quote', '27');
    await expect(preview(raj, 'quote', annQuote, 'builtin:quotation')).rejects.toThrow(/not found/i);
    await expect(as(raj, () => docs.save(ctx(raj), { record_type: 'quote', record_id: annQuote, template_key: 'builtin:quotation' }))).rejects.toThrow(/not found/i);
    await expect(as(raj, () => docs.list(ctx(raj), 'quote', annQuote))).rejects.toThrow(/not found/i);
    const mine = await as(raj, () => docs.save(ctx(raj), { record_type: 'quote', record_id: rajQuote, template_key: 'builtin:quotation' }));
    // Ann (owner) sees Raj's quote and his document.
    expect((await as(ann, () => docs.list(ctx(ann), 'quote', rajQuote))).documents.length).toBe(1);
    // Raj prints the bank account the template chose, but cannot read or change the list of accounts.
    await expect(as(raj, () => settings.company(ctx(raj)))).rejects.toThrow(/permission/);
    await expect(as(raj, () => settings.addAccount(ctx(raj), { label: 'Mine', account_number: '12345678' }))).rejects.toThrow(/permission/);
    await expect(as(raj, () => settings.createTemplate(ctx(raj), { name: 'x', record_type: 'quote', body: 'x', bank_mode: 'none' }))).rejects.toThrow(/permission/);
    await expect(as(raj, () => settings.setAsset(ctx(raj), 'stamp', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0, 0])))).rejects.toThrow(/permission/);
    expect(mine.id).toBeTruthy();
    // The database refuses too, whatever the API does.
    await expect(as(raj, () => db.query(`INSERT INTO company_bank_accounts (tenant_id, label) VALUES ($1, 'sneaky')`, [tenant], ctx(raj)))).rejects.toThrow(/row-level security/);
  });

  it('refuses files that are too big or not what they say, and keeps files inside their company', async () => {
    await expect(storage.put(ctx(ann), 'documents', 'application/pdf', Buffer.alloc(5 * 1024 * 1024 + 1))).rejects.toThrow(/5 MB/);
    await expect(as(ann, () => settings.setAsset(ctx(ann), 'stamp', Buffer.alloc(1024 * 1024 + 1, 0x89)))).rejects.toThrow(/1 MB/);
    await expect(as(ann, () => settings.setAsset(ctx(ann), 'stamp', Buffer.from('<svg onload=alert(1)>')))).rejects.toThrow(/PNG or JPEG/);
    await expect(as(ann, () => settings.setAsset(ctx(ann), 'banner', Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4, 5, 6])))).rejects.toThrow(/logo, stamp or signature/);
    const f = await storage.put(ctx(ann), 'documents', 'text/plain', Buffer.from('hello'));
    expect(f.key.startsWith(`${tenant}/documents/`)).toBe(true);
    expect((await storage.get(ctx(ann), f.id))?.data.toString()).toBe('hello');
    expect(await storage.get(ctx(zed, other), f.id)).toBeNull();
    await storage.delete(ctx(zed, other), f.id);
    expect(await storage.get(ctx(ann), f.id)).not.toBeNull();
    await expect(admin.query(`INSERT INTO stored_files (tenant_id, key, content_type, size_bytes, data) VALUES ($1, $2, 'x', 1, 'x')`, [tenant, `${other}/documents/x`])).rejects.toThrow(/check/);
    await storage.delete(ctx(ann), f.id);
    // Stamp and signature print only when the template says so.
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64');
    await as(ann, () => settings.setAsset(ctx(ann), 'stamp', png));
    await as(ann, () => settings.setSignatory(ctx(ann), 'Ann, Director'));
    const id = await make(ann, 'quote', '27');
    const withStamp = await make_tpl({ name: 'With stamp', record_type: 'quote', bank_mode: 'none', body: 'Hi\n{{signature_block}}', print_stamp: true, print_signature: true });
    const noStamp = await make_tpl({ name: 'Without stamp', record_type: 'quote', bank_mode: 'none', body: 'Hi\n{{signature_block}}', print_stamp: false, print_signature: false });
    expect((await preview(ann, 'quote', id, withStamp.id)).html).toContain('alt="Stamp"');
    expect((await preview(ann, 'quote', id, withStamp.id)).html).toContain('Ann, Director');
    expect((await preview(ann, 'quote', id, noStamp.id)).html).not.toContain('Stamp');
  });

  it('fills an uploaded DOCX template and keeps the file in its company', async () => {
    const zip = new JSZip();
    zip.file('word/document.xml', '<w:document xmlns:w="x"><w:body><w:p><w:r><w:t>Quote for {{client_</w:t></w:r><w:r><w:t>name}} total {{total}} by {{company_gstin}}</w:t></w:r></w:p></w:body></w:document>');
    const file = await zip.generateAsync({ type: 'nodebuffer' });
    const t = await make_tpl({ name: 'Own letter', record_type: 'quote', format: 'docx', bank_mode: 'none' });
    expect(await as(ann, () => settings.uploadDocx(ctx(ann), t.id, file))).toEqual({ fields: ['client_name', 'total', 'company_gstin'] });
    await expect(as(ann, () => settings.uploadDocx(ctx(ann), t.id, Buffer.from('nope')))).rejects.toThrow(/not a DOCX/);
    const id = await make(ann, 'quote', '27');
    const p = await preview(ann, 'quote', id, t.id);
    expect(p.fields!.map((f) => f.key)).toEqual(['client_name', 'total', 'company_gstin']);
    const saved = await as(ann, () => docs.save(ctx(ann), { record_type: 'quote', record_id: id, template_key: t.id, values: { client_name: 'Edited Client' } }));
    const out = await as(ann, () => docs.file(ctx(ann), saved.id, 'docx'));
    const xml = await JSZip.loadAsync(out.data).then((z) => z.files['word/document.xml'].async('string'));
    expect(xml.replace(/<[^>]+>/g, '')).toMatch(/^Quote for Edited Client total ₹[\d,.]+ by 27AAPFU0939F1ZV$/);
    expect(xml).toContain('27AAPFU0939F1ZV');
    await expect(as(zed, () => settings.templateDocx(ctx(zed, other), t.id), other)).rejects.toThrow(/No file uploaded|not found/i);
    // A template of one company is not another's.
    await expect(as(zed, () => docs.template(ctx(zed, other), t.id), other)).rejects.toThrow(/not found/i);
    expect((await as(zed, () => docs.templates(ctx(zed, other)), other)).templates.some((x) => x.key === t.id)).toBe(false);
  });
});

describe('PDF layout', () => {
  it('runs over to more pages when there are many lines, and still opens', async () => {
    const { renderPdf } = await import('../src/documents/render-pdf.js');
    const d = sample({
      lines: Array.from({ length: 90 }, (_, i) => ({ description: `Line number ${i + 1} with a rather long description that wraps onto a second line in the table`, hsn: '9983', quantity: 1, unit: null, rate: 100, gstRate: 18, amount: 100 })),
    });
    const pdf = await renderPdf('# Many\n[[items_table]]\n[[gst_summary]]\nEnd', d, {});
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect((pdf.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length).toBeGreaterThan(2);
  });
});
