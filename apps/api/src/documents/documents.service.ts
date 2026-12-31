import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import type { PoolClient } from 'pg';
import QRCode from 'qrcode';
import { canEditSql, requireCan, type Entity } from '../common/access.js';
import { pickSeller, readSeller } from '../common/sellers.js';
import { cleanSetId, withDetailSet, type DetailSet } from '../common/detail-sets.js';
import { GST_STATES } from '../common/gst.js';
import { DatabaseService } from '../database/database.service.js';
import { cleanBody, cleanLine, dayText, istDay, mergeBody } from '../email-templates/merge.js';
import { BUILTIN, builtinFor, type Template } from './builtin-templates.js';
import { dealDocumentLines, dealTotals } from './deal-lines.js';
import { fillDocx, docxFields } from './docx-fill.js';
import { FIELD_LIST, documentValues, type DocBank, type DocData, type DocImages } from './model.js';
import { renderDocx } from './render-docx.js';
import { renderHtml } from './render-html.js';
import { renderPdf } from './render-pdf.js';
import { FileStorage } from './storage.js';

type Ctx = { tenantId: string; userId: string };
export const RECORD_KINDS = ['deal', 'quote', 'invoice'] as const;
export type RecordKind = (typeof RECORD_KINDS)[number];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOKEN = /^[A-Za-z0-9_-]{32,64}$/;
export const MAX_CONTENT = 40000;
const ENTITY: Record<RecordKind, Entity> = { deal: 'deal', quote: 'quote', invoice: 'invoice' };
const TITLE: Record<RecordKind, string> = { deal: 'Proposal', quote: 'Quotation', invoice: 'Tax invoice' };
const DEFAULT_KEY: Record<RecordKind, string> = { deal: 'builtin:proposal', quote: 'builtin:quotation', invoice: 'builtin:tax_invoice' };

export function recordKind(v: unknown): RecordKind {
  if (typeof v !== 'string' || !(RECORD_KINDS as readonly string[]).includes(v)) throw new BadRequestException(`record_type must be one of: ${RECORD_KINDS.join(', ')}`);
  return v as RecordKind;
}
/** A document's name as a file name, without its ending: letters of every script with their vowel signs, digits, dots, dashes and underscores. */
const fileBase = (name: unknown) => String(name).replace(/[^\p{L}\p{M}\p{N}._ -]+/gu, '').trim().replace(/\s+/g, '_').slice(0, 80) || 'document';
function uuid(v: unknown, what: string): string {
  if (typeof v !== 'string' || !UUID.test(v)) throw new BadRequestException(`${what} must be an id`);
  return v;
}

/** A template row as the generator uses it. */
export function rowToTemplate(r: Record<string, any>): Template {
  return {
    key: r.id,
    name: r.name,
    recordType: r.record_type,
    format: r.format,
    body: r.body,
    builtin: false,
    docxFileId: r.docx_file_id ?? null,
    title: TITLE[r.record_type as RecordKind],
    printCompany: r.print_company,
    printLogo: r.print_logo,
    bankMode: r.bank_mode,
    bankAccountIds: r.bank_account_ids ?? [],
    printStamp: r.print_stamp,
    printSignature: r.print_signature,
    printQr: r.print_qr,
    active: r.is_active,
    pipelineIds: r.pipeline_ids ?? [],
    itemKind: r.item_kind ?? 'all',
    userIds: r.user_ids ?? [],
    departmentIds: r.department_ids ?? [],
  };
}

/** Documents made from templates on deals, quotes and invoices (CRM-40): preview, save, list, files and the public link. */
@Injectable()
export class DocumentsService {
  constructor(private db: DatabaseService, private storage: FileStorage) {}

  // ---------- templates ----------

  async templates(ctx: Ctx, recordType?: unknown, recordId?: unknown) {
    const kind = recordType === undefined || recordType === '' ? null : recordKind(recordType);
    const rows = await this.db.query(`SELECT * FROM document_templates WHERE ($1::text IS NULL OR record_type = $1) ORDER BY sort, lower(name)`, [kind], ctx);
    // Switched-off templates are not offered, nor, on a deal, those kept to other pipelines.
    const pipeline = kind === 'deal' && typeof recordId === 'string' && UUID.test(recordId) ? await this.pipelineOf(ctx, recordId) : null;
    const mine = await this.who(ctx);
    const offered = rows.rows.filter((r) => r.is_active && mine(r) && (!pipeline || !r.pipeline_ids.length || r.pipeline_ids.includes(pipeline)));
    const all = [...(kind ? builtinFor(kind) : BUILTIN), ...offered.map(rowToTemplate)];
    return { templates: all.map((t) => ({ key: t.key, name: t.name, record_type: t.recordType, format: t.format, builtin: t.builtin })), fields: FIELD_LIST };
  }

