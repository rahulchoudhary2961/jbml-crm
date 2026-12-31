import { BadRequestException, HttpException, Injectable } from '@nestjs/common';
import { requireCan, withCompanyWide } from '../common/access.js';
import { GST_STATES } from '../common/gst.js';
import { cachedReads, cell, cut, listCell, ownerFinder, sheetRows } from '../common/sheet.js';
import { CustomFieldsService } from '../custom-fields/custom-fields.service.js';
import { readTemplates, sheetDetails } from '../crm-lists/detail-templates.service.js';
import { DatabaseService } from '../database/database.service.js';
import { sheetSets } from '../common/detail-sets.js';
import { cleanCompany } from './companies.service.js';

type Ctx = { tenantId: string; userId: string };

const STATE_BY_NAME = new Map(Object.entries(GST_STATES).map(([code, name]) => [name.toLowerCase(), code]));

/**
 * Adds companies from a sheet (CRM-08, CRM-34), as contacts and leads are: each row is checked like the form, one that breaks a rule is
 * named with the reason, and the rest go in. A company that is here already is left out: the same GSTIN, or the same name unless both have
 * a GSTIN and they differ (branches in two states share a name).
 */
@Injectable()
export class CompanyImportService {
  private cf: CustomFieldsService;
  constructor(private db: DatabaseService, cf?: CustomFieldsService) {
    this.cf = cf ?? new CustomFieldsService(db);
  }

  async importRows(ctx: Ctx, body: { rows?: unknown; skip_existing?: unknown }) {
    await requireCan(this.db, ctx, 'company', 'import', 'You do not have permission to import companies');
    await requireCan(this.db, ctx, 'company', 'add');
    const rows = sheetRows(body);
    return this.db.transaction(async (client) => {
      const defs = await this.cf.defs(ctx.tenantId, 'company', client);
      const templates = await readTemplates(client);
      const findOwner = await ownerFinder(client);
      const q = cachedReads(client);
      const errors: { row: number; message: string }[] = [];
      const good: { row: number; name: string; gstin: string | null; fields: Record<string, unknown> }[] = [];
      for (const [i, r] of rows.entries()) {
        const row = i + 2;
        try {
          const name = cell(r?.name);
          if (!name) throw new BadRequestException('Company is empty');
          const state = cell(r?.state);
          const owner = cell(r?.owner);
          const gstin = cell(r?.gstin).replace(/\s/g, '');
          const f = cleanCompany({
            name, gstin, ...(cell(r?.pan) ? { pan: cell(r.pan) } : {}), ...(state ? { state_code: STATE_BY_NAME.get(state.toLowerCase()) ?? state } : {}),
            website: cut(cell(r?.website), 200), industry: cut(cell(r?.industry), 100), company_type: cut(cell(r?.company_type), 100), company_size: cut(cell(r?.company_size), 100),
            billing_address: cut(cell(r?.billing_address), 1000), shipping_address: cut(cell(r?.shipping_address), 1000),
            phones: [...listCell(r?.phone), ...listCell(r?.other_phones)], emails: [...listCell(r?.email), ...listCell(r?.other_emails)],
          }, false);
          const { custom } = await this.cf.clean(ctx, 'company', r?.custom ?? {}, { lenient: true, enforce: true, q, defs });
          good.push({
            row, name: f.name as string, gstin: (f.gstin as string | null) ?? null,
            fields: { ...f, ...sheetDetails(templates, 'company', r), detail_sets: await sheetSets(this.db, ctx.tenantId, templates, r), phones: JSON.parse(f.phones as string), emails: JSON.parse(f.emails as string), custom, owner_id: owner ? findOwner(owner) : ctx.userId },
          });
        } catch (err) {
          if (!(err instanceof HttpException)) throw err;
          errors.push({ row, message: err.message });
        }
      }

      const skipped: { row: number; name: string }[] = [];
      let add = good;
      if (body?.skip_existing !== false && good.length) {
        // The whole company is checked, whatever the person's role shows them; only the name in their own sheet is said back.
        const here = (await withCompanyWide(client, () => client.query(`SELECT lower(name) AS name, gstin FROM companies WHERE lower(name) = ANY($1::text[]) OR gstin = ANY($2::text[])
          UNION ALL SELECT lower(c.name), s->>'gstin' FROM companies c, jsonb_array_elements(c.detail_sets) s WHERE s->>'gstin' = ANY($2::text[])`,
          [good.map((g) => g.name.toLowerCase()), good.map((g) => g.gstin).filter(Boolean)]))).rows as { name: string; gstin: string | null }[];
        const gstins = new Set(here.map((h) => h.gstin).filter(Boolean));
        const names = new Map<string, (string | null)[]>();
        const remember = (name: string, gstin: string | null) => names.set(name, [...(names.get(name) ?? []), gstin]);
        for (const h of here) remember(h.name, h.gstin);
        add = good.filter((g) => {
          const name = g.name.toLowerCase();
          if ((g.gstin && gstins.has(g.gstin)) || names.get(name)?.some((x) => !x || !g.gstin || x === g.gstin)) {
            skipped.push({ row: g.row, name: g.name });
            return false;
          }
          // Two rows of one sheet count as well.
          if (g.gstin) gstins.add(g.gstin);
          remember(name, g.gstin);
          return true;
        });
      }
      // Written company-wide: the sheet may give a company to somebody whose companies this person cannot see.
      await withCompanyWide(client, async () => {
        for (let i = 0; i < add.length; i += 500) {
          await client.query(
            `INSERT INTO companies (tenant_id, name, gstin, pan, state_code, website, industry, company_type, company_size, billing_address, shipping_address, phones, emails, custom, owner_id, detail_template_id, details, detail_sets)
             SELECT $1, x.name, x.gstin, x.pan, x.state_code, x.website, x.industry, x.company_type, x.company_size, x.billing_address, x.shipping_address, x.phones, x.emails, x.custom, x.owner_id, x.detail_template_id, x.details, x.detail_sets
               FROM jsonb_to_recordset($2::jsonb) AS x(name text, gstin text, pan text, state_code text, website text, industry text, company_type text, company_size text, billing_address text, shipping_address text, phones jsonb, emails jsonb, custom jsonb, owner_id uuid, detail_template_id uuid, details jsonb, detail_sets jsonb)`,
            [ctx.tenantId, JSON.stringify(add.slice(i, i + 500).map((g) => g.fields))]
          );
        }
      });
      return { created: add.length, skipped, errors };
    }, ctx).then(async (res) => {
      if (res.created >= 200) await this.db.query(`SELECT crm_analyze_people()`, [], { tenantId: ctx.tenantId });
      return res;
    });
  }
}
