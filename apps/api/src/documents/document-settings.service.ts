import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { requireRight } from '../common/access.js';
import { DatabaseService } from '../database/database.service.js';
import { cleanBody, cleanLine } from '../email-templates/merge.js';
import { BUILTIN } from './builtin-templates.js';
import { recordKind } from './documents.service.js';
import { docxFields, openDocx } from './docx-fill.js';
import { imageType } from './raw-body.js';
import { FileStorage } from './storage.js';

type Ctx = { tenantId: string; userId: string };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MAX_TEMPLATES = 100;
export const MAX_BANK_ACCOUNTS = 10;
export const MAX_IMAGE_BYTES = 1024 * 1024;
const ASSETS = { logo: 'logo_file_id', stamp: 'stamp_file_id', signature: 'signature_file_id' } as const;
type AssetKind = keyof typeof ASSETS;
const WHAT = 'change document templates, bank accounts, the stamp or the signature';

function id(v: unknown, what: string): string {
  if (typeof v !== 'string' || !UUID.test(v)) throw new BadRequestException(`${what} must be an id`);
  return v;
}
const text = (v: unknown, max: number) => {
  const t = typeof v === 'string' ? cleanLine(v) : '';
  return t ? t.slice(0, max) : null;
};
const flag = (v: unknown, dflt: boolean) => (typeof v === 'boolean' ? v : dflt);

/** Settings for documents (CRM-40): templates, the company's bank accounts, logo, stamp and signature. All need the "CRM settings" right. */
@Injectable()
export class DocumentSettingsService {
  constructor(private db: DatabaseService, private storage: FileStorage) {}

  // ---------- templates ----------

  async listTemplates(ctx: Ctx) {
    await requireRight(this.db, ctx, 'crm_settings', WHAT);
    const r = await this.db.query(
      `SELECT t.*, COALESCE(u.full_name, u.email) AS author_name FROM document_templates t LEFT JOIN tenant_members() u ON u.id = t.created_by ORDER BY t.sort, lower(t.name)`,
      [],
      ctx
    );
    const builtins = BUILTIN.map((b) => ({ key: b.key, name: b.name, record_type: b.recordType, body: b.body, bank_mode: b.bankMode, print_company: b.printCompany, print_logo: b.printLogo, print_stamp: b.printStamp, print_signature: b.printSignature, print_qr: b.printQr }));
    return { templates: r.rows.map(({ docx_file_id, ...t }) => ({ ...t, has_docx: !!docx_file_id })), builtins, max_templates: MAX_TEMPLATES };
  }

  private async chosen(ctx: Ctx, given: unknown, kept: string[] | undefined, find: string, what: string): Promise<string[]> {
    if (given === undefined) return kept ?? [];
    if (!Array.isArray(given) || given.some((x) => typeof x !== 'string' || !UUID.test(x))) throw new BadRequestException(`The ${what} must be ids`);
    const ids = [...new Set(given as string[])];
    if ((await this.db.query(find, [ids], ctx)).rows.length !== ids.length) throw new BadRequestException(`One of those ${what} does not exist`);
    return ids;
  }

