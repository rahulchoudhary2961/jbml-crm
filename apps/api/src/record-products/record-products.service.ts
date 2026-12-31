import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { pickSeller } from '../common/sellers.js';
import { DatabaseService } from '../database/database.service.js';
import { GST_SLABS, documentTotals, lineAmounts } from '../common/gst.js';
import { canEditSql, hasRight, refuseEdit, requireRight, requireRightIn, withCompanyWide } from '../common/access.js';

type Ctx = { tenantId: string; userId?: string };
export type Kind = 'deals' | 'leads' | 'items';
type Q = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount?: number | null }> };

/** The columns a product table can show, in the order the built-in layout uses. */
export const PRODUCT_COLUMNS = ['name', 'hsn', 'quantity', 'unit', 'price', 'discount', 'tax', 'total', 'purchase_price', 'margin'] as const;
export const DEFAULT_COLUMNS = ['name', 'quantity', 'unit', 'price', 'discount', 'tax', 'total'];
const COST_COLUMNS = ['purchase_price', 'margin'];

const FKEY: Record<Kind, 'deal_id' | 'lead_id' | 'item_id'> = { deals: 'deal_id', leads: 'lead_id', items: 'item_id' };
const WHAT: Record<Kind, string> = { deals: 'deal', leads: 'lead', items: 'item' };
/** The parent's table, its amount and its "amount set by hand" flag. Items are those of a company's own record type (CRM-47). */
const TABLE = { deals: 'deals', leads: 'leads', items: 'crm_items' } as const;
const VALUE: Record<Kind, string> = { deals: 'value', leads: 'expected_value', items: 'amount_in_paise' };
const MANUAL: Record<Kind, string> = { deals: 'value_manual', leads: 'expected_value_manual', items: 'amount_manual' };
const ALIAS: Record<Kind, string> = { deals: 'd', leads: 'l', items: 'i' };

function cleanKind(kind: string): Kind {
  if (kind !== 'deals' && kind !== 'leads' && kind !== 'items') throw new NotFoundException('Not found');
  return kind;
}

function cleanQuantity(v: unknown): number {
  const n = Number(v);
  if (!(n > 0) || n > 1e7 || Math.round(n * 100) / 100 !== n) throw new BadRequestException('Quantity must be more than 0, with at most 2 decimals');
  return n;
}
function cleanPrice(v: unknown): number {
  const n = Number(v);
  if (v === null || v === '' || !Number.isInteger(n) || n < 0) throw new BadRequestException('Price must be a whole number of paise, 0 or more');
  return n;
}
function cleanDiscount(v: unknown): number {
  const n = Number(v ?? 0);
  if (!(n >= 0) || n > 100 || Math.round(n * 100) / 100 !== n) throw new BadRequestException('Discount must be a percent from 0 to 100, with at most 2 decimals');
  return n;
}
function cleanTax(v: unknown): number {
  const n = Number(v ?? 0);
  if (!GST_SLABS.includes(n)) throw new BadRequestException('GST rate must be a valid slab (0, 5, 12, 18, 28, 40…)');
  return n;
}

/**
 * Brings the record's stored total in line with its product lines, and its amount too while the amount is not set by hand.
 * Runs inside the caller's transaction. The amount change is the products' own, so the "set by hand" trigger leaves it alone.
 */
