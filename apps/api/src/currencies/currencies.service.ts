import { BadRequestException, HttpException, HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';
import { requireRight, withCompanyWide } from '../common/access.js';

type Ctx = { tenantId: string; userId?: string };

/** Currencies people usually add, so the screen can fill in the name, symbol and decimals (ISO 4217 minor units). */
export const KNOWN_CURRENCIES: { code: string; name: string; symbol: string; decimals: number }[] = [
  { code: 'USD', name: 'US dollar', symbol: '$', decimals: 2 },
  { code: 'EUR', name: 'Euro', symbol: '€', decimals: 2 },
  { code: 'GBP', name: 'British pound', symbol: '£', decimals: 2 },
  { code: 'AED', name: 'UAE dirham', symbol: 'AED', decimals: 2 },
  { code: 'SAR', name: 'Saudi riyal', symbol: 'SAR', decimals: 2 },
  { code: 'SGD', name: 'Singapore dollar', symbol: 'S$', decimals: 2 },
  { code: 'AUD', name: 'Australian dollar', symbol: 'A$', decimals: 2 },
  { code: 'CAD', name: 'Canadian dollar', symbol: 'C$', decimals: 2 },
  { code: 'JPY', name: 'Japanese yen', symbol: '¥', decimals: 0 },
  { code: 'CNY', name: 'Chinese yuan', symbol: 'CN¥', decimals: 2 },
  { code: 'CHF', name: 'Swiss franc', symbol: 'CHF', decimals: 2 },
  { code: 'HKD', name: 'Hong Kong dollar', symbol: 'HK$', decimals: 2 },
  { code: 'NZD', name: 'New Zealand dollar', symbol: 'NZ$', decimals: 2 },
  { code: 'ZAR', name: 'South African rand', symbol: 'R', decimals: 2 },
  { code: 'MYR', name: 'Malaysian ringgit', symbol: 'RM', decimals: 2 },
  { code: 'THB', name: 'Thai baht', symbol: '฿', decimals: 2 },
  { code: 'BDT', name: 'Bangladeshi taka', symbol: '৳', decimals: 2 },
  { code: 'NPR', name: 'Nepalese rupee', symbol: 'NPR', decimals: 2 },
  { code: 'LKR', name: 'Sri Lankan rupee', symbol: 'LKR', decimals: 2 },
  { code: 'KWD', name: 'Kuwaiti dinar', symbol: 'KWD', decimals: 3 },
  { code: 'BHD', name: 'Bahraini dinar', symbol: 'BHD', decimals: 3 },
  { code: 'OMR', name: 'Omani rial', symbol: 'OMR', decimals: 3 },
  { code: 'QAR', name: 'Qatari riyal', symbol: 'QAR', decimals: 2 },
];
const MAX_CURRENCIES = 30;
const MAX_UNITS = 200;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const todayIst = (now = new Date()) => new Date(now.getTime() + 330 * 60000).toISOString().slice(0, 10);

function cleanCode(v: unknown): string {
  const c = typeof v === 'string' ? v.trim().toUpperCase() : '';
  if (!/^[A-Z]{3}$/.test(c)) throw new BadRequestException('A currency code is three letters, like USD');
  return c;
}
function cleanText(v: unknown, what: string, max: number): string {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s) throw new BadRequestException(`${what} is required`);
  if (s.length > max) throw new BadRequestException(`${what} can be at most ${max} characters`);
  return s;
}
function cleanDecimals(v: unknown): number {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || n > 3) throw new BadRequestException('Decimals must be 0, 1, 2 or 3');
  return n;
}
/** ₹ for one whole unit, more than 0, at most 6 decimals. */
export function cleanRate(v: unknown): string {
  const s = typeof v === 'number' ? String(v) : typeof v === 'string' ? v.trim() : '';
  if (!/^\d{1,12}(\.\d{1,6})?$/.test(s) || !(Number(s) > 0)) throw new BadRequestException('The rate must be a number of rupees above 0, with at most 6 decimals');
  return s;
}
function cleanDate(v: unknown): string {
  if (v === undefined || v === null || v === '') return todayIst();
  if (typeof v !== 'string' || !DATE.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`))) throw new BadRequestException('The date must look like 2026-12-22');
  return v;
}

/**
 * Currencies and units (CRM-42). INR is the base and is always there; other currencies have a rate to ₹ with history by date, so a deal
 * counts at the rate of the day it was won. Everyone reads both lists; changing them needs the "CRM settings" right.
 */
@Injectable()
export class CurrenciesService {
  constructor(private db: DatabaseService) {}

  private manage(ctx: Ctx, what: string) {
    return requireRight(this.db, ctx, 'crm_settings', what);
  }

  /** The company's currencies, INR first, each with today's rate and the date it is from. */
  async list(ctx: Ctx, includeInactive = true) {
    const r = await this.db.query(
      `SELECT c.code, c.name, c.symbol, c.decimals, c.is_active, c.position, c.code = 'INR' AS is_base,
              crm_rate_on(c.code, $1::date)::text AS rate,
              (SELECT max(x.rate_date) FROM crm_currency_rates x WHERE x.code = c.code AND x.rate_date <= $1::date) AS rate_date,
              (SELECT count(*) FROM crm_currency_rates x WHERE x.code = c.code)::int AS rates,
              (EXISTS (SELECT 1 FROM deals d WHERE d.currency = c.code) OR EXISTS (SELECT 1 FROM leads l WHERE l.currency = c.code)) AS in_use
         FROM crm_currencies c WHERE ($2 OR c.is_active)
        ORDER BY c.code <> 'INR', c.position, c.code`,
      [todayIst(), includeInactive],
      { ...ctx, system: true }
    );
    return { currencies: r.rows, known: KNOWN_CURRENCIES, max: MAX_CURRENCIES, today: todayIst() };
  }

  async create(ctx: Ctx, body: Record<string, unknown>) {
    await this.manage(ctx, 'add currencies');
    const code = cleanCode(body?.code);
    if (code === 'INR') throw new BadRequestException('INR is already the base currency');
    const known = KNOWN_CURRENCIES.find((k) => k.code === code);
    const name = body?.name !== undefined ? cleanText(body.name, 'Name', 60) : known?.name ?? cleanText(body?.name, 'Name', 60);
    const symbol = body?.symbol !== undefined ? cleanText(body.symbol, 'Symbol', 6) : known?.symbol ?? code;
    const decimals = body?.decimals !== undefined ? cleanDecimals(body.decimals) : known?.decimals ?? 2;
    const rate = cleanRate(body?.rate);
    const date = cleanDate(body?.rate_date);
    await this.db.transaction(async (client) => {
      const n = (await client.query(`SELECT count(*)::int AS n FROM crm_currencies`)).rows[0].n as number;
      if (n >= MAX_CURRENCIES) throw new HttpException({ statusCode: 402, message: `A company can have up to ${MAX_CURRENCIES} currencies`, limit: true }, HttpStatus.PAYMENT_REQUIRED);
      const ins = await client.query(
        `INSERT INTO crm_currencies (tenant_id, code, name, symbol, decimals, position) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING RETURNING code`,
        [ctx.tenantId, code, name, symbol, decimals, n]
      );
      if (!ins.rows.length) throw new BadRequestException(`${code} is already in the list`);
      await client.query(`INSERT INTO crm_currency_rates (tenant_id, code, rate_date, rate, created_by) VALUES ($1, $2, $3, $4, $5)`, [ctx.tenantId, code, date, rate, ctx.userId ?? null]);
    }, ctx);
    return this.list(ctx);
  }

  async update(ctx: Ctx, codeRaw: string, body: Record<string, unknown>) {
    await this.manage(ctx, 'change currencies');
    const code = cleanCode(codeRaw);
    const allowed = ['name', 'symbol', 'decimals', 'is_active', 'position'];
    const unknown = Object.keys(body ?? {}).filter((k) => !allowed.includes(k));
    if (unknown.length) throw new BadRequestException(`Unknown field(s): ${unknown.join(', ')}`);
    await this.db.transaction(async (client) => {
      const cur = (await client.query(`SELECT * FROM crm_currencies WHERE code = $1 FOR UPDATE`, [code])).rows[0];
      if (!cur) throw new NotFoundException('Currency not found');
      if (code === 'INR' && (body.decimals !== undefined || body.is_active === false)) throw new BadRequestException('INR is the base currency: it is always on and has 2 decimals');
      const sets: string[] = [];
      const vals: unknown[] = [code];
      if (body.name !== undefined) sets.push(`name = $${vals.push(cleanText(body.name, 'Name', 60))}`);
      if (body.symbol !== undefined) sets.push(`symbol = $${vals.push(cleanText(body.symbol, 'Symbol', 6))}`);
      if (body.decimals !== undefined) {
        const d = cleanDecimals(body.decimals);
        // Amounts are stored in minor units: changing the decimals of a currency in use would change every amount.
        if (d !== cur.decimals) {
          const used = (await client.query(`SELECT EXISTS (SELECT 1 FROM deals WHERE currency = $1) OR EXISTS (SELECT 1 FROM leads WHERE currency = $1) AS u`, [code])).rows[0].u;
          if (used) throw new BadRequestException('Records already use this currency, so its decimals cannot change');
        }
        sets.push(`decimals = $${vals.push(d)}`);
      }
      if (body.is_active !== undefined) {
        if (typeof body.is_active !== 'boolean') throw new BadRequestException('is_active must be true or false');
        sets.push(`is_active = $${vals.push(body.is_active)}`);
      }
      if (body.position !== undefined) {
        const p = Number(body.position);
        if (!Number.isInteger(p) || p < 0 || p > 1000) throw new BadRequestException('position must be a whole number');
        sets.push(`position = $${vals.push(p)}`);
      }
      if (!sets.length) throw new BadRequestException('Nothing to change');
      await client.query(`UPDATE crm_currencies SET ${sets.join(', ')}, updated_at = now() WHERE code = $1`, vals);
    }, ctx);
    return this.list(ctx);
  }

  /** A currency that no record uses can be removed; one in use can only be switched off. */
  async remove(ctx: Ctx, codeRaw: string) {
    await this.manage(ctx, 'remove currencies');
    const code = cleanCode(codeRaw);
    if (code === 'INR') throw new BadRequestException('INR is the base currency and cannot be removed');
    try {
      const r = await this.db.query(`DELETE FROM crm_currencies WHERE code = $1 RETURNING code`, [code], ctx);
      if (!r.rows.length) throw new NotFoundException('Currency not found');
    } catch (err) {
      if ((err as { code?: string }).code === '23503') throw new BadRequestException('Deals, leads or recurring deals use this currency. Switch it off instead.');
      throw err;
    }
    return this.list(ctx);
  }

  async rates(ctx: Ctx, codeRaw: string) {
    const code = cleanCode(codeRaw);
    const cur = (await this.db.query(`SELECT code, name, symbol, decimals FROM crm_currencies WHERE code = $1`, [code], ctx)).rows[0];
    if (!cur) throw new NotFoundException('Currency not found');
    const r = await this.db.query(
      `SELECT r.rate_date, r.rate::text AS rate, r.created_at, r.created_by FROM crm_currency_rates r WHERE r.code = $1 ORDER BY r.rate_date DESC LIMIT 400`,
      [code], ctx
    );
    return { currency: cur, rates: r.rows };
  }

  /** Sets the rate from a date on (today in IST unless a date is given). The same date again replaces that day's rate. */
  async setRate(ctx: Ctx, codeRaw: string, body: Record<string, unknown>) {
    await this.manage(ctx, 'change exchange rates');
    const code = cleanCode(codeRaw);
    if (code === 'INR') throw new BadRequestException('INR is the base currency; its rate is always 1');
    const rate = cleanRate(body?.rate);
    const date = cleanDate(body?.rate_date);
    if (date > todayIst()) throw new BadRequestException('A rate can start today or on an earlier date, not later');
    const exists = (await this.db.query(`SELECT 1 FROM crm_currencies WHERE code = $1`, [code], ctx)).rows.length;
    if (!exists) throw new NotFoundException('Currency not found');
    await this.db.query(
      `INSERT INTO crm_currency_rates (tenant_id, code, rate_date, rate, created_by) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (tenant_id, code, rate_date) DO UPDATE SET rate = EXCLUDED.rate, created_by = EXCLUDED.created_by, created_at = now()`,
      [ctx.tenantId, code, date, rate, ctx.userId ?? null], ctx
    );
    return this.rates(ctx, code);
  }

  async removeRate(ctx: Ctx, codeRaw: string, date: string) {
    await this.manage(ctx, 'change exchange rates');
    const code = cleanCode(codeRaw);
    if (!DATE.test(date)) throw new BadRequestException('The date must look like 2026-12-22');
    await this.db.transaction(async (client) => {
      const n = (await client.query(`SELECT count(*)::int AS n FROM crm_currency_rates WHERE code = $1`, [code])).rows[0].n as number;
      if (n <= 1) throw new BadRequestException('A currency needs at least one rate');
      const r = await client.query(`DELETE FROM crm_currency_rates WHERE code = $1 AND rate_date = $2 RETURNING code`, [code, date]);
      if (!r.rows.length) throw new NotFoundException('Rate not found');
    }, ctx);
    return this.rates(ctx, code);
  }

  /** Checks that a currency is one of the company's and switched on (the database also refuses one that is not on the list). */
  static async assertUsable(client: { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> }, v: unknown): Promise<string> {
    const code = cleanCode(v);
    if (code === 'INR') return code;
    const r = (await client.query(`SELECT is_active FROM crm_currencies WHERE code = $1`, [code])).rows[0];
    if (!r) throw new BadRequestException(`${code} is not one of your currencies. Add it in Settings → Currencies.`);
    if (!r.is_active) throw new BadRequestException(`${code} is switched off in Settings → Currencies`);
    return code;
  }

  // ---- Units ----

  async units(ctx: Ctx) {
    const r = await this.db.query(
      `SELECT u.id, u.code, u.name, u.position,
              (EXISTS (SELECT 1 FROM products p WHERE lower(p.unit) = lower(u.code))) AS in_use
         FROM crm_units u ORDER BY u.position, lower(u.name), u.id`,
      // Whether a unit is in use is counted over the whole catalogue, also for somebody who may not see it (CRM-09).
      [], { ...ctx, system: true }
    );
    return { units: r.rows, max: MAX_UNITS };
  }

  async addUnit(ctx: Ctx, body: Record<string, unknown>) {
    await this.manage(ctx, 'change units of measurement');
    const code = cleanText(body?.code, 'Short name', 20);
    const name = body?.name === undefined || body?.name === '' ? code : cleanText(body.name, 'Name', 60);
    await this.db.transaction(async (client) => {
      const n = (await client.query(`SELECT count(*)::int AS n, COALESCE(max(position), 0) AS p FROM crm_units`)).rows[0];
      if (n.n >= MAX_UNITS) throw new HttpException({ statusCode: 402, message: `A company can have up to ${MAX_UNITS} units`, limit: true }, HttpStatus.PAYMENT_REQUIRED);
      const r = await client.query(`INSERT INTO crm_units (tenant_id, code, name, position) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING RETURNING id`, [ctx.tenantId, code, name, Number(n.p) + 1]);
      if (!r.rows.length) throw new BadRequestException(`“${code}” is already in the list`);
    }, ctx);
    return this.units(ctx);
  }

  /** Renaming a unit's short name also renames it on the catalogue's products, so they keep showing it. Product lines keep what they were sold in. */
  async updateUnit(ctx: Ctx, id: string, body: Record<string, unknown>) {
    await this.manage(ctx, 'change units of measurement');
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new NotFoundException('Unit not found');
    await this.db.transaction(async (client) => {
      const cur = (await client.query(`SELECT * FROM crm_units WHERE id = $1 FOR UPDATE`, [id])).rows[0];
      if (!cur) throw new NotFoundException('Unit not found');
      const code = body?.code !== undefined ? cleanText(body.code, 'Short name', 20) : cur.code;
      const name = body?.name !== undefined ? cleanText(body.name, 'Name', 60) : cur.name;
      try {
        await client.query(`UPDATE crm_units SET code = $2, name = $3, updated_at = now() WHERE id = $1`, [id, code, name]);
      } catch (err) {
        if ((err as { code?: string }).code === '23505') throw new BadRequestException(`“${code}” is already in the list`);
        throw err;
      }
      // Settings work: it reaches every product, whatever the person may do in the catalogue.
      if (code !== cur.code) await withCompanyWide(client, () => client.query(`UPDATE products SET unit = $2 WHERE lower(unit) = lower($1)`, [cur.code, code]));
    }, ctx);
    return this.units(ctx);
  }

  async removeUnit(ctx: Ctx, id: string) {
    await this.manage(ctx, 'change units of measurement');
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new NotFoundException('Unit not found');
    const r = await this.db.query(`DELETE FROM crm_units WHERE id = $1 RETURNING id`, [id], ctx);
    if (!r.rows.length) throw new NotFoundException('Unit not found');
    return this.units(ctx);
  }

  async reorderUnits(ctx: Ctx, ids: unknown) {
    await this.manage(ctx, 'change units of measurement');
    if (!Array.isArray(ids) || ids.some((x) => typeof x !== 'string' || !/^[0-9a-f-]{36}$/i.test(x))) throw new BadRequestException('Send the units in their new order');
    await this.db.query(`UPDATE crm_units u SET position = x.pos FROM unnest($1::uuid[]) WITH ORDINALITY AS x(id, pos) WHERE u.id = x.id`, [ids], ctx);
    return this.units(ctx);
  }
}