  private async clean(ctx: Ctx, b: Record<string, unknown>, existing?: Record<string, any>) {
    const name = b.name === undefined && existing ? existing.name : text(b.name, 100);
    if (!name) throw new BadRequestException('Give the template a name');
    const recordType = existing ? existing.record_type : recordKind(b.record_type);
    const format = existing ? existing.format : b.format === 'docx' ? 'docx' : 'text';
    let body = existing?.body ?? '';
    if (format === 'text' && (b.body !== undefined || !existing)) {
      body = typeof b.body === 'string' ? cleanBody(b.body) : '';
      if (!body) throw new BadRequestException('Write the text of the template');
      if (body.length > 20000) throw new BadRequestException('Keep the template under 20,000 characters');
    }
    const bankMode = b.bank_mode === undefined && existing ? existing.bank_mode : b.bank_mode;
    if (!['none', 'default', 'all', 'chosen'].includes(bankMode as string)) throw new BadRequestException('Choose which bank accounts to print');
    let ids: string[] = existing?.bank_account_ids ?? [];
    if (b.bank_account_ids !== undefined) {
      if (!Array.isArray(b.bank_account_ids) || b.bank_account_ids.some((x) => typeof x !== 'string' || !UUID.test(x))) throw new BadRequestException('Bank accounts must be ids');
      ids = [...new Set(b.bank_account_ids as string[])];
    }
    if (bankMode === 'chosen') {
      if (!ids.length) throw new BadRequestException('Choose at least one bank account');
      const have = (await this.db.query(`SELECT id FROM company_bank_accounts WHERE id = ANY($1::uuid[])`, [ids], ctx)).rows.length;
      if (have !== ids.length) throw new BadRequestException('One of those bank accounts does not exist');
    }
    const sort = b.sort === undefined ? (existing?.sort ?? 500) : b.sort;
    if (!Number.isInteger(sort) || (sort as number) < 0 || (sort as number) > 100000) throw new BadRequestException('The sort order is a whole number from 0 to 100000');
    let pipelines: string[] = existing?.pipeline_ids ?? [];
    if (b.pipeline_ids !== undefined) {
      if (!Array.isArray(b.pipeline_ids) || b.pipeline_ids.some((x) => typeof x !== 'string' || !UUID.test(x))) throw new BadRequestException('Pipelines must be ids');
      pipelines = [...new Set(b.pipeline_ids as string[])];
      if ((await this.db.query(`SELECT id FROM pipelines WHERE id = ANY($1::uuid[])`, [pipelines], ctx)).rows.length !== pipelines.length) throw new BadRequestException('One of those pipelines does not exist');
    }
    const itemKind = b.item_kind === undefined ? (existing?.item_kind ?? 'all') : b.item_kind;
    if (!['all', 'goods', 'service'].includes(itemKind as string)) throw new BadRequestException('item_kind must be all, goods or service');
    if (recordType === 'invoice' && itemKind !== 'all') throw new BadRequestException('An invoice template lists everything the invoice bills');
    // Who may use it (CRM-40): empty lists mean everyone.
    const people = await this.chosen(ctx, b.user_ids, existing?.user_ids, 'SELECT id FROM tenant_members() WHERE id = ANY($1::uuid[])', 'people');
    const departments = await this.chosen(ctx, b.department_ids, existing?.department_ids, 'SELECT id FROM departments WHERE id = ANY($1::uuid[])', 'departments');
    return {
      itemKind,
      people,
      departments,
      active: flag(b.is_active, existing?.is_active ?? true),
      sort: sort as number,
      pipelines: recordType === 'deal' ? pipelines : [],
      name,
      recordType,
      format,
      body,
      printCompany: flag(b.print_company, existing?.print_company ?? true),
      printLogo: flag(b.print_logo, existing?.print_logo ?? true),
      bankMode,
      ids: bankMode === 'chosen' ? ids : [],
      printStamp: flag(b.print_stamp, existing?.print_stamp ?? true),
      printSignature: flag(b.print_signature, existing?.print_signature ?? true),
      printQr: recordType === 'invoice' ? flag(b.print_qr, existing?.print_qr ?? false) : false,
    };
  }

  async createTemplate(ctx: Ctx, b: Record<string, unknown>) {
    await requireRight(this.db, ctx, 'crm_settings', WHAT);
    const c = await this.clean(ctx, b ?? {});
    if ((await this.db.query(`SELECT count(*)::int AS n FROM document_templates`, [], ctx)).rows[0].n >= MAX_TEMPLATES) throw new BadRequestException(`You can have up to ${MAX_TEMPLATES} templates`);
    try {
      const r = await this.db.query(
        `INSERT INTO document_templates (tenant_id, name, record_type, format, body, print_company, print_logo, bank_mode, bank_account_ids, print_stamp, print_signature, print_qr, created_by, is_active, sort, pipeline_ids, user_ids, department_ids, item_kind)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19) RETURNING id`,
        [ctx.tenantId, c.name, c.recordType, c.format, c.body, c.printCompany, c.printLogo, c.bankMode, c.ids, c.printStamp, c.printSignature, c.printQr, ctx.userId, c.active, c.sort, c.pipelines, c.people, c.departments, c.itemKind],
        ctx
      );
      return { id: r.rows[0].id as string };
    } catch (err) {
      throw this.dupe(err);
    }
  }