export async function refreshTotals(client: Q, kind: Kind, id: string, ctx: Ctx): Promise<void> {
  const fk = FKEY[kind];
  const sums = (await client.query(
    `SELECT count(*)::int AS n, COALESCE(sum(line_total_in_paise + tax_in_paise), 0)::bigint AS total FROM record_products WHERE ${fk} = $1`,
    [id]
  )).rows[0];
  const n = sums.n as number;
  const total = Number(sums.total);
  const table = TABLE[kind];
  const valueCol = VALUE[kind];
  const manualCol = MANUAL[kind];
  const before = (await client.query(`SELECT ${valueCol} AS v, ${manualCol} AS manual FROM ${table} WHERE id = $1`, [id])).rows[0];
  if (!before) return;
  const next = before.manual ? before.v : total;
  await client.query(`SELECT set_config('app.products_sync', 'on', true)`);
  try {
    await withCompanyWide(client as never, () =>
      client.query(
        `UPDATE ${table} SET products_total_in_paise = $2, products_count = $3, ${valueCol} = $4, updated_at = now() WHERE id = $1`,
        [id, total, n, next]
      )
    );
  } finally {
    await client.query(`SELECT set_config('app.products_sync', '', true)`);
  }
  // An item's amount change is written on its timeline by its own trigger.
  if (kind !== 'items' && !before.manual && Number(before.v ?? 0) !== total) {
    if (kind === 'deals') {
      await client.query(
        `INSERT INTO deal_activities (tenant_id, deal_id, activity_type, old_value, new_value, user_id, body) VALUES ($1, $2, 'value_change', $3, $4, $5, 'From products')`,
        [ctx.tenantId, id, before.v === null ? null : String(before.v), String(total), ctx.userId ?? null]
      );
    } else {
      await client.query(
        `INSERT INTO lead_activities (tenant_id, lead_id, activity_type, old_value, new_value, user_id, body) VALUES ($1, $2, 'updated', $3, $4, $5, 'Expected value now follows the products')`,
        [ctx.tenantId, id, before.v === null ? null : String(before.v), String(total), ctx.userId ?? null]
      );
    }
  }
}

/**
 * A converted lead's product lines move to the new deal and the lead keeps none. The deal's amount is the lines' total, unless the
 * amount was typed by hand on the lead or in the convert form (`typed`).
 */
export async function moveLinesToDeal(client: Q, leadId: string, dealId: string, leadManual: boolean, typed: boolean, ctx: Ctx): Promise<number> {
  const moved = await withCompanyWide(client as never, () =>
    client.query(`UPDATE record_products SET lead_id = NULL, deal_id = $2, updated_at = now() WHERE lead_id = $1`, [leadId, dealId])
  );
  if (!moved.rowCount) return 0;
  // The new deal row got value_manual from its starting value; set it as the lead had it.
  await client.query(`SELECT set_config('app.products_sync', 'on', true)`);
  await withCompanyWide(client as never, () => client.query(`UPDATE deals SET value_manual = $2 WHERE id = $1`, [dealId, leadManual || typed]));
  await client.query(`SELECT set_config('app.products_sync', '', true)`);
  await refreshTotals(client, 'deals', dealId, ctx);
  await refreshTotals(client, 'leads', leadId, ctx);
  await client.query(`INSERT INTO deal_activities (tenant_id, deal_id, activity_type, user_id, body) VALUES ($1, $2, 'activity', $3, $4)`, [
    ctx.tenantId, dealId, ctx.userId ?? null, `${moved.rowCount} product line${moved.rowCount === 1 ? '' : 's'} moved here from the lead`,
  ]);
  return moved.rowCount;
}

/** What a product line is made of, apart from its own id, record, place and times: what a copy of a deal and a repeat schedule carry over. */
export const LINE_COLUMNS = [
  'product_id', 'name', 'description', 'unit', 'hsn_sac_code', 'quantity', 'unit_price_in_paise', 'discount_percent', 'tax_rate', 'discount_in_paise',
  'line_total_in_paise', 'tax_in_paise', 'purchase_price_in_paise',
] as const;

/** A deal's product lines in their order, as one JSON value inside a query on deals: read together with the deal, so its amount and its lines agree. */
export const dealLinesSql = (deal: string) =>
  `(SELECT COALESCE(jsonb_agg(to_jsonb(rp) ORDER BY rp.position, rp.created_at, rp.id), '[]'::jsonb) FROM record_products rp WHERE rp.deal_id = ${deal}.id)`;

/** The total with tax of lines read by dealLinesSql. */
export const linesTotal = (lines: Record<string, unknown>[]) => lines.reduce((sum, l) => sum + Number(l.line_total_in_paise) + Number(l.tax_in_paise), 0);

/** Puts lines read by dealLinesSql on a new deal, in the same order, inside the caller's transaction. The deal row already carries their total and count. */
export async function copyLinesToDeal(client: Q, ctx: Ctx, dealId: string, lines: Record<string, unknown>[]): Promise<void> {
  if (!lines.length) return;
  const cols = LINE_COLUMNS.join(', ');
  await client.query(
    `INSERT INTO record_products (tenant_id, deal_id, ${cols}, position)
     SELECT $1, $2, ${cols}, position FROM jsonb_populate_recordset(NULL::record_products, $3::jsonb)`,
    [ctx.tenantId, dealId, JSON.stringify(lines.map((l, position) => ({ ...l, position })))]
  );
}

