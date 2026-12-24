import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { LeadsService } from '../src/leads/leads.service.js';
import { LeadStagesService } from '../src/leads/lead-stages.service.js';
import { DealsService } from '../src/deals/deals.service.js';
import JSZip from 'jszip';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { CustomFieldsService } from '../src/custom-fields/custom-fields.service.js';
import { ContactsService } from '../src/contacts/contacts.service.js';
import { CompaniesService } from '../src/contacts/companies.service.js';
import { InvoicesService } from '../src/invoices/invoices.service.js';
import { ExportsService } from '../src/exports/exports.service.js';
import { csvCell, moment } from '../src/exports/csv.js';
import { columnName, workbook } from '../src/exports/xlsx.js';
import { requestWho } from '../src/common/request-context.js';

/** The files behind the Export buttons (CRM-34), on the real database with row-level security and CRM roles on. */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

/** Reads a made workbook back the way a spreadsheet does: every cell by its place, with its value, its kind and its look. */
const LOOK = ['general', 'header', 'text', 'day', 'time', 'rupees', 'amount0', 'amount2', 'amount3'];
async function readBook(data: string | Buffer) {
  const zip = await JSZip.loadAsync(typeof data === 'string' ? Buffer.from(data, 'base64') : data);
  const xml = await zip.file('xl/worksheets/sheet1.xml')!.async('string');
  const plain = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  const cells = new Map<string, { v: string | number; look: string }>();
  for (const m of xml.matchAll(/<c r="([A-Z]+\d+)" s="(\d)"(?: t="inlineStr"><is><t xml:space="preserve">([\s\S]*?)<\/t><\/is>|><v>([^<]*)<\/v>)<\/c>/g)) {
    cells.set(m[1], { v: m[4] === undefined ? plain(m[3]) : Number(m[4]), look: LOOK[Number(m[2])] });
  }
  const header = new Map<string, string>();
  for (const [ref, c] of cells) if (/^[A-Z]+1$/.test(ref)) header.set(String(c.v), ref.replace(/\d+$/, ''));
  return { xml, cells, header, at: (column: string, row = 2) => cells.get(`${header.get(column)}${row}`), book: await zip.file('xl/workbook.xml')!.async('string'), files: Object.keys(zip.files) };
}
/** Excel's number for a day. */
const serial = (day: string) => Date.parse(`${day}T00:00:00Z`) / 86_400_000 + 25_569;

describe('An Excel workbook', () => {
  it('keeps text as text and drops only what a file cannot hold', async () => {
    const tricky = ['=1+1', '+919811100001', '007', 'a & b <c>', 'line one\r\nline two', 'bell\u0007 and \uD800 half', '_x0041_ stays', '😀 हिन्दी', 'x'.repeat(40_000)];
    const b = await readBook(await workbook('Text', ['Value'], tricky.map((t) => [t])));
    const got = tricky.map((_, i) => b.cells.get(`A${i + 2}`));
    expect(got.every((c) => c?.look === 'text')).toBe(true);
    expect(got.slice(0, 4).map((c) => c!.v)).toEqual(['=1+1', '+919811100001', '007', 'a & b <c>']);
    expect(got[4]!.v).toBe('line one\nline two');
    expect(got[5]!.v).toBe('bell and  half');
    expect(got[6]!.v).toBe('_x005F_x0041_ stays');
    expect(got[7]!.v).toBe('😀 हिन्दी');
    expect(String(got[8]!.v)).toHaveLength(32_767);
    // eslint-disable-next-line no-control-regex
    expect(b.xml).not.toMatch(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/);
  });

  it('writes numbers, days and amounts as values Excel can sort and add up', async () => {
    const b = await readBook(
      await workbook('Kinds', ['K'], [[12.5], [{ day: '2026-03-05' }], [{ day: '2026-03-04T19:00:00.000Z' }], [{ time: '2026-12-31T09:00:00.000Z' }], [{ amount: '16788000' }], [{ amount: 5000, currency: 'JPY', decimals: 0 }], [{ amount: 12345, currency: 'USD', decimals: 2 }], [{ amount: 12345, currency: 'KWD', decimals: 3 }], [{ day: '1850-01-01' }], [1e17], [{ amount: null }], [null], [''], [{ day: '' }]])
    );
    const at = (r: number) => b.cells.get(`A${r}`);
    expect(at(2)).toEqual({ v: 12.5, look: 'general' });
    expect(at(3)).toEqual({ v: serial('2026-03-05'), look: 'day' });
    expect(at(4)).toEqual({ v: serial('2026-03-05'), look: 'day' }); // half past midnight in India
    expect(at(5)!.look).toBe('time');
    expect(Number(at(5)!.v)).toBeCloseTo(serial('2026-12-31') + 14.5 / 24, 6);
    expect(at(6)).toEqual({ v: 167880, look: 'rupees' });
    expect(at(7)).toEqual({ v: 5000, look: 'amount0' });
    expect(at(8)).toEqual({ v: 123.45, look: 'amount2' });
    expect(at(9)).toEqual({ v: 12.345, look: 'amount3' });
    // Excel has no days before 1900 and loses digits after the fifteenth: those stay readable as text.
    expect(at(10)).toEqual({ v: '01 Jan 1850', look: 'text' });
    expect(at(11)!.look).toBe('text');
    for (const r of [12, 13, 14, 15]) expect(at(r)).toBeUndefined();
  });

  it('has a heading row that stays, filter buttons, and a sheet name Excel accepts', async () => {
    const b = await readBook(await workbook("'Site [visits]: 2026/27 and everything after it'", ['One', 'Two', 'Three'], [['a', 'b', 'c']]));
    expect(b.book).toContain('<sheet name="Site  visits   2026 27 and ever"');
    expect(b.xml).toContain('<autoFilter ref="A1:C2"/>');
    expect(b.xml).toContain('state="frozen"');
    expect((await readBook(await workbook('[]', ['One'], []))).book).toContain('name="Export"');
    expect([0, 25, 26, 51, 52, 701, 702].map(columnName)).toEqual(['A', 'Z', 'AA', 'AZ', 'BA', 'ZZ', 'AAA']);
  });
});