  async updateTemplate(ctx: Ctx, tid: unknown, b: Record<string, unknown>) {
    await requireRight(this.db, ctx, 'crm_settings', WHAT);
    const idv = id(tid, 'id');
    const cur = (await this.db.query(`SELECT * FROM document_templates WHERE id = $1`, [idv], ctx)).rows[0];
    if (!cur) throw new NotFoundException('Template not found');
    const c = await this.clean(ctx, b ?? {}, cur);
    try {
      await this.db.query(
        `UPDATE document_templates SET name = $2, body = $3, print_company = $4, print_logo = $5, bank_mode = $6, bank_account_ids = $7, print_stamp = $8, print_signature = $9, print_qr = $10, is_active = $11, sort = $12, pipeline_ids = $13, user_ids = $14, department_ids = $15, item_kind = $16, updated_at = now() WHERE id = $1`,
        [idv, c.name, c.body, c.printCompany, c.printLogo, c.bankMode, c.ids, c.printStamp, c.printSignature, c.printQr, c.active, c.sort, c.pipelines, c.people, c.departments, c.itemKind],
        ctx
      );
    } catch (err) {
      throw this.dupe(err);
    }
    return { id: idv };
  }

  async deleteTemplate(ctx: Ctx, tid: unknown) {
    await requireRight(this.db, ctx, 'crm_settings', WHAT);
    const idv = id(tid, 'id');
    const r = await this.db.query(`DELETE FROM document_templates WHERE id = $1 RETURNING docx_file_id`, [idv], ctx);
    if (!r.rows[0]) throw new NotFoundException('Template not found');
    if (r.rows[0].docx_file_id) await this.storage.delete(ctx, r.rows[0].docx_file_id);
    return { deleted: true };
  }

  /** Saves an uploaded DOCX against a template and says which merge fields it uses. */
  async uploadDocx(ctx: Ctx, tid: unknown, data: Buffer) {
    await requireRight(this.db, ctx, 'crm_settings', WHAT);
    const idv = id(tid, 'id');
    const cur = (await this.db.query(`SELECT format, docx_file_id FROM document_templates WHERE id = $1`, [idv], ctx)).rows[0];
    if (!cur) throw new NotFoundException('Template not found');
    if (cur.format !== 'docx') throw new BadRequestException('This template is written as text, not as a DOCX file');
    let fields: string[];
    try {
      await openDocx(data);
      fields = await docxFields(data);
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : 'That is not a DOCX file');
    }
    const file = await this.storage.put(ctx, 'templates', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', data);
    await this.db.query(`UPDATE document_templates SET docx_file_id = $2, updated_at = now() WHERE id = $1`, [idv, file.id], ctx);
    if (cur.docx_file_id) await this.storage.delete(ctx, cur.docx_file_id);
    return { fields };
  }

  async templateDocx(ctx: Ctx, tid: unknown) {
    await requireRight(this.db, ctx, 'crm_settings', WHAT);
    const r = (await this.db.query(`SELECT name, docx_file_id FROM document_templates WHERE id = $1`, [id(tid, 'id')], ctx)).rows[0];
    const f = r?.docx_file_id ? await this.storage.get(ctx, r.docx_file_id) : null;
    if (!f) throw new NotFoundException('No file uploaded yet');
    return { data: f.data, contentType: f.contentType, filename: `${String(r.name).replace(/[^\p{L}\p{N}._ -]+/gu, '').trim() || 'template'}.docx` };
  }

  private dupe(err: unknown) {
    if ((err as { code?: string })?.code === '23505') return new ConflictException('A template with this name already exists for this kind of record');
    return err;
  }

  // ---------- bank accounts, logo, stamp and signature ----------

  /** One of our further companies (CRM-11), or null for the main one, which has its files in company_document_assets. */
  private async own(ctx: Ctx, v: unknown): Promise<string | null> {
    if (v === undefined || v === null || v === '') return null;
    const idv = id(v, 'own_company_id');
    if (!(await this.db.query(`SELECT 1 FROM own_companies WHERE id = $1`, [idv], ctx)).rows[0]) throw new NotFoundException('Company not found');
    return idv;
  }

  /** Its logo, stamp, signature and signatory. */
  private async files(ctx: Ctx, own: string | null): Promise<Record<string, string | null> | undefined> {
    const cols = 'logo_file_id, stamp_file_id, signature_file_id, signatory';
    return (own ? await this.db.query(`SELECT ${cols} FROM own_companies WHERE id = $1`, [own], ctx) : await this.db.query(`SELECT ${cols} FROM company_document_assets`, [], ctx)).rows[0];
  }