/** Products on leads and deals (CRM-09): lines with quantity, discount and tax, a live total, and the table's columns per person. */
@Injectable()
export class RecordProductsService {
  constructor(private db: DatabaseService) {}

  private async allowFree(client: Q): Promise<boolean> {
    const r = await client.query(`SELECT allow_free_product_lines AS a FROM crm_settings`);
    return r.rows[0]?.a ?? true;
  }

  /** The record's place of supply: its company's (or contact's) state, else the seller's, so tax is CGST+SGST or IGST as on a quote. */
  private async place(client: Q, kind: Kind, id: string): Promise<{ place: string | null; seller: string | null }> {
    // A quote or invoice made from it is issued by the default seller (CRM-11).
    const { state: seller } = await pickSeller(client, undefined);
    if (kind === 'items') {
      // The first linked company's state, else the first linked contact's (or that contact's company's).
      const row = (await client.query(
        `SELECT COALESCE(
           (SELECT co.state_code FROM crm_item_links k JOIN companies co ON co.id = k.company_id WHERE k.item_id = $1 ORDER BY k.created_at LIMIT 1),
           (SELECT COALESCE(p.state_code, cc.state_code) FROM crm_item_links k JOIN contacts p ON p.id = k.contact_id LEFT JOIN companies cc ON cc.id = p.company_id WHERE k.item_id = $1 ORDER BY k.created_at LIMIT 1)
         ) AS state`,
        [id]
      )).rows[0];
      return { place: row?.state ?? null, seller };
    }
    const sql =
      kind === 'deals'
        ? `SELECT COALESCE(crm_default_set(co.detail_sets)->>'state_code', co.state_code, crm_default_set(cc.detail_sets)->>'state_code', cc.state_code, crm_default_set(p.detail_sets)->>'state_code', p.state_code) AS state FROM deals d LEFT JOIN contacts p ON p.id = d.contact_id
             LEFT JOIN companies cc ON cc.id = p.company_id LEFT JOIN companies co ON co.id = d.company_id WHERE d.id = $1`
        : `SELECT COALESCE(l.state_code, crm_default_set(co.detail_sets)->>'state_code', co.state_code, crm_default_set(cc.detail_sets)->>'state_code', cc.state_code, crm_default_set(p.detail_sets)->>'state_code', p.state_code) AS state FROM leads l LEFT JOIN contacts p ON p.id = l.contact_id
             LEFT JOIN companies cc ON cc.id = p.company_id LEFT JOIN companies co ON co.id = l.company_id WHERE l.id = $1`;
    const row = (await client.query(sql, [id])).rows[0];
    return { place: row?.state ?? null, seller };
  }

  private async columnsFor(client: Q, ctx: Ctx, cost: boolean) {
    const rows = (await client.query(`SELECT user_id, columns FROM product_columns ORDER BY (user_id IS NULL)`)).rows;
    const mine = rows.find((r) => r.user_id) ?? rows.find((r) => !r.user_id);
    const cols: string[] = (mine?.columns as string[] | undefined) ?? DEFAULT_COLUMNS;
    return {
      columns: cols.filter((c) => (PRODUCT_COLUMNS as readonly string[]).includes(c) && (cost || !COST_COLUMNS.includes(c))),
      source: rows.find((r) => r.user_id) ? 'personal' : rows.find((r) => !r.user_id) ? 'company' : 'default',
    };
  }