  async template(ctx: Ctx, key: unknown): Promise<Template> {
    if (typeof key !== 'string') throw new BadRequestException('Choose a template');
    const b = BUILTIN.find((t) => t.key === key);
    if (b) return b;
    if (!UUID.test(key)) throw new NotFoundException('Template not found');
    const r = await this.db.query(`SELECT * FROM document_templates WHERE id = $1`, [key], ctx);
    if (!r.rows[0]) throw new NotFoundException('Template not found');
    if (!r.rows[0].is_active) throw new BadRequestException('This template is switched off');
    if (!(await this.who(ctx))(r.rows[0])) throw new ForbiddenException('This template is kept to other people or departments');
    return rowToTemplate(r.rows[0]);
  }

  /**
   * Which templates this person may use: one kept to people or departments is for them, and for the departments under
   * those. The owner and admins use any.
   */
  private async who(ctx: Ctx): Promise<(t: { user_ids?: string[]; department_ids?: string[] }) => boolean> {
    const r = await this.db.query(
      `WITH RECURSIVE up AS (
         SELECT d.id, d.parent_id, 1 AS n FROM department_members m JOIN departments d ON d.id = m.department_id WHERE m.user_id = $1
         UNION ALL SELECT d.id, d.parent_id, up.n + 1 FROM up JOIN departments d ON d.id = up.parent_id WHERE up.n < 50)
       SELECT (SELECT role FROM memberships WHERE user_id = $1 AND tenant_id = $2) AS role, ARRAY(SELECT id::text FROM up) AS departments`,
      [ctx.userId, ctx.tenantId],
      ctx
    );
    const { role, departments } = r.rows[0] as { role: string; departments: string[] };
    return (t) =>
      ['owner', 'admin'].includes(role) ||
      (!t.user_ids?.length && !t.department_ids?.length) ||
      !!t.user_ids?.includes(ctx.userId!) ||
      !!t.department_ids?.some((d) => departments.includes(d));
  }

  private async pipelineOf(ctx: Ctx, dealId: string): Promise<string | null> {
    return (await this.db.query(`SELECT pipeline_id FROM deals WHERE id = $1`, [dealId], ctx)).rows[0]?.pipeline_id ?? null;
  }

  /** A template kept to some pipelines makes documents only on their deals. */
  private async assertPipeline(ctx: Ctx, tpl: Template, kind: RecordKind, id: string) {
    if (kind !== 'deal' || !tpl.pipelineIds?.length) return;
    const pipeline = await this.pipelineOf(ctx, id);
    if (pipeline && !tpl.pipelineIds.includes(pipeline)) throw new BadRequestException('This template is not for deals of this pipeline');
  }

  // ---------- reading the record ----------

  private async images(ctx: Ctx, tpl: Template, assets: Record<string, any> | undefined, upi: string | null): Promise<DocImages> {
    const get = async (id: string | null | undefined) => (id ? (await this.storage.get(ctx, id))?.data : undefined);
    const img: DocImages = {};
    if (tpl.printCompany && tpl.printLogo) img.logo = await get(assets?.logo_file_id);
    if (tpl.printStamp) img.stamp = await get(assets?.stamp_file_id);
    if (tpl.printSignature) img.signature = await get(assets?.signature_file_id);
    if (upi) img.qr = await QRCode.toBuffer(upi, { type: 'png', margin: 1, width: 240, errorCorrectionLevel: 'M' });
    return img;
  }