describe('Server-side export', () => {
  let admin: Pool;
  let db: DatabaseService;
  let exp: ExportsService, invoices: InvoicesService;
  let tenant: string, ann: string, mia: string, raj: string, sue: string;
  const stamp = Date.now();
  const as = <T>(userId: string, fn: () => Promise<T>) => requestWho.run({ tenantId: tenant, userId }, fn);
  const ctx = (userId: string) => ({ tenantId: tenant, userId });
  const file = (userId: string, kind: string, f: Record<string, unknown> = {}) => as(userId, () => exp.file(ctx(userId), kind, f)) as Promise<{ filename: string; csv: string; xlsx?: string; rows: number; matching: number; left_out: number; truncated: boolean }>;
  const person = async (first: string, owner: string, extra: { include?: boolean; custom?: object; title?: string } = {}) =>
    (await admin.query(`INSERT INTO contacts (tenant_id, first_name, last_name, owner_id, include_in_export, custom, title) VALUES ($1, $2, 'Export', $3, $4, $5, $6) RETURNING id`, [tenant, first, owner, extra.include ?? true, JSON.stringify(extra.custom ?? {}), extra.title ?? null])).rows[0].id as string;

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    await admin.query(`SELECT set_config('app.system', 'on', false)`);
    tenant = (await admin.query(`INSERT INTO tenants (name) VALUES ('Export A') RETURNING id`)).rows[0].id;
    [ann, mia, raj, sue] = (await admin.query(`INSERT INTO users (email, password_hash) VALUES ($1, 'x'), ($2, 'x'), ($3, 'x'), ($4, 'x') RETURNING id`, ['ann', 'mia', 'raj', 'sue'].map((n) => `${n}.exp${stamp}@example.com`))).rows.map((r) => r.id);
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $5, 'owner'), ($2, $5, 'member'), ($3, $5, 'member'), ($4, $5, 'member')`, [ann, mia, raj, sue, tenant]);
    const manager = (await admin.query(`SELECT id FROM crm_roles WHERE tenant_id = $1 AND name = 'Sales manager'`, [tenant])).rows[0].id;
    await admin.query(`INSERT INTO crm_role_members (tenant_id, role_id, user_id) VALUES ($1, $2, $3)`, [tenant, manager, mia]);
    db = new DatabaseService();
    await db.onModuleInit();
    const cf = new CustomFieldsService(db);
    invoices = new InvoicesService(db, cf);
    const leads = new LeadsService(db, { assignLead: vi.fn().mockResolvedValue({}), assignUnowned: vi.fn() } as any, { notify: vi.fn() } as any, new LeadStagesService(db), cf);
    exp = new ExportsService(db, cf, leads, new DealsService(db, { notify: vi.fn() } as any, cf), new ContactsService(db, cf), new CompaniesService(db, cf), invoices);
  });
  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id = $1', [tenant]);
    await admin.query('DELETE FROM users WHERE id IN ($1, $2, $3, $4)', [ann, mia, raj, sue]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('needs the export right, however the file is asked for', async () => {
    await person('Rights', raj);
    await expect(file(raj, 'contacts')).rejects.toThrow(/permission to export/);
    await expect(file(raj, 'quotes')).rejects.toThrow(/permission to export/);
    await expect(file(mia, 'vehicles')).rejects.toThrow(/kind must be/);
    expect((await file(mia, 'contacts')).csv).toContain('Rights');
  });

  it('exports what the list shows: the person\'s reach, filters, and records marked not to be exported', async () => {
    const employee = (await admin.query(`SELECT id FROM crm_roles WHERE tenant_id = $1 AND name = 'Employee'`, [tenant])).rows[0].id;
    await admin.query(`INSERT INTO crm_role_permissions (role_id, tenant_id, entity, action, level) VALUES ($1, $2, 'contact', 'export', 'all') ON CONFLICT (role_id, entity, action) DO UPDATE SET level = 'all'`, [employee, tenant]);
    await person('Mine', raj, { title: 'Buyer' });
    await person('Hers', sue, { title: 'Buyer' });
    await person('Secret', raj, { include: false });
    const mine = await file(raj, 'contacts');
    expect(mine.csv).toContain('Mine');
    expect(mine.csv).not.toContain('Hers');
    expect(mine).toMatchObject({ left_out: 1, truncated: false });
    expect(mine.csv).not.toContain('Secret');
    const filtered = await file(mia, 'contacts', { search: 'Hers' });
    expect(filtered.rows).toBe(1);
    expect(filtered.filename).toMatch(/^contacts-\d{4}-\d{2}-\d{2}\.csv$/);
  });

  it('adds only the custom fields the person may see, with readable values', async () => {
    await admin.query(
      `INSERT INTO custom_fields (tenant_id, entity, code, label, type, options, config, visible_to, position)
       VALUES ($1, 'contact', 'cf_aaaaaaaa01', 'Tier', 'list', $2, '{}', NULL, 1), ($1, 'contact', 'cf_aaaaaaaa02', 'Margin', 'text', '[]', '{}', $3, 2)`,
      [tenant, JSON.stringify([{ code: 'o_1', label: 'Gold' }]), [mia]]
    );
    await person('Fielded', raj, { custom: { cf_aaaaaaaa01: 'o_1', cf_aaaaaaaa02: 'secret-margin' } });
    const forRaj = await file(mia, 'contacts', { search: 'Fielded' });
    expect(forRaj.csv.split('\r\n')[0]).toContain('Tier');
    expect(forRaj.csv).toContain('Gold');
    expect(forRaj.csv).toContain('Margin');
    expect(forRaj.csv).toContain('secret-margin');
    const other = await file(ann, 'contacts', { search: 'Fielded' });
    expect(other.csv).not.toContain('Margin');
    expect(other.csv).not.toContain('secret-margin');
  });

  it('writes invoices in rupees and keeps cells from running as formulas', async () => {
    const inv = await as(mia, () => invoices.createInvoice(tenant, { invoice_type: 'invoice' } as any, mia));
    await admin.query(`UPDATE invoices SET bill_to_name = '=HYPERLINK("http://evil")', total_in_paise = 123456, invoice_date = '2026-03-05' WHERE id = $1`, [inv.id]);
    const f = await file(mia, 'invoices');
    expect(f.csv).toContain('1234.56');
    expect(f.csv).toContain('05 Mar 2026');
    expect(f.csv).toContain(`"'=HYPERLINK(""http://evil"")"`);
    expect(csvCell('+91 98765 43210')).toBe('+91 98765 43210');
    expect(csvCell('-12.50')).toBe('-12.50');
    expect(csvCell('@cmd')).toBe("'@cmd");
    expect((await file(mia, 'quotes')).csv).not.toContain('1234.56');
  });

  it('exports leads and deals with stage names, rupees and the owner', async () => {
    await admin.query(`INSERT INTO leads (tenant_id, name, phone, source, status, owner_id, expected_value) VALUES ($1, 'Asha Rao', '+919811100001', 'Web', 'new', $2, 16788000)`, [tenant, mia]);
    const l = await file(mia, 'leads', { search: 'Asha' });
    expect(l.rows).toBe(1);
    const row = l.csv.split('\r\n')[1];
    expect(row).toContain('Asha Rao');
    expect(row).toContain('167880.00');
    expect(row).not.toContain(',new,');
    await expect(file(raj, 'leads')).rejects.toThrow(/permission to export/);
    const pipeline = (await admin.query(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales', true) RETURNING id`, [tenant])).rows[0].id;
    const stage = (await admin.query(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'Talking', 1, 30, '[]') RETURNING id`, [pipeline])).rows[0].id;
    const pipe = { pipeline, stage, name: 'Talking' };
    await admin.query(`INSERT INTO deals (tenant_id, name, pipeline_id, stage_id, value, owner_id) VALUES ($1, 'Steel order', $2, $3, 16788000, $4)`, [tenant, pipe.pipeline, pipe.stage, mia]);
    const d = await file(mia, 'deals');
    expect(d.csv).toContain(`Steel order,,,${pipe.name},167880.00`);

    // The same lists as Excel files: amounts and percentages as numbers, phone numbers as text, days as days.
    const lx = await file(mia, 'leads', { search: 'Asha', format: 'xlsx' });
    expect(lx.filename).toMatch(/^leads-\d{4}-\d{2}-\d{2}\.xlsx$/);
    expect(lx).toMatchObject({ rows: 1, matching: 1, left_out: 0, truncated: false });
    expect('csv' in lx).toBe(false);
    const lead = await readBook(lx.xlsx!);
    expect(lead.at('Expected value')).toEqual({ v: 167880, look: 'rupees' });
    expect(lead.at('Phone')).toEqual({ v: '+919811100001', look: 'text' });
    expect(lead.at('Created')!.look).toBe('day');
    const deal = await readBook((await file(mia, 'deals', { format: 'xlsx' })).xlsx!);
    expect(deal.at('Win %')!.look).toBe('general');
    expect(deal.at('Status')!.v).toBe('Open');
  });

  it('writes a currency other than the rupee in its own units, in both kinds of file', async () => {
    const at = (await admin.query(`SELECT p.id AS pipeline, s.id AS stage FROM pipelines p JOIN pipeline_stages s ON s.pipeline_id = p.id WHERE p.tenant_id = $1 LIMIT 1`, [tenant])).rows[0];
    await admin.query(`INSERT INTO crm_currencies (tenant_id, code, name, symbol, decimals) VALUES ($1, 'KWD', 'Kuwaiti dinar', 'KD', 3) ON CONFLICT DO NOTHING`, [tenant]);
    await admin.query(`INSERT INTO deals (tenant_id, name, pipeline_id, stage_id, value, owner_id, currency) VALUES ($1, 'Dinar order', $2, $3, 1234567, $4, 'KWD')`, [tenant, at.pipeline, at.stage, mia]);
    const b = await readBook((await file(mia, 'deals', { search: 'Dinar', format: 'xlsx' })).xlsx!);
    expect(b.at('Value in currency')).toEqual({ v: 1234.567, look: 'amount3' });
    expect(b.at('Currency')!.v).toBe('KWD');
    expect((await file(mia, 'deals', { search: 'Dinar' })).csv).toContain('KWD,1234.567');
  });

  it('lists every phone number and email, the first one in its own column', async () => {
    const points = (...v: string[]) => JSON.stringify(v.map((value) => ({ value, type: 'work' })));
    const id = await person('Many', raj);
    await admin.query(`UPDATE contacts SET phone = '9811100001', phones = $2, email = 'one@example.com', emails = $3 WHERE id = $1`, [id, points('9811100001', '98111 00002', '9811100003'), points('one@example.com', 'two@example.com')]);
    const b = await readBook((await file(mia, 'contacts', { search: 'Many', format: 'xlsx' })).xlsx!);
    expect(b.at('Other phones')!.v).toBe('+919811100002; +919811100003');
    expect(b.at('Other emails')!.v).toBe('two@example.com');
  });

  it('writes a date-and-time field with its time, as India sees it, and reads it back on import', async () => {
    await admin.query(`INSERT INTO custom_fields (tenant_id, entity, code, label, type, options, config, position) VALUES ($1, 'contact', 'cf_aaaaaaaa03', 'Visit at', 'datetime', '[]', '{}', 3)`, [tenant]);
    await person('Timed', raj, { custom: { cf_aaaaaaaa03: '2026-12-31T09:00:00.000Z' } });
    expect((await file(mia, 'contacts', { search: 'Timed' })).csv).toContain('31 Dec 2026 14:30');
    expect(moment('nonsense')).toBe('');
    const b = await readBook((await file(mia, 'contacts', { search: 'Timed', format: 'xlsx' })).xlsx!);
    expect(b.at('Visit at')!.look).toBe('time');
  });

  it('makes only the two kinds of file, asks the same right for both, and gives quotes their own columns', async () => {
    await expect(file(mia, 'contacts', { format: 'pdf' })).rejects.toThrow(/xlsx or csv/);
    await expect(file(raj, 'quotes', { format: 'xlsx' })).rejects.toThrow(/permission to export/);
    const q = await readBook((await file(mia, 'quotes', { format: 'xlsx' })).xlsx!);
    expect([...q.header.keys()]).toContain('Valid until');
    expect([...q.header.keys()]).not.toContain('Payment');
    const i = await readBook((await file(mia, 'invoices', { format: 'xlsx' })).xlsx!);
    expect([...i.header.keys()]).toEqual(expect.arrayContaining(['Due date', 'Paid (₹)', 'Payment']));
    expect(i.at('Total (₹)')).toEqual({ v: 1234.56, look: 'rupees' });
    expect(i.at('Customer')).toEqual({ v: '=HYPERLINK("http://evil")', look: 'text' });
  });
});