  private async setFile(ctx: Ctx, own: string | null, col: string, value: string | null) {
    if (own) await this.db.query(`UPDATE own_companies SET ${col} = $2, updated_at = now() WHERE id = $1`, [own, value], ctx);
    else await this.db.query(`INSERT INTO company_document_assets (tenant_id, ${col}) VALUES ($1, $2) ON CONFLICT (tenant_id) DO UPDATE SET ${col} = EXCLUDED.${col}, updated_at = now()`, [ctx.tenantId, value], ctx);
  }

  /** Every company's accounts, for a template that names the ones it prints. */
  async allAccounts(ctx: Ctx) {
    await requireRight(this.db, ctx, 'crm_settings', WHAT);
    const r = await this.db.query(
      `SELECT b.id, b.label, b.bank_name, b.account_number, b.is_default, b.own_company_id, o.name AS company_name FROM company_bank_accounts b LEFT JOIN own_companies o ON o.id = b.own_company_id
        ORDER BY (b.own_company_id IS NOT NULL), lower(o.name), b.is_default DESC, b.created_at, b.id`, [], ctx);
    return { accounts: r.rows };
  }

  async company(ctx: Ctx, ownIn?: unknown) {
    await requireRight(this.db, ctx, 'crm_settings', WHAT);
    const own = await this.own(ctx, ownIn);
    const [accounts, a] = await Promise.all([
      this.db.query(`SELECT id, label, account_name, bank_name, account_number, ifsc, branch, upi_id, is_default FROM company_bank_accounts WHERE own_company_id IS NOT DISTINCT FROM $1::uuid ORDER BY is_default DESC, created_at, id`, [own], ctx),
      this.files(ctx, own),
    ]);
    return {
      accounts: accounts.rows,
      max_accounts: MAX_BANK_ACCOUNTS,
      assets: { logo: !!a?.logo_file_id, stamp: !!a?.stamp_file_id, signature: !!a?.signature_file_id },
      signatory: a?.signatory ?? null,
    };
  }