  /** Reads the record as the person (row security applies: a record they cannot see is "not found") and the company's details. */
  private async load(client: PoolClient, ctx: Ctx, kind: RecordKind, id: string, tpl: Template, sellerId?: unknown, setId?: unknown) {
    // A quote or invoice prints the company that issued it. On a deal's document the person chooses, else it is the default seller (CRM-11).
    const issued = kind === 'deal' ? undefined : (await client.query(`SELECT own_company_id AS id FROM invoices WHERE id = $1 AND invoice_type = $2`, [id, kind])).rows[0];
    if (kind !== 'deal' && !issued) throw new NotFoundException(`${kind === 'quote' ? 'Quote' : 'Invoice'} not found`);
    const seller = issued ? await readSeller(client, issued.id) : await pickSeller(client, sellerId);
    // Its own logo, stamp, signature and bank accounts, or none: never another company's.
    const assets = (seller.id
      ? await client.query(`SELECT logo_file_id, stamp_file_id, signature_file_id, signatory FROM own_companies WHERE id = $1`, [seller.id])
      : await client.query(`SELECT logo_file_id, stamp_file_id, signature_file_id, signatory FROM company_document_assets WHERE tenant_id = $1`, [ctx.tenantId])).rows[0];
    const accounts = (await client.query(`SELECT id, label, account_name, bank_name, account_number, ifsc, branch, upi_id, is_default FROM company_bank_accounts WHERE own_company_id IS NOT DISTINCT FROM $1::uuid ORDER BY is_default DESC, created_at, id`, [seller.id])).rows;
    const people = (await client.query(`SELECT id, full_name, email FROM tenant_members()`)).rows;
    const person = (pid: string | null) => people.find((p) => p.id === pid);

    let record: Record<string, any>;
    let billTo: DocData['billTo'];
    let lines: DocData['lines'];
    let totals: DocData['totals'];
    let place: string | null = null;
    let dealTitle: string | null = null;
    let date: string | null;
    let due: string | null;
    let number: string | null = null;
    let notes: string | null = null;
    let terms: string | null = null;
    let paid = 0;
    /** The client's sets of details to choose from on a deal's document, and the one used. */
    let bill: { set: string | null; sets: { id: string | null; name: string; gstin: string | null }[] } | undefined;
    const only = tpl.itemKind ?? 'all';
    if (kind === 'deal') {
      const d = (await client.query(`SELECT * FROM deals WHERE id = $1`, [id])).rows[0];
      if (!d) throw new NotFoundException('Deal not found');
      record = d;
      const contact = d.contact_id
        ? (await client.query(`SELECT first_name, last_name, email, phone_normalized, billing_address, state_code, company_id, detail_sets, details->>'gstin' AS gstin, crm_details_text(detail_template_id, details, false) AS details FROM contacts WHERE id = $1`, [d.contact_id])).rows[0]
        : null;
      const companyId = d.company_id ?? contact?.company_id ?? null;
      const company = companyId ? (await client.query(`SELECT name, gstin, billing_address, state_code, detail_sets, crm_details_text(detail_template_id, details, false) AS details FROM companies WHERE id = $1`, [companyId])).rows[0] : null;
      const personName = contact ? [contact.first_name, contact.last_name].filter(Boolean).join(' ') : null;
      const own = company?.state_code ?? (company ? null : contact?.gstin?.slice(0, 2)) ?? contact?.state_code ?? null;
      // A deal's document has the chosen details of the client, else their default; a quote or invoice the ones chosen on it (CRM-08).
      const all = ((company ?? contact)?.detail_sets ?? []) as DetailSet[];
      const billed = await withDetailSet(client, {
        name: company ? (personName ? `${company.name} (${personName})` : company.name) : personName,
        address: contact?.billing_address ?? company?.billing_address ?? null,
        gstin: (company ? company.gstin : contact?.gstin) ?? null,
        details: (company ? company.details : contact?.details) ?? null,
        phone: contact?.phone_normalized ?? null,
        email: contact?.email ?? null,
        state: own,
      }, all, cleanSetId(setId), !company);
      billTo = billed;
      bill = { set: billed.set, sets: all.length ? [{ id: null, name: 'Main details', gstin: (company ? company.gstin : contact?.gstin) ?? null }, ...all.map((s) => ({ id: s.id, name: s.name, gstin: s.gstin }))] : [] };
      const state = billTo.state;
      place = state;
      lines = await dealDocumentLines(client, id, only);
      totals = dealTotals(lines, state, seller.state);
      dealTitle = d.name;
      date = istDay(new Date());
      due = dayText(d.expected_close_date);
      terms = seller.invoice_terms;
    } else {
      const i = (await client.query(`SELECT * FROM invoices WHERE id = $1 AND invoice_type = $2`, [id, kind])).rows[0];
      if (!i) throw new NotFoundException(`${kind === 'quote' ? 'Quote' : 'Invoice'} not found`);
      record = i;
      billTo = { name: i.bill_to_name, address: i.bill_to_address, gstin: i.bill_to_gstin, details: i.bill_to_details, phone: i.bill_to_phone, email: i.bill_to_email, state: i.place_of_supply };
      place = i.place_of_supply ? GST_STATES[i.place_of_supply] ?? null : null;
      const items = (await client.query(`SELECT description, quantity, unit_price_in_paise, gst_rate, line_total_in_paise, hsn_sac_code, unit FROM invoice_line_items WHERE invoice_id = $1 AND ($2 = 'all' OR crm_line_kind(product_id, hsn_sac_code) = $2) ORDER BY position, created_at`, [id, only])).rows;
      lines = items.map((l) => ({ description: l.description, hsn: l.hsn_sac_code, quantity: Number(l.quantity), unit: l.unit, rate: Number(l.unit_price_in_paise), gstRate: Number(l.gst_rate), amount: Number(l.line_total_in_paise) }));
      // The record's own stored totals, to the paisa: nothing is recomputed here.
      totals = { subtotal: Number(i.subtotal_in_paise), cgst: Number(i.cgst_amount_in_paise), sgst: Number(i.sgst_amount_in_paise), igst: Number(i.igst_amount_in_paise), tax: Number(i.total_tax_in_paise), total: Number(i.total_in_paise) };
      // A quote printed for its goods or its services alone adds up only what it lists, with the tax split the quote has.
      if (only !== 'all') totals = dealTotals(lines, 'here', totals.igst > 0 ? 'there' : 'here');
      number = i.invoice_number;
      date = dayText(i.invoice_date);
      due = dayText(i.due_date);
      notes = i.notes;
      terms = i.terms_conditions;
      paid = Number(i.paid_amount_in_paise);
      if (i.deal_id) dealTitle = (await client.query(`SELECT name FROM deals WHERE id = $1`, [i.deal_id])).rows[0]?.name ?? null;
    }

    if (only !== 'all' && !lines.length) throw new BadRequestException(`This template prints only ${only === 'goods' ? 'goods' : 'services'}, and this ${kind} has none`);

    // Which bank accounts print: the template chooses.
    let chosen = accounts;
    if (tpl.bankMode === 'none') chosen = [];
    else if (tpl.bankMode === 'default') chosen = accounts.slice(0, 1);
    else if (tpl.bankMode === 'chosen') {
      chosen = accounts.filter((a) => tpl.bankAccountIds.includes(a.id));
      // The template's accounts are other companies' of ours: this one's default account is printed.
      if (!chosen.length) chosen = accounts.slice(0, 1);
    }
    const banks: DocBank[] = chosen.map((a) => ({ label: a.label, accountName: a.account_name, bankName: a.bank_name, accountNumber: a.account_number, ifsc: a.ifsc, branch: a.branch, upiId: a.upi_id }));

    // The UPI QR code is for an invoice still owing money, when the template asks and an UPI ID is known.
    let upiLink: string | null = null;
    const due_ = totals.total - paid;
    if (kind === 'invoice' && tpl.printQr && due_ > 0) {
      const pa = banks.find((b) => b.upiId)?.upiId ?? seller.upi_id;
      if (pa) upiLink = `upi://pay?${new URLSearchParams({ pa, pn: seller.name, am: (due_ / 100).toFixed(2), cu: 'INR', tn: `Invoice ${number}` }).toString()}`;
    }

    const data: DocData = {
      kind,
      title: tpl.title,
      number,
      date,
      dueDate: due,
      seller: { name: seller.name, address: seller.address, gstin: seller.gstin, phone: seller.phone, email: seller.email, website: seller.website, state: seller.state, pan: seller.pan, stateName: seller.state ? GST_STATES[seller.state] ?? null : null },
      printCompany: tpl.printCompany,
      billTo,
      placeOfSupply: place,
      lines,
      totals,
      banks,
      upiLink,
      dealTitle,
      notes,
      terms,
      owner: { name: person(record.owner_id)?.full_name ?? null, email: person(record.owner_id)?.email ?? null },
      me: { name: person(ctx.userId)?.full_name ?? null, email: person(ctx.userId)?.email ?? null },
      signatory: tpl.printSignature ? assets?.signatory ?? null : null,
    };
    return { data, assets, upiLink, sellerId: seller.id, bill };
  }

