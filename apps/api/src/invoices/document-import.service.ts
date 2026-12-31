import { BadRequestException, HttpException, Injectable } from '@nestjs/common';
import { crmLevel, requireCan, withCompanyWide } from '../common/access.js';
import { amountCell, cachedReads, cell, cut, dayCell, ownerFinder, sheetRows } from '../common/sheet.js';
import { same, sheetClients } from '../common/sheet-clients.js';
import { pickSeller, sellerFinder } from '../common/sellers.js';
import { CustomFieldsService, requiredLabels } from '../custom-fields/custom-fields.service.js';
import { DatabaseService } from '../database/database.service.js';
import { InvoicesService } from './invoices.service.js';

type Ctx = { tenantId: string; userId: string };
type Kind = 'quote' | 'invoice';
/** Each document is numbered and totalled one by one, so one sheet brings a limited number of them. */
export const MAX_DOCUMENTS = 500;

/**
 * Adds quotes or invoices from a sheet (CRM-34, CRM-39), after Bitrix24's import of estimates and invoices. One row is one item: rows with the
 * same number are one document. Every document is a draft with the company's own next number, so the invoice series has no gaps and no
 * strangers in it (CRM-11); the number it had in the sheet is kept with it. A document with a wrong row is left out whole and named.
 */
@Injectable()
export class DocumentImportService {
  private cf: CustomFieldsService;
  constructor(private db: DatabaseService, private invoices: InvoicesService, cf?: CustomFieldsService) {
    this.cf = cf ?? new CustomFieldsService(db);
  }