  /** The lines, totals and amount mode of one record. People who may not see the record get "not found". */
  async get(ctx: Ctx, kindRaw: string, id: string) {
    const kind = cleanKind(kindRaw);
    return this.db.transaction(async (client) => {
      const { cost, may_view, may_price, may_discount } = (await client.query(
        `SELECT crm_right('purchase_price') AS cost, crm_right('catalog_view') AS may_view, crm_right('catalog_crm_price') AS may_price, crm_right('catalog_discount') AS may_discount`
      )).rows[0] as Record<'cost' | 'may_view' | 'may_price' | 'may_discount', boolean>;
      const valueCol = VALUE[kind];
      const manualCol = MANUAL[kind];
      const alias = ALIAS[kind];
      const rec = (await client.query(
        `SELECT ${alias}.id, ${alias}.${valueCol} AS amount, ${kind === 'items' ? `'INR' AS currency` : `${alias}.currency`}, ${alias}.${manualCol} AS manual, ${canEditSql(TABLE[kind], alias)} AS can_edit${kind === 'leads' ? `, ${alias}.status AS status` : ''}
           FROM ${TABLE[kind]} ${alias} WHERE ${alias}.id = $1`,
        [id]
      )).rows[0];
      if (!rec) throw new NotFoundException(`${WHAT[kind][0].toUpperCase()}${WHAT[kind].slice(1)} not found`);
      // The photo of the product in the catalogue (CRM-09), for people who may see the catalogue.
      const lines = (await client.query(
        `SELECT r.*, (p.photo_file_id IS NOT NULL) AS has_photo FROM record_products r LEFT JOIN products p ON p.id = r.product_id WHERE r.${FKEY[kind]} = $1 ORDER BY r.position, r.created_at, r.id`, [id]
      )).rows;
      const { place, seller } = await this.place(client, kind, id);
      const out = lines.map((l) => this.shape(l, cost));
      const totals = documentTotals(lines.map((l) => ({ net: Number(l.line_total_in_paise), tax_rate: Number(l.tax_rate) })), place, seller);
      const gross = lines.reduce((s, l) => s + Math.round(Number(l.quantity) * Number(l.unit_price_in_paise)), 0);
      const discount = lines.reduce((s, l) => s + Number(l.discount_in_paise), 0);
      const costTotal = cost ? lines.reduce((s, l) => s + (l.purchase_price_in_paise === null ? 0 : Math.round(Number(l.quantity) * Number(l.purchase_price_in_paise))), 0) : undefined;
      return {
        lines: out,
        totals: { gross, discount, ...totals, ...(cost ? { cost: costTotal, margin: totals.subtotal - (costTotal ?? 0) } : {}) },
        place_of_supply: place,
        amount: rec.amount === null ? null : Number(rec.amount),
        amount_manual: rec.manual === true,
        // Prices and totals are in this currency's minor units (CRM-42).
        currency: (rec.currency as string) ?? 'INR',
        can_edit: rec.can_edit === true && !(kind === 'leads' && rec.status === 'converted'),
        can_see_cost: cost,
        // A line outside the catalogue has the person's own price, so it takes that right too.
        allow_free_lines: may_price && (await this.allowFree(client)),
        can_see_catalog: may_view,
        can_set_price: may_price,
        can_discount: may_discount,
        ...(await this.columnsFor(client, ctx, cost)),
      };
    }, ctx);
  }

  private shape(l: Record<string, any>, cost: boolean) {
    const net = Number(l.line_total_in_paise);
    const gross = Math.round(Number(l.quantity) * Number(l.unit_price_in_paise));
    const base = {
      id: l.id as string, product_id: l.product_id as string | null, name: l.name as string, description: l.description as string | null,
      unit: l.unit as string | null, hsn_sac_code: l.hsn_sac_code as string | null,
      quantity: Number(l.quantity), unit_price_in_paise: Number(l.unit_price_in_paise), discount_percent: Number(l.discount_percent),
      tax_rate: Number(l.tax_rate), gross_in_paise: gross, discount_in_paise: Number(l.discount_in_paise), line_total_in_paise: net,
      tax_in_paise: Number(l.tax_in_paise), total_in_paise: net + Number(l.tax_in_paise), position: l.position as number,
      has_photo: l.has_photo === true,
    };
    if (!cost) return base;
    const buy = l.purchase_price_in_paise === null ? null : Number(l.purchase_price_in_paise);
    return { ...base, purchase_price_in_paise: buy, margin_in_paise: buy === null ? null : net - Math.round(Number(l.quantity) * buy) };
  }

  /** Locks the record for a change: the person must be allowed to edit it. */
  private async lock(client: Q, kind: Kind, id: string) {
    const a = ALIAS[kind];
    const r = await client.query(`SELECT ${a}.id${kind === 'leads' ? `, ${a}.status` : ''} FROM ${TABLE[kind]} ${a} WHERE ${a}.id = $1 AND ${canEditSql(TABLE[kind], a)} FOR UPDATE`, [id]);
    if (!r.rows[0]) await refuseEdit(client, TABLE[kind], id, WHAT[kind]);
    if (kind === 'leads' && r.rows[0].status === 'converted') throw new BadRequestException('This lead was converted; its products are on the deal');
  }