  private flags(data: DocData, images: DocImages, tpl: Template) {
    return { stamp: !!images.stamp, signature: !!images.signature || (tpl.printSignature && !!data.signatory), qr: !!images.qr };
  }

  /** The standard text of a record's kind: what a DOCX template's PDF is laid out from. */
  private standardBody(kind: RecordKind) {
    return BUILTIN.find((t) => t.key === DEFAULT_KEY[kind])!.body;
  }

  private async canEdit(client: PoolClient, kind: RecordKind, id: string): Promise<boolean | null> {
    const r =
      kind === 'deal'
        ? await client.query(`SELECT ${canEditSql('deals', 'd')} AS ok FROM deals d WHERE d.id = $1`, [id])
        : await client.query(`SELECT ${canEditSql('invoices', 'i')} AS ok FROM invoices i WHERE i.id = $1 AND i.invoice_type = $2`, [id, kind]);
    return r.rows[0] ? r.rows[0].ok === true : null;
  }

  // ---------- preview ----------

  /**
   * Fills a template from a record. With `content` (the person's edited text) it only draws that text again. Producing a document
   * needs the right to read the record; a record the person cannot see is "not found".
   */
  async preview(ctx: Ctx, body: Record<string, unknown>) {
    const kind = recordKind(body.record_type);
    const id = uuid(body.record_id, 'record_id');
    await requireCan(this.db, ctx, ENTITY[kind], 'read');
    const tpl = await this.template(ctx, body.template_key);
    if (tpl.recordType !== kind) throw new BadRequestException(`That template is for ${tpl.recordType === 'quote' ? 'quotes' : `${tpl.recordType}s`}`);
    await this.assertPipeline(ctx, tpl, kind, id);
    return this.db.transaction(async (client) => {
      const { data, assets, upiLink, sellerId, bill } = await this.load(client, ctx, kind, id, tpl, body.own_company_id, body.detail_set_id);
      const images = await this.images(ctx, tpl, assets, upiLink);
      const values = documentValues(data, this.flags(data, images, tpl), istDay(new Date()));
      let fields: { key: string; value: string }[] | undefined;
      let content: string;
      if (tpl.format === 'docx') {
        const file = tpl.docxFileId ? await this.storage.get(ctx, tpl.docxFileId) : null;
        if (!file) throw new BadRequestException('This template has no DOCX file. Upload one in Settings.');
        fields = (await docxFields(file.data)).map((key) => ({ key, value: values[key] ?? '' }));
        content = mergeBody(this.standardBody(kind), values, MAX_CONTENT).text;
      } else {
        content = typeof body.content === 'string' ? cleanBody(body.content).slice(0, MAX_CONTENT) : mergeBody(tpl.body, values, MAX_CONTENT).text;
      }
      const canSave = await this.canEdit(client, kind, id);
      return {
        template: { key: tpl.key, name: tpl.name, format: tpl.format },
        name: `${tpl.name} ${data.number ?? data.dealTitle ?? ''}`.trim().slice(0, 160),
        content,
        html: renderHtml(content, data, images),
        fields,
        can_save: canSave === true,
        totals: data.totals,
        own_company_id: sellerId,
        bill_sets: bill?.sets ?? [],
        detail_set_id: bill?.set ?? null,
      };
    }, ctx);
  }

