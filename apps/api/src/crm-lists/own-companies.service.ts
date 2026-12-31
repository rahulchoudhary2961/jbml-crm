import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { hasRight, requireRight } from '../common/access.js';
import { cleanProfile } from '../common/company-profile.js';
import { GST_STATES } from '../common/gst.js';
import { UUID } from '../common/list-sql.js';
import { readSeller } from '../common/sellers.js';
import { DatabaseService } from '../database/database.service.js';

type Ctx = { tenantId: string; userId?: string };
export const MAX_OWN_COMPANIES = 20;
const WHAT = 'change your companies';
const COLS = 'id, name, prefix, gstin, state, address, phone, email, pan, bank_details, invoice_terms, upi_id, website, is_active';

/** The account's own companies and the default seller (CRM-11). Everyone reads them, to choose who sells; the "CRM settings" right changes them. */
@Injectable()
export class OwnCompaniesService {
  constructor(private db: DatabaseService) {}

  private q(ctx: Ctx) {
    return { query: (sql: string, p?: unknown[]) => this.db.query(sql, p as any[], ctx) };
  }

  async list(ctx: Ctx) {
    const [main, r, s, canChange] = await Promise.all([
      readSeller(this.q(ctx), null),
      this.db.query(`SELECT ${COLS}, own_company_uses(id) AS uses FROM own_companies ORDER BY is_active DESC, lower(name)`, [], ctx),
      this.db.query(`SELECT default_seller_id AS id FROM crm_settings`, [], ctx),
      hasRight(this.db, ctx, 'crm_settings'),
    ]);
    return {
      main: { id: null, name: main.name, gstin: main.gstin, state: main.state },
      companies: r.rows,
      default_seller_id: (s.rows[0]?.id as string | null | undefined) ?? null,
      can_change: canChange,
      states: GST_STATES,
      max: MAX_OWN_COMPANIES,
    };
  }

  async save(ctx: Ctx, id: string | null, body: Record<string, unknown>) {
    await requireRight(this.db, ctx, 'crm_settings', WHAT);
    if (id !== null && !UUID.test(id)) throw new NotFoundException('Company not found');
    const b = body ?? {};
    try {
      return await this.db.transaction(async (client) => {
        // The settings row is the lock: two people cannot switch off and choose a company at the same moment.
        await client.query(`INSERT INTO crm_settings (tenant_id) VALUES ($1) ON CONFLICT (tenant_id) DO NOTHING`, [ctx.tenantId]);
        const seller = (await client.query(`SELECT default_seller_id AS id FROM crm_settings FOR UPDATE`)).rows[0].id as string | null;
        const cur = id === null ? undefined : (await client.query(`SELECT ${COLS}, own_company_uses(id) AS uses FROM own_companies WHERE id = $1 FOR UPDATE`, [id])).rows[0];
        if (id !== null && !cur) throw new NotFoundException('Company not found');
        // Sent without a field, that field stays.
        const p = cleanProfile({ ...cur, ...b });
        if (!p.name || p.name.length > 200) throw new BadRequestException('Give the company a name of up to 200 characters');
        const prefix = String(b.prefix ?? cur?.prefix ?? '').trim().toUpperCase();
        if (!/^[A-Z0-9]{1,2}$/.test(prefix)) throw new BadRequestException('The number prefix is one or two letters or digits, like AB');
        if (prefix === 'Q') throw new BadRequestException('Q marks quotes. Choose another prefix');
        if (cur && prefix !== cur.prefix && cur.uses) throw new BadRequestException('This company has issued documents, so its number prefix stays');
        if (b.is_active !== undefined && typeof b.is_active !== 'boolean') throw new BadRequestException('is_active must be true or false');
        const active = (b.is_active as boolean | undefined) ?? cur?.is_active ?? true;
        if (!active && id && seller === id) throw new BadRequestException('This is your default seller. Make another company the default first');
        if (!cur && (await client.query(`SELECT count(*)::int AS n FROM own_companies`)).rows[0].n >= MAX_OWN_COMPANIES) throw new BadRequestException(`You can have up to ${MAX_OWN_COMPANIES} further companies`);
        const values = [p.name, prefix, p.gstin, p.state, p.address, p.phone, p.email, p.pan, p.bank_details, p.invoice_terms, p.upi_id, p.website, active];
        const cols = COLS.split(', ').slice(1);
        const r = cur
          ? await client.query(`UPDATE own_companies SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')}, updated_at = now() WHERE id = $1 RETURNING ${COLS}`, [id, ...values])
          : await client.query(`INSERT INTO own_companies (tenant_id, ${cols.join(', ')}) VALUES ($1, ${cols.map((_, i) => `$${i + 2}`).join(', ')}) RETURNING ${COLS}`, [ctx.tenantId, ...values]);
        return r.rows[0];
      }, ctx);
    } catch (err) {
      const e = err as { code?: string; constraint?: string };
      if (e?.code === '23505') throw new ConflictException(e.constraint === 'own_companies_prefix' ? 'Another company of yours has this number prefix' : 'You already have a company with this name');
      throw err;
    }
  }