  /**
   * Adds a line. A price other than the catalogue's, and a discount, need their rights (210); so does a line that is not in the catalogue,
   * whose price is always the person's own. With `copy` the line is an existing one that automation copies as it is: nobody sets a price then.
   * Only the server passes it; a request's body cannot.
   */
  async addLine(ctx: Ctx, kindRaw: string, id: string, body: Record<string, unknown>, copy = false) {
    const kind = cleanKind(kindRaw);
    const mayPrice = copy || (await hasRight(this.db, ctx, 'catalog_crm_price'));
    const mayDiscount = copy || (await hasRight(this.db, ctx, 'catalog_discount'));
    await this.db.transaction(async (client) => {
      await this.lock(client, kind, id);
      if (kind === 'items' && !(await client.query(`SELECT 1 FROM crm_items i JOIN crm_record_types t ON t.id = i.record_type_id WHERE i.id = $1 AND t.has_products`, [id])).rows.length) {
        throw new BadRequestException('This record type has no products. Turn products on in its settings first.');
      }
      let product: Record<string, any> | undefined;
      if (body?.product_id) {
        if (typeof body.product_id !== 'string' || !/^[0-9a-f-]{36}$/i.test(body.product_id)) throw new BadRequestException('Choose a product');
        const find = () => client.query(`SELECT id, name, description, unit, hsn_sac_code, price_in_paise, gst_rate, purchase_price_in_paise FROM products WHERE id = $1 AND is_active`, [body.product_id]);
        product = (await (copy ? withCompanyWide(client as never, find) : find())).rows[0];
        if (!product) throw new BadRequestException('That product does not exist');
      } else if (!(await this.allowFree(client))) {
        throw new BadRequestException('Choose a product from the catalogue. Your company does not allow other lines.');
      }
      // A record in another currency (CRM-42): the catalogue's ₹ prices are converted at today's rate, as Bitrix24 does.
      const currency = kind === 'items' ? 'INR' : (await client.query(`SELECT currency FROM ${TABLE[kind]} WHERE id = $1`, [id])).rows[0]?.currency ?? 'INR';
      if (product && currency !== 'INR') {
        const conv = (await client.query(
          `SELECT crm_convert($1::bigint, 'INR', $3, (now() AT TIME ZONE 'Asia/Kolkata')::date) AS price, crm_convert($2::bigint, 'INR', $3, (now() AT TIME ZONE 'Asia/Kolkata')::date) AS buy`,
          [product.price_in_paise ?? 0, product.purchase_price_in_paise, currency]
        )).rows[0];
        product = { ...product, price_in_paise: Number(conv.price), purchase_price_in_paise: conv.buy === null ? null : Number(conv.buy) };
      }
      const name = String((body?.name as string | undefined)?.trim() || product?.name || '').slice(0, 255);
      if (!name) throw new BadRequestException('Describe the item');
      const quantity = cleanQuantity(body?.quantity ?? 1);
      const price = cleanPrice(body?.unit_price_in_paise ?? product?.price_in_paise ?? 0);
      const discount = cleanDiscount(body?.discount_percent);
      if (!mayPrice && (!product || price !== Number(product.price_in_paise))) {
        throw new ForbiddenException(product ? 'Your role does not let you change the price. The line takes the price of the catalogue.' : 'Your role does not let you set prices. Choose a product from the catalogue.');
      }
      if (!mayDiscount && discount !== 0) throw new ForbiddenException('Your role does not let you give a discount');
      const tax = cleanTax(body?.tax_rate ?? product?.gst_rate ?? 0);
      const a = lineAmounts({ quantity, unit_price_in_paise: price, discount_percent: discount, tax_rate: tax });
      await client.query(
        `INSERT INTO record_products (tenant_id, ${FKEY[kind]}, product_id, name, description, unit, hsn_sac_code, quantity, unit_price_in_paise,
                                      discount_percent, tax_rate, discount_in_paise, line_total_in_paise, tax_in_paise, purchase_price_in_paise, position)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15,
                 COALESCE((SELECT max(position) + 1 FROM record_products WHERE ${FKEY[kind]} = $2), 0))`,
        [ctx.tenantId, id, product?.id ?? null, name, (body?.description as string | undefined)?.trim().slice(0, 1000) || product?.description || null,
         (body?.unit as string | undefined)?.trim().slice(0, 20) || product?.unit || null, product?.hsn_sac_code ?? null, quantity, price, discount, tax,
         a.discount, a.net, a.tax, product?.purchase_price_in_paise ?? null]
      );
      await refreshTotals(client, kind, id, ctx);
    }, ctx);
    return this.get(ctx, kind, id);
  }