  // ---------- save ----------

  async save(ctx: Ctx, body: Record<string, unknown>) {
    const kind = recordKind(body.record_type);
    const id = uuid(body.record_id, 'record_id');
    await requireCan(this.db, ctx, ENTITY[kind], 'read');
    const tpl = await this.template(ctx, body.template_key);
    if (tpl.recordType !== kind) throw new BadRequestException('That template is not for this kind of record');
    await this.assertPipeline(ctx, tpl, kind, id);
    const created: string[] = [];
    try {
      const doc = await this.db.transaction(async (client) => {
        const ok = await this.canEdit(client, kind, id);
        if (ok === null) throw new NotFoundException('Record not found');
        if (!ok) throw new ForbiddenException('You can see this record but your role does not let you change it, so you cannot save a document on it.');
        const { data, assets, upiLink, sellerId } = await this.load(client, ctx, kind, id, tpl, body.own_company_id, body.detail_set_id);
        const images = await this.images(ctx, tpl, assets, upiLink);
        const values = documentValues(data, this.flags(data, images, tpl), istDay(new Date()));
        let content: string;
        let docx: Buffer;
        if (tpl.format === 'docx') {
          const file = tpl.docxFileId ? await this.storage.get(ctx, tpl.docxFileId) : null;
          if (!file) throw new BadRequestException('This template has no DOCX file. Upload one in Settings.');
          const edits: Record<string, string> = {};
          if (body.values && typeof body.values === 'object') {
            for (const [k, v] of Object.entries(body.values as Record<string, unknown>)) if (typeof v === 'string') edits[k.toLowerCase()] = cleanBody(v).slice(0, 5000);
          }
          content = mergeBody(this.standardBody(kind), values, MAX_CONTENT).text;
          docx = await fillDocx(file.data, { ...values, ...edits });
        } else {
          content = typeof body.content === 'string' ? cleanBody(body.content).slice(0, MAX_CONTENT) : mergeBody(tpl.body, values, MAX_CONTENT).text;
          if (!content.trim()) throw new BadRequestException('The document is empty');
          docx = await renderDocx(content, data, images);
        }
        const pdf = await renderPdf(content, data, images);
        const name = cleanLine(typeof body.name === 'string' ? body.name : '').slice(0, 160) || `${tpl.name} ${data.number ?? data.dealTitle ?? ''}`.trim().slice(0, 160);
        const pdfFile = await this.storage.put(ctx, 'documents', 'application/pdf', pdf);
        created.push(pdfFile.id);
        const docxFile = await this.storage.put(ctx, 'documents', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', docx);
        created.push(docxFile.id);
        const snapshot = { ...data, banks: data.banks.map((b) => ({ label: b.label })), upiLink: undefined };
        const r = await client.query(
          `INSERT INTO documents (tenant_id, deal_id, invoice_id, name, template_key, template_name, content, snapshot, pdf_file_id, docx_file_id, created_by, own_company_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
          [ctx.tenantId, kind === 'deal' ? id : null, kind === 'deal' ? null : id, name, tpl.key.slice(0, 60), tpl.name, content, JSON.stringify(snapshot), pdfFile.id, docxFile.id, ctx.userId, sellerId]
        );
        await this.timeline(client, ctx, kind, id, `Document '${name}' saved`);
        return r.rows[0].id as string;
      }, ctx);
      return { id: doc };
    } catch (err) {
      for (const f of created) await this.storage.delete(ctx, f).catch(() => {});
      throw err;
    }
  }

  /** A line on the record's timeline: quotes and invoices in their history, deals in their activities. */
  private async timeline(client: PoolClient, ctx: Ctx, kind: RecordKind, id: string, text: string) {
    if (kind === 'deal') {
      await client.query(`INSERT INTO deal_activities (tenant_id, deal_id, activity_type, user_id, body) VALUES ($1, $2, 'activity', $3, $4)`, [ctx.tenantId, id, ctx.userId, text]);
    } else {
      await client.query(`INSERT INTO crm_history (tenant_id, invoice_id, kind, body, user_id) VALUES ($1, $2, 'activity', $3, $4)`, [ctx.tenantId, id, text.slice(0, 5000), ctx.userId]);
    }
  }

  // ---------- list, files, link, delete ----------

  async list(ctx: Ctx, recordType: unknown, recordId: unknown) {
    const kind = recordKind(recordType);
    const id = uuid(recordId, 'record_id');
    return this.db.transaction(async (client) => {
      const ok = await this.canEdit(client, kind, id);
      if (ok === null) throw new NotFoundException('Record not found');
      const col = kind === 'deal' ? 'deal_id' : 'invoice_id';
      const r = await client.query(
        `SELECT d.id, d.name, d.template_name, d.created_at, d.public_token, COALESCE(u.full_name, u.email) AS user_name
           FROM documents d LEFT JOIN tenant_members() u ON u.id = d.created_by
          WHERE d.${col} = $1 ORDER BY d.created_at DESC, d.id DESC LIMIT 200`,
        [id]
      );
      return { documents: r.rows.map(({ public_token, ...d }) => ({ ...d, link_token: public_token ?? null })), can_edit: ok };
    }, ctx);
  }

  async file(ctx: Ctx, docId: unknown, format: unknown) {
    const id = uuid(docId, 'id');
    const f = format === 'docx' ? 'docx' : 'pdf';
    const d = (await this.db.query(`SELECT name, pdf_file_id, docx_file_id FROM documents WHERE id = $1`, [id], ctx)).rows[0];
    if (!d) throw new NotFoundException('Document not found');
    const file = await this.storage.get(ctx, f === 'docx' ? d.docx_file_id : d.pdf_file_id);
    if (!file) throw new NotFoundException('The file is not available');
    return { data: file.data, contentType: file.contentType, filename: `${fileBase(d.name)}.${f}` };
  }

  private async parentOf(client: PoolClient, docId: string): Promise<{ kind: RecordKind; id: string; name: string }> {
    const d = (await client.query(`SELECT d.name, d.deal_id, d.invoice_id, i.invoice_type FROM documents d LEFT JOIN invoices i ON i.id = d.invoice_id WHERE d.id = $1 FOR UPDATE OF d`, [docId])).rows[0];
    if (!d) throw new NotFoundException('Document not found');
    const kind: RecordKind = d.deal_id ? 'deal' : d.invoice_type;
    const parent = (d.deal_id ?? d.invoice_id) as string;
    const ok = await this.canEdit(client, kind, parent);
    if (!ok) throw new ForbiddenException('You can see this document but your role does not let you change it.');
    return { kind, id: parent, name: d.name };
  }

  /** Turns the public link on (a new random token the first time) or off (the old link stops working for good). */
  async setLink(ctx: Ctx, docId: unknown, enabled: unknown) {
    const id = uuid(docId, 'id');
    return this.db.transaction(async (client) => {
      await this.parentOf(client, id);
      const token = randomBytes(24).toString('base64url');
      const r = await client.query(`UPDATE documents SET public_token = CASE WHEN $2::boolean THEN COALESCE(public_token, $3) ELSE NULL END WHERE id = $1 RETURNING public_token`, [id, enabled === true, token]);
      return { link_token: (r.rows[0].public_token as string | null) ?? null };
    }, ctx);
  }

  async remove(ctx: Ctx, docId: unknown) {
    const id = uuid(docId, 'id');
    await this.db.transaction(async (client) => {
      const p = await this.parentOf(client, id);
      await client.query(`DELETE FROM documents WHERE id = $1`, [id]);
      await this.timeline(client, ctx, p.kind, p.id, `Document '${p.name}' deleted`);
    }, ctx);
    return { deleted: true };
  }

  /** The client opened the link: the "Track entity view" trigger (CRM-45). It never stops the document being shown. */
  private async viewed(token: string) {
    await this.db.queryNoContext(`SELECT crm_automation_document_viewed($1)`, [token]).catch(() => undefined);
  }

  /**
   * What the page of a shared document shows around the PDF: its name, and the company's name and logo. Nothing about the customer, the record
   * or a person. No sign-in: the token is the only key, and a wrong, turned-off or purged one is "not found". Opening the page is the view.
   */
  async publicPage(token: string) {
    const d = TOKEN.test(token) ? (await this.db.queryNoContext(`SELECT out_name, out_company, out_has_logo FROM public_document_page($1)`, [token])).rows[0] : null;
    if (!d) throw new NotFoundException('This document is not available');
    await this.viewed(token);
    return { name: d.out_name as string, company: d.out_company as string, has_logo: d.out_has_logo as boolean };
  }

  async publicLogo(token: string) {
    const l = TOKEN.test(token) ? (await this.db.queryNoContext(`SELECT out_content_type, out_data FROM public_document_logo($1)`, [token])).rows[0] : null;
    if (!l) throw new NotFoundException('There is no logo');
    return { data: l.out_data as Buffer, contentType: l.out_content_type as string };
  }

  /** The PDF behind a public link, on the same terms as its page. Asked for by that page, it is part of a visit that is counted already. */
  async publicPdf(token: string, fromPage = false) {
    if (!TOKEN.test(token)) throw new NotFoundException('This document is not available');
    const r = await this.db.queryNoContext(`SELECT out_name, out_content_type, out_data FROM public_document_file($1)`, [token]);
    const d = r.rows[0];
    if (!d) throw new NotFoundException('This document is not available');
    if (!fromPage) await this.viewed(token);
    return { data: d.out_data as Buffer, contentType: d.out_content_type as string, filename: `${fileBase(d.out_name)}.pdf` };
  }
}