  private account(b: Record<string, unknown>) {
    const label = text(b.label, 80);
    if (!label) throw new BadRequestException('Give the account a short name, like "HDFC current account"');
    const ifsc = text(b.ifsc, 11)?.toUpperCase().replace(/\s+/g, '') ?? null;
    if (ifsc && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifsc)) throw new BadRequestException('IFSC must be 11 characters, like HDFC0001234');
    const number = text(b.account_number, 40)?.replace(/\s+/g, '') ?? null;
    if (number && !/^[A-Za-z0-9-]{4,40}$/.test(number)) throw new BadRequestException('The account number may hold letters, digits and dashes only');
    const upi = text(b.upi_id, 100);
    if (upi && !/^[\w.-]{2,}@[A-Za-z][\w.-]*$/.test(upi)) throw new BadRequestException('UPI ID must look like name@bank');
    return { label, accountName: text(b.account_name, 120), bankName: text(b.bank_name, 120), number, ifsc, branch: text(b.branch, 120), upi };
  }

  async addAccount(ctx: Ctx, b: Record<string, unknown>) {
    await requireRight(this.db, ctx, 'crm_settings', WHAT);
    const a = this.account(b ?? {});
    const own = await this.own(ctx, b?.own_company_id);
    return this.db.transaction(async (client) => {
      const n = (await client.query(`SELECT count(*)::int AS n FROM company_bank_accounts WHERE own_company_id IS NOT DISTINCT FROM $1::uuid`, [own])).rows[0].n as number;
      if (n >= MAX_BANK_ACCOUNTS) throw new BadRequestException(`You can have up to ${MAX_BANK_ACCOUNTS} bank accounts${own ? ' for each company' : ''}`);
      const makeDefault = n === 0 || b?.is_default === true;
      if (makeDefault) await client.query(`UPDATE company_bank_accounts SET is_default = false WHERE is_default AND own_company_id IS NOT DISTINCT FROM $1::uuid`, [own]);
      const r = await client.query(
        `INSERT INTO company_bank_accounts (tenant_id, label, account_name, bank_name, account_number, ifsc, branch, upi_id, is_default, own_company_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
        [ctx.tenantId, a.label, a.accountName, a.bankName, a.number, a.ifsc, a.branch, a.upi, makeDefault, own]
      );
      return { id: r.rows[0].id as string };
    }, ctx);
  }

  async updateAccount(ctx: Ctx, aid: unknown, b: Record<string, unknown>) {
    await requireRight(this.db, ctx, 'crm_settings', WHAT);
    const idv = id(aid, 'id');
    const a = this.account(b ?? {});
    await this.db.transaction(async (client) => {
      const cur = (await client.query(`SELECT own_company_id FROM company_bank_accounts WHERE id = $1 FOR UPDATE`, [idv])).rows[0];
      if (!cur) throw new NotFoundException('Bank account not found');
      if (b?.is_default === true) await client.query(`UPDATE company_bank_accounts SET is_default = false WHERE is_default AND id <> $1 AND own_company_id IS NOT DISTINCT FROM $2::uuid`, [idv, cur.own_company_id]);
      await client.query(
        `UPDATE company_bank_accounts SET label = $2, account_name = $3, bank_name = $4, account_number = $5, ifsc = $6, branch = $7, upi_id = $8,
                is_default = CASE WHEN $9::boolean THEN true ELSE is_default END, updated_at = now() WHERE id = $1`,
        [idv, a.label, a.accountName, a.bankName, a.number, a.ifsc, a.branch, a.upi, b?.is_default === true]
      );
    }, ctx);
    return { id: idv };
  }

  async deleteAccount(ctx: Ctx, aid: unknown) {
    await requireRight(this.db, ctx, 'crm_settings', WHAT);
    const idv = id(aid, 'id');
    await this.db.transaction(async (client) => {
      const r = await client.query(`DELETE FROM company_bank_accounts WHERE id = $1 RETURNING is_default, own_company_id`, [idv]);
      if (!r.rows[0]) throw new NotFoundException('Bank account not found');
      // A template that chose it no longer lists it.
      await client.query(`UPDATE document_templates SET bank_account_ids = array_remove(bank_account_ids, $1::uuid), bank_mode = CASE WHEN bank_mode = 'chosen' AND cardinality(array_remove(bank_account_ids, $1::uuid)) = 0 THEN 'default' ELSE bank_mode END WHERE $1::uuid = ANY(bank_account_ids)`, [idv]);
      if (r.rows[0].is_default) await client.query(`UPDATE company_bank_accounts SET is_default = true WHERE id = (SELECT id FROM company_bank_accounts WHERE own_company_id IS NOT DISTINCT FROM $1::uuid ORDER BY created_at, id LIMIT 1)`, [r.rows[0].own_company_id]);
    }, ctx);
    return { deleted: true };
  }

  private kind(v: unknown): AssetKind {
    if (typeof v !== 'string' || !(v in ASSETS)) throw new BadRequestException('Choose logo, stamp or signature');
    return v as AssetKind;
  }

  async setAsset(ctx: Ctx, kindIn: unknown, data: Buffer, ownIn?: unknown) {
    await requireRight(this.db, ctx, 'crm_settings', WHAT);
    const kind = this.kind(kindIn);
    if (data.length > MAX_IMAGE_BYTES) throw new BadRequestException('Keep the picture under 1 MB');
    const type = imageType(data);
    if (!type) throw new BadRequestException('Use a PNG or JPEG picture');
    const col = ASSETS[kind];
    const own = await this.own(ctx, ownIn);
    const old = (await this.files(ctx, own))?.[col];
    const file = await this.storage.put(ctx, kind, type, data);
    await this.setFile(ctx, own, col, file.id);
    if (old) await this.storage.delete(ctx, old);
    return { ok: true };
  }

  async clearAsset(ctx: Ctx, kindIn: unknown, ownIn?: unknown) {
    await requireRight(this.db, ctx, 'crm_settings', WHAT);
    const col = ASSETS[this.kind(kindIn)];
    const own = await this.own(ctx, ownIn);
    const old = (await this.files(ctx, own))?.[col];
    if (old) await this.setFile(ctx, own, col, null);
    if (old) await this.storage.delete(ctx, old);
    return { ok: true };
  }

  async asset(ctx: Ctx, kindIn: unknown, ownIn?: unknown) {
    await requireRight(this.db, ctx, 'crm_settings', WHAT);
    const col = ASSETS[this.kind(kindIn)];
    const f = (await this.files(ctx, await this.own(ctx, ownIn)))?.[col];
    const file = f ? await this.storage.get(ctx, f) : null;
    if (!file) throw new NotFoundException('Nothing uploaded yet');
    return { data: file.data, contentType: file.contentType };
  }

  async setSignatory(ctx: Ctx, v: unknown, ownIn?: unknown) {
    await requireRight(this.db, ctx, 'crm_settings', WHAT);
    const s = text(v, 120);
    await this.setFile(ctx, await this.own(ctx, ownIn), 'signatory', s);
    return { signatory: s };
  }
}