  async importRows(ctx: Ctx, body: { kind?: unknown; rows?: unknown; create_clients?: unknown; skip_existing?: unknown; own_company_id?: unknown }) {
    const kind = body?.kind as Kind;
    if (kind !== 'quote' && kind !== 'invoice') throw new BadRequestException('Choose quotes or invoices');
    await requireCan(this.db, ctx, kind, 'import', `You do not have permission to import ${kind}s`);
    await requireCan(this.db, ctx, kind, 'add');
    const rows = sheetRows(body);
    const create = body?.create_clients !== false;
    const mayAdd = { contact: (await crmLevel(this.db, ctx, 'contact', 'add')) !== 'none', company: (await crmLevel(this.db, ctx, 'company', 'add')) !== 'none' };

    // Rows with one number belong together, wherever they are in the sheet; a row without a number is a document of its own.
    const groups = new Map<string, { row: number; r: Record<string, unknown> }[]>();
    for (const [i, r] of rows.entries()) {
      const number = same(cell(r?.number));
      const key = number || `row ${i}\0`;
      const g = groups.get(key);
      if (g) g.push({ row: i + 2, r });
      else groups.set(key, [{ row: i + 2, r }]);
    }
    if (groups.size > MAX_DOCUMENTS) throw new BadRequestException(`Import at most ${MAX_DOCUMENTS} ${kind}s at a time; this file has ${groups.size.toLocaleString('en-IN')}`);

    return this.db.transaction(async (client) => {
      const needs = { contact: requiredLabels(await this.cf.defs(ctx.tenantId, 'contact', client), {}, null, ctx.userId), company: requiredLabels(await this.cf.defs(ctx.tenantId, 'company', client), {}, null, ctx.userId) };
      const defs = await this.cf.defs(ctx.tenantId, kind, client);
      const q = cachedReads(client);
      const findOwner = await ownerFinder(client);
      const findSeller = await sellerFinder(client);
      // Checked once for the whole file, so a wrong choice is not said on every row.
      if (body?.own_company_id !== undefined) await pickSeller(client, body.own_company_id);
      const clients = await sheetClients(client, rows);
      const products = new Map((await client.query(`SELECT id, lower(name) AS name FROM products WHERE is_active ORDER BY created_at DESC`)).rows.map((p) => [p.name as string, p.id as string]));
      // The whole company is looked at: a colleague's document with this number is here too.
      const here = new Set(body?.skip_existing === false ? [] : (await withCompanyWide(client, () => client.query(
        `SELECT lower(import_number) AS n FROM invoices WHERE invoice_type = $1 AND lower(import_number) = ANY($2::text[])`, [kind, [...groups.keys()].filter((k) => !k.endsWith('\0'))]
      ))).rows.map((r) => r.n as string));

      const errors: { row: number; message: string }[] = [];
      const skipped: { row: number; name: string }[] = [];
      let created = 0, contacts = 0, companies = 0;
      for (const [key, group] of groups) {
        const first = group[0];
        const number = cut(cell(first.r?.number).replace(/\s+/g, ' '), 60) || null;
        if (number && here.has(key)) {
          skipped.push({ row: first.row, name: number });
          continue;
        }
        let row = first.row;
        let wrote = false;
        await client.query('SAVEPOINT document_import');
        try {
          /** What is said once for the document may stand on any of its rows, and only one thing may be said. */
          const once = (field: string, what: string): string => {
            const said = group.map((g) => ({ row: g.row, v: cell(g.r?.[field]) })).filter((x) => x.v);
            const other = said.find((x) => same(x.v) !== same(said[0].v));
            if (other) {
              row = other.row;
              throw new BadRequestException(`${what} is not the same on every row of ${number}`);
            }
            return said[0]?.v ?? '';
          };
          const who = Object.fromEntries((['contact', 'phone', 'email', 'company', 'gstin'] as const).map((f) => [f, once(f, f === 'gstin' ? 'GSTIN' : f[0].toUpperCase() + f.slice(1))]));
          if (!Object.values(who).some(Boolean)) throw new BadRequestException('Add a Contact, a Company, a phone, an email or a GSTIN: this has no customer');
          const date = dayCell(once('date', 'Date'), 'Date');
          const last = dayCell(once('due_date', kind === 'quote' ? 'Valid until' : 'Due date'), kind === 'quote' ? 'Valid until' : 'Due date');
          const owner = once('owner', 'Owner');
          const owner_id = owner ? findOwner(owner) : ctx.userId;
          const seller = once('seller', 'My company');
          const notes = cut(once('notes', 'Notes'), 2000);
          const found = clients.find(who, { create, mayAdd, needs });
          // A document goes to the person at their own company; one beside it would be left out of the bill without a word.
          if (found.contact_id && found.company_id !== found.contact_company_id) throw new BadRequestException('This contact is not linked to this company here. Link them first, or leave one of the two out');

          const line_items = group.map((g) => {
            row = g.row;
            const name = cut(cell(g.r?.item), 255);
            if (!name) throw new BadRequestException('Item is empty');
            const price = amountCell(g.r?.price, 'Rate');
            const amount = (v: unknown, what: string) => {
              const t = cell(v).replace(/[,%\s]/g, '');
              if (t && !/^\d+(\.\d+)?$/.test(t)) throw new BadRequestException(`${what}: “${cell(v).slice(0, 40)}” is not a number`);
              return t ? Number(t) : undefined;
            };
            const product_id = products.get(name.toLowerCase());
            if (price === null && !product_id) throw new BadRequestException('Rate is empty');
            const hsn = cell(g.r?.hsn).replace(/\s/g, '');
            if (hsn && !/^\d{4,8}$/.test(hsn)) throw new BadRequestException('HSN/SAC must be 4 to 8 digits');
            return {
              product_id, description: name, quantity: amount(g.r?.quantity, 'Quantity') ?? 1, unit_price_in_paise: price ?? undefined, gst_rate: amount(g.r?.gst, 'GST %'),
              hsn_sac_code: hsn || undefined, unit: cut(cell(g.r?.unit), 20) || undefined,
            };
          });
          row = first.row;
          const { custom } = await this.cf.clean(ctx, kind, (first.r?.custom ?? {}) as Record<string, unknown>, { lenient: true, enforce: true, q, defs });

          found.keep();
          const made = await clients.write(client, ctx, [{ contact_id: found.contact_id, company_id: found.company_id }]);
          wrote = true;
          const id = await this.invoices.insertInvoice(client, ctx.tenantId, {
            invoice_type: kind, contact_id: found.contact_id ?? undefined, company_id: found.contact_id ? undefined : (found.company_id ?? undefined),
            invoice_date: date ?? undefined, due_date: last ?? (kind === 'quote' ? undefined : null), notes: notes || undefined, owner_id, custom, line_items,
            own_company_id: seller ? findSeller(seller) : (body?.own_company_id as string | null | undefined),
          }, ctx.userId);
          // An owner whose documents the person does not see: the number is written company-wide, like the document itself.
          if (number) await withCompanyWide(client, () => client.query(`UPDATE invoices SET import_number = $2 WHERE id = $1`, [id, number]));
          await client.query('RELEASE SAVEPOINT document_import');
          created += 1;
          contacts += made.contacts;
          companies += made.companies;
        } catch (err) {
          await client.query('ROLLBACK TO SAVEPOINT document_import');
          if (!(err instanceof HttpException)) throw err;
          if (wrote) clients.undo();
          errors.push({ row, message: err.message });
        }
      }
      errors.sort((a, b) => a.row - b.row);
      const parts = [contacts && `${contacts} new ${contacts === 1 ? 'contact' : 'contacts'}`, companies && `${companies} new ${companies === 1 ? 'company' : 'companies'}`].filter(Boolean);
      return { created, contacts_created: contacts, companies_created: companies, skipped, errors, ...(parts.length ? { note: `Added ${parts.join(' and ')} for them.` } : {}) };
    }, ctx);
  }
}