  async updateLine(ctx: Ctx, kindRaw: string, id: string, lineId: string, body: Record<string, unknown>) {
    const kind = cleanKind(kindRaw);
    const allowed = ['name', 'description', 'unit', 'quantity', 'unit_price_in_paise', 'discount_percent', 'tax_rate', 'purchase_price_in_paise'];
    const unknown = Object.keys(body ?? {}).filter((k) => !allowed.includes(k));
    if (unknown.length) throw new BadRequestException(`Unknown field(s): ${unknown.join(', ')}`);
    if (body?.purchase_price_in_paise !== undefined) await requireRight(this.db, ctx, 'purchase_price', 'set the purchase price');
    await this.db.transaction(async (client) => {
      await this.lock(client, kind, id);
      const cur = (await client.query(`SELECT * FROM record_products WHERE id = $1 AND ${FKEY[kind]} = $2 FOR UPDATE`, [lineId, id])).rows[0];
      if (!cur) throw new NotFoundException('Line not found');
      const quantity = body.quantity !== undefined ? cleanQuantity(body.quantity) : Number(cur.quantity);
      const price = body.unit_price_in_paise !== undefined ? cleanPrice(body.unit_price_in_paise) : Number(cur.unit_price_in_paise);
      const discount = body.discount_percent !== undefined ? cleanDiscount(body.discount_percent) : Number(cur.discount_percent);
      if (price !== Number(cur.unit_price_in_paise)) await requireRightIn(client, 'catalog_crm_price', 'change the price on a record');
      if (discount !== Number(cur.discount_percent)) await requireRightIn(client, 'catalog_discount', 'give a discount');
      const tax = body.tax_rate !== undefined ? cleanTax(body.tax_rate) : Number(cur.tax_rate);
      // A line from the catalogue keeps its product's name; a free line can be renamed.
      const name = body.name !== undefined && !cur.product_id ? String(body.name).trim().slice(0, 255) : cur.name;
      if (!name) throw new BadRequestException('Describe the item');
      const a = lineAmounts({ quantity, unit_price_in_paise: price, discount_percent: discount, tax_rate: tax });
      await client.query(
        `UPDATE record_products SET name = $3, description = $4, unit = $5, quantity = $6, unit_price_in_paise = $7, discount_percent = $8, tax_rate = $9,
                discount_in_paise = $10, line_total_in_paise = $11, tax_in_paise = $12, purchase_price_in_paise = $13, updated_at = now()
          WHERE id = $1 AND ${FKEY[kind]} = $2`,
        [lineId, id, name, body.description !== undefined ? String(body.description ?? '').trim().slice(0, 1000) || null : cur.description,
         body.unit !== undefined ? String(body.unit ?? '').trim().slice(0, 20) || null : cur.unit, quantity, price, discount, tax, a.discount, a.net, a.tax,
         body.purchase_price_in_paise !== undefined ? (body.purchase_price_in_paise === null ? null : cleanPrice(body.purchase_price_in_paise)) : cur.purchase_price_in_paise]
      );
      await refreshTotals(client, kind, id, ctx);
    }, ctx);
    return this.get(ctx, kind, id);
  }

  async removeLine(ctx: Ctx, kindRaw: string, id: string, lineId: string) {
    const kind = cleanKind(kindRaw);
    await this.db.transaction(async (client) => {
      await this.lock(client, kind, id);
      const r = await client.query(`DELETE FROM record_products WHERE id = $1 AND ${FKEY[kind]} = $2 RETURNING id`, [lineId, id]);
      if (!r.rows.length) throw new NotFoundException('Line not found');
      await refreshTotals(client, kind, id, ctx);
    }, ctx);
    return this.get(ctx, kind, id);
  }