  /** null is the main company. */
  async setDefault(ctx: Ctx, id: unknown) {
    await requireRight(this.db, ctx, 'crm_settings', WHAT);
    if (id !== null && (typeof id !== 'string' || !UUID.test(id))) throw new BadRequestException('Choose one of your companies');
    await this.db.transaction(async (client) => {
      await client.query(`INSERT INTO crm_settings (tenant_id) VALUES ($1) ON CONFLICT (tenant_id) DO NOTHING`, [ctx.tenantId]);
      await client.query(`SELECT 1 FROM crm_settings FOR UPDATE`);
      const c = id === null ? { is_active: true } : (await client.query(`SELECT is_active FROM own_companies WHERE id = $1`, [id])).rows[0];
      if (!c) throw new NotFoundException('Company not found');
      if (!c.is_active) throw new BadRequestException('Switch this company on first');
      await client.query(`UPDATE crm_settings SET default_seller_id = $1, updated_at = now()`, [id]);
    }, ctx);
    return { default_seller_id: id };
  }

  async remove(ctx: Ctx, id: string) {
    await requireRight(this.db, ctx, 'crm_settings', WHAT);
    if (!UUID.test(id)) throw new NotFoundException('Company not found');
    return this.db.transaction(async (client) => {
      const c = (await client.query(`SELECT own_company_uses(id) AS uses, logo_file_id, stamp_file_id, signature_file_id FROM own_companies WHERE id = $1 FOR UPDATE`, [id])).rows[0];
      if (!c) throw new NotFoundException('Company not found');
      if ((await client.query(`SELECT 1 FROM crm_settings WHERE default_seller_id = $1`, [id])).rows[0]) throw new BadRequestException('This is your default seller. Make another company the default first');
      if (c.uses) throw new BadRequestException(`This company has issued ${c.uses} ${c.uses === 1 ? 'document' : 'documents'}. Switch it off instead: they keep their numbers and details`);
      // Its bank accounts go with it; a template that chose only those prints the default account.
      await client.query(
        `UPDATE document_templates t SET bank_account_ids = x.rest, bank_mode = CASE WHEN bank_mode = 'chosen' AND cardinality(x.rest) = 0 THEN 'default' ELSE bank_mode END
           FROM (SELECT d.id, COALESCE((SELECT array_agg(a) FROM unnest(d.bank_account_ids) a WHERE a NOT IN (SELECT b.id FROM company_bank_accounts b WHERE b.own_company_id = $1)), '{}') AS rest FROM document_templates d) x
          WHERE x.id = t.id AND x.rest <> t.bank_account_ids`, [id]);
      await client.query(`DELETE FROM own_companies WHERE id = $1`, [id]);
      const files = [c.logo_file_id, c.stamp_file_id, c.signature_file_id].filter(Boolean);
      if (files.length) await client.query(`DELETE FROM stored_files WHERE id = ANY($1::uuid[])`, [files]);
      return { deleted: true };
    }, ctx);
  }
}
