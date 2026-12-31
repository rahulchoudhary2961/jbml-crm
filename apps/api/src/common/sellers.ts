import { BadRequestException } from '@nestjs/common';
import { UUID } from './list-sql.js';

type Q = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> };

/** One of the account's own companies, as it prints on what it issues (CRM-11). `id` is null for the main company, the company profile. */
export type Seller = {
  id: string | null;
  name: string;
  /** In its numbers; the main company has none. */
  prefix: string | null;
  gstin: string | null;
  state: string | null;
  address: string | null;
  phone: string | null;
  email: string | null;
  pan: string | null;
  bank_details: string | null;
  invoice_terms: string | null;
  upi_id: string | null;
  website: string | null;
};
const PROFILE = 'name, gstin, state, address, phone, email, pan, bank_details, invoice_terms, upi_id, website';

/** The one place that reads a seller: nothing of the main company is ever put on another company's document, also when it is missing there. */
export async function readSeller(q: Q, id: string | null): Promise<Seller> {
  const r = id
    ? await q.query(`SELECT id, prefix, ${PROFILE} FROM own_companies WHERE id = $1`, [id])
    : await q.query(`SELECT NULL::uuid AS id, NULL::text AS prefix, ${PROFILE} FROM tenants WHERE id = NULLIF(current_setting('app.tenant_id', true), '')::uuid`);
  if (!r.rows[0]) throw new BadRequestException('That company of yours does not exist');
  return r.rows[0] as Seller;
}

/** The company that sells when nobody chooses: null is the main one. */
export async function defaultSellerId(q: Q): Promise<string | null> {
  return ((await q.query(`SELECT default_seller_id AS id FROM crm_settings`)).rows[0]?.id as string | null | undefined) ?? null;
}

/**
 * Who issues a new document. `chosen` undefined means nobody chose, so the default seller does; null means the main company was chosen.
 * A company that is switched off issues nothing new, except what is made from a document it issued before (`carried`).
 */
export async function pickSeller(q: Q, chosen: unknown, carried = false): Promise<Seller> {
  if (chosen === undefined) return readSeller(q, await defaultSellerId(q));
  if (chosen === null || chosen === '') return readSeller(q, null);
  if (typeof chosen !== 'string' || !UUID.test(chosen)) throw new BadRequestException('Choose one of your companies');
  const on = (await q.query(`SELECT is_active FROM own_companies WHERE id = $1`, [chosen])).rows[0];
  if (!on) throw new BadRequestException('That company of yours does not exist');
  if (!on.is_active && !carried) throw new BadRequestException('That company of yours is switched off. Choose another one');
  return readSeller(q, chosen);
}

/** A seller kept in a setting, of a web form or a rule: empty is the default one, "main" the company profile, else a company's id. */
export const sellerOfSetting = (v: unknown): string | null | undefined => (v === 'main' ? null : typeof v === 'string' && v ? v : undefined);

/** One of our companies as a sheet names it: by its name or its number prefix. Those switched off are not offered. */
export async function sellerFinder(q: Q): Promise<(said: string) => string | null> {
  const r = await q.query(`SELECT id, name, prefix FROM own_companies WHERE is_active UNION ALL SELECT NULL, name, NULL FROM tenants WHERE id = NULLIF(current_setting('app.tenant_id', true), '')::uuid`);
  const plain = (v: unknown) => String(v ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
  return (said) => {
    const hit = r.rows.find((c) => plain(c.name) === plain(said)) ?? r.rows.find((c) => c.prefix && plain(c.prefix) === plain(said));
    if (!hit) throw new BadRequestException(`My company: you have no company called “${said.slice(0, 60)}”, or it is switched off`);
    return hit.id as string | null;
  };
}