  /** The order of the lines: every line's id, once, in the new order. */
  async reorder(ctx: Ctx, kindRaw: string, id: string, ids: unknown) {
    const kind = cleanKind(kindRaw);
    if (!Array.isArray(ids) || ids.some((x) => typeof x !== 'string')) throw new BadRequestException('Send the lines in their new order');
    await this.db.transaction(async (client) => {
      await this.lock(client, kind, id);
      const have = (await client.query(`SELECT id FROM record_products WHERE ${FKEY[kind]} = $1`, [id])).rows.map((r) => r.id as string);
      if (have.length !== ids.length || new Set(ids).size !== ids.length || ids.some((x) => !have.includes(x as string))) throw new BadRequestException('Send every line once');
      await client.query(`UPDATE record_products r SET position = x.pos FROM unnest($1::uuid[]) WITH ORDINALITY AS x(id, pos) WHERE r.id = x.id AND r.${FKEY[kind]} = $2`, [ids, id]);
    }, ctx);
    return this.get(ctx, kind, id);
  }

  /** Back to "from products": the amount is the lines' total again and follows them. */
  async useProductsTotal(ctx: Ctx, kindRaw: string, id: string) {
    const kind = cleanKind(kindRaw);
    await this.db.transaction(async (client) => {
      await this.lock(client, kind, id);
      await client.query(`SELECT set_config('app.products_sync', 'on', true)`);
      await withCompanyWide(client as never, () => client.query(`UPDATE ${TABLE[kind]} SET ${MANUAL[kind]} = false WHERE id = $1`, [id]));
      await client.query(`SELECT set_config('app.products_sync', '', true)`);
      await refreshTotals(client, kind, id, ctx);
    }, ctx);
    return this.get(ctx, kind, id);
  }

  /** Which columns the person sees, and for everyone, the company's. */
  async getColumns(ctx: Ctx) {
    const cost = await hasRight(this.db, ctx, 'purchase_price');
    const can_apply = await hasRight(this.db, ctx, 'layout');
    return this.db.transaction(async (client) => ({
      ...(await this.columnsFor(client, ctx, cost)),
      available: (PRODUCT_COLUMNS as readonly string[]).filter((c) => cost || !COST_COLUMNS.includes(c)),
      can_apply,
    }), ctx);
  }

  private cleanColumns(v: unknown, cost: boolean): string[] {
    if (!Array.isArray(v) || v.length === 0) throw new BadRequestException('Choose at least one column');
    const cols = [...new Set(v.map(String))];
    if (cols.some((c) => !(PRODUCT_COLUMNS as readonly string[]).includes(c))) throw new BadRequestException('Unknown column');
    if (!cost && cols.some((c) => COST_COLUMNS.includes(c))) throw new ForbiddenException('You do not have permission to show the purchase price');
    if (!cols.includes('name')) cols.unshift('name');
    return cols;
  }

  /** Saves the person's own columns; with `everyone`, the company's layout, and everyone's own columns are cleared. `reset` goes back to the company's. */
  async saveColumns(ctx: Ctx, body: { columns?: unknown; everyone?: boolean; reset?: boolean }) {
    const cost = await hasRight(this.db, ctx, 'purchase_price');
    if (body?.reset) {
      await this.db.query(`DELETE FROM product_columns WHERE user_id = $1`, [ctx.userId], ctx);
      return this.getColumns(ctx);
    }
    const cols = this.cleanColumns(body?.columns, cost);
    if (body?.everyone) {
      await requireRight(this.db, ctx, 'layout', 'apply a layout to everyone');
      await this.db.query(`SELECT crm_apply_product_columns($1::jsonb)`, [JSON.stringify(cols)], ctx);
    } else {
      await this.db.query(
        `INSERT INTO product_columns (tenant_id, user_id, columns) VALUES ($1, $2, $3::jsonb)
         ON CONFLICT (tenant_id, COALESCE(user_id, '00000000-0000-0000-0000-000000000000'::uuid)) DO UPDATE SET columns = EXCLUDED.columns, updated_at = now()`,
        [ctx.tenantId, ctx.userId, JSON.stringify(cols)], ctx
      );
    }
    return this.getColumns(ctx);
  }
}
