import { isDeepStrictEqual } from 'node:util';
import { BadRequestException, Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';
import { buildUpdate } from '../common/db-helpers.js';
import { hasRight, requireRight, type Right } from '../common/access.js';
import { requestWho } from '../common/request-context.js';
import { cachedReads } from '../common/sheet.js';
import { CustomFieldsService } from '../custom-fields/custom-fields.service.js';
import { GST_SLABS } from '../common/gst.js';
import { UUID } from '../common/list-sql.js';
import { SectionsService, allSections, MAX_DEPTH, MAX_SECTIONS, pathOf, withInner, type Section } from './sections.service.js';
import { allPages, cleanFormat, customCell, exportFile, EXPORT_CAP, type Cell } from '../exports/table.js';

export const MAX_IMPORT = 5000;
/** What each right lets a person do, for the sentence that says no (210). The database refuses the same things by itself. */
const WHAT = {
  catalog_view: 'see the product catalogue',
  catalog_create: 'add products',
  catalog_edit: 'edit products',
  catalog_delete: 'delete products',
  catalog_price: 'change the selling price of products',
  catalog_import: 'import products',
  catalog_export: 'export products',
  purchase_price: 'set the purchase price',
} satisfies Partial<Record<Right, string>>;
/** A cell of a sheet as text. The database refuses a zero character, which a damaged file can hold. */
const cell = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v).replaceAll('\0', '').trim() : '');
const rupeesCell = (v: unknown, what: string): number | null => {
  const t = cell(v).replace(/^(₹|rs\.?|inr)\s*/i, '').replace(/[,\s]/g, '');
  if (!t) return null;
  if (!/^\d+(\.\d+)?$/.test(t)) throw new BadRequestException(`${what}: enter an amount in rupees`);
  return Math.round(Number(t) * 100);
};

/** The catalogue columns; the purchase price only for people with the right (CRM-09). */
const cols = (purchase: boolean) => `id, name, description, sku, hsn_sac_code, gst_rate, price_in_paise, unit, kind, is_active, created_at, section_id, custom, (photo_file_id IS NOT NULL) AS has_photo${purchase ? ', purchase_price_in_paise' : ''}`;

function cleanPurchase(v: unknown): number | null {
  if (v === undefined || v === null || v === '') return null;
  if (!Number.isInteger(v) || (v as number) < 0) throw new BadRequestException('Purchase price must be a whole number of paise, 0 or more');
  return v as number;
}

/** Goods or a service. Not said: a SAC, which always starts with 99, makes it a service. */
const kindOf = (kind: unknown, code: unknown) => (kind === 'goods' || kind === 'service' ? kind : String((code as string) ?? '').startsWith('99') ? 'service' : 'goods');

/** Checks product fields (CRM-09): price in paise, a real GST slab, HSN/SAC of 4 to 8 digits. */
function checkProduct(data: Record<string, unknown>, partial: boolean) {
  if (!partial || data.name !== undefined) {
    if (typeof data.name !== 'string' || !data.name.trim()) throw new BadRequestException('Product name is required');
  }
  if (!partial || data.price_in_paise !== undefined) {
    if (!Number.isInteger(data.price_in_paise) || (data.price_in_paise as number) < 0) {
      throw new BadRequestException('Price must be a whole number of paise, 0 or more');
    }
  }
  if (!partial || data.gst_rate !== undefined) {
    if (!GST_SLABS.includes(Number(data.gst_rate))) throw new BadRequestException('GST rate must be a valid slab (0, 5, 12, 18, 28, 40…)');
  }
  if (data.kind !== undefined && data.kind !== 'goods' && data.kind !== 'service') throw new BadRequestException('kind must be goods or service');
  if (data.hsn_sac_code !== undefined && data.hsn_sac_code !== null && data.hsn_sac_code !== '') {
    if (!/^[0-9]{4,8}$/.test(String(data.hsn_sac_code as string))) throw new BadRequestException('HSN/SAC code must be 4 to 8 digits');
  }
}

@Injectable()
export class ProductsService {
  private cf: CustomFieldsService;
  constructor(private db: DatabaseService, cf?: CustomFieldsService) {
    this.cf = cf ?? new CustomFieldsService(db);
  }

  /** Who the company's own fields are checked for: some are only for certain people (ADM-13). */
  private who = (tenantId: string) => ({ tenantId, userId: requestWho.getStore()?.userId });

  /** Refuses the person behind this request when none of their roles gives the right. */
  private need(tenantId: string, right: keyof typeof WHAT) {
    return requireRight(this.db, { tenantId }, right, WHAT[right]);
  }

  /** Products by name. `section` is a section's id (with the ones inside it) or "none"; `q` looks in the name, SKU, HSN/SAC and description. */
  async getProducts(tenantId: string, { skip = 0, take = 50, q, section }: { skip?: number; take?: number; q?: string; section?: string } = {}, purchase = false) {
    await this.need(tenantId, 'catalog_view');
    const params: unknown[] = [tenantId];
    let where = 'tenant_id = $1 AND is_active = true';
    const find = typeof q === 'string' ? q.replaceAll('\0', '').trim().slice(0, 200) : '';
    if (find) {
      params.push(`%${find.replace(/[\\%_]/g, '\\$&')}%`);
      where += ` AND (name ILIKE $${params.length} OR sku ILIKE $${params.length} OR hsn_sac_code ILIKE $${params.length} OR description ILIKE $${params.length})`;
    }
    if (section === 'none') where += ' AND section_id IS NULL';
    else if (section) {
      if (typeof section !== 'string' || !UUID.test(section)) throw new BadRequestException('That section does not exist');
      params.push(withInner((await this.sectionList(tenantId)) as Section[], section));
      where += ` AND section_id = ANY($${params.length}::uuid[])`;
    }
    const n = params.length;
    const result = await this.db.query(
      `SELECT ${cols(purchase)}
       FROM products WHERE ${where}
       ORDER BY name, id LIMIT $${n + 1} OFFSET $${n + 2}`,
      [...params, take, skip],
      { tenantId }
    );

    const countResult = await this.db.query(
      `SELECT COUNT(*) as count FROM products WHERE ${where}`,
      params,
      { tenantId }
    );

    return {
      products: result.rows.map(p => ({
        ...p,
        price_in_rupees: (parseInt(p.price_in_paise) / 100).toFixed(2),
      })),
      total: parseInt(countResult.rows[0].count),
    };
  }

  private sectionList(tenantId: string) {
    return allSections({ query: (sql) => this.db.query(sql, [], { tenantId }) });
  }
  /** The section a product goes in: null, or one of the company's own. */
  private sectionOf(tenantId: string, v: unknown) {
    return SectionsService.check({ query: (sql, params) => this.db.query(sql, params, { tenantId }) }, v);
  }

  async createProduct(
    tenantId: string,
    data: {
      name: string;
      description?: string;
      sku: string;
      hsn_sac_code?: string;
      gst_rate: number;
      price_in_paise: number;
      unit?: string;
      kind?: 'goods' | 'service';
      purchase_price_in_paise?: number | null;
      section_id?: string | null;
      custom?: Record<string, unknown>;
    },
    purchase = false
  ) {
    // A new product needs a price, so adding one includes setting it; changing it later is a right of its own.
    await this.need(tenantId, 'catalog_view');
    await this.need(tenantId, 'catalog_create');
    checkProduct(data as unknown as Record<string, unknown>, false);
    const cost = purchase ? cleanPurchase(data.purchase_price_in_paise) : null;
    const section = await this.sectionOf(tenantId, data.section_id ?? null);
    const { custom } = await this.cf.clean(this.who(tenantId), 'product', data.custom ?? undefined, { enforce: true });
    const sku = data.sku?.trim() || `SKU-${Date.now().toString(36).toUpperCase()}`;
    const result = await this.db.query(
      `INSERT INTO products (tenant_id, name, description, sku, hsn_sac_code, gst_rate, price_in_paise, unit, purchase_price_in_paise, section_id, custom, kind)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       RETURNING ${cols(purchase)}`,
      [
        tenantId,
        data.name.trim(),
        data.description || null,
        sku,
        data.hsn_sac_code || null,
        data.gst_rate,
        data.price_in_paise,
        data.unit || 'piece',
        cost,
        section,
        JSON.stringify(custom),
        kindOf(data.kind, data.hsn_sac_code),
      ],
      { tenantId }
    );

    const product = result.rows[0];
    return {
      ...product,
      price_in_rupees: (parseInt(product.price_in_paise) / 100).toFixed(2),
    };
  }

  async getProduct(tenantId: string, productId: string, purchase = false) {
    await this.need(tenantId, 'catalog_view');
    const result = await this.db.query(
      `SELECT ${cols(purchase)}
       FROM products WHERE id = $1`,
      [productId],
      { tenantId }
    );

    if (result.rows.length === 0) return null;
    const product = result.rows[0];
    return {
      ...product,
      price_in_rupees: (parseInt(product.price_in_paise) / 100).toFixed(2),
    };
  }

  async updateProduct(
    tenantId: string,
    productId: string,
    data: Partial<{
      name: string;
      description: string;
      sku: string;
      hsn_sac_code: string;
      gst_rate: number;
      price_in_paise: number;
      unit: string;
      kind: 'goods' | 'service';
      is_active: boolean;
      purchase_price_in_paise: number | null;
      section_id: string | null;
      custom: Record<string, unknown>;
    }>,
    purchase = false
  ) {
    checkProduct(data as Record<string, unknown>, true);
    if (!purchase) delete data.purchase_price_in_paise;
    else if (data.purchase_price_in_paise !== undefined) data.purchase_price_in_paise = cleanPurchase(data.purchase_price_in_paise) as number;
    if (data.section_id !== undefined) data.section_id = await this.sectionOf(tenantId, data.section_id);
    // Read before the change is put together: custom values are added to the ones the product has.
    await this.need(tenantId, 'catalog_view');
    const cur = (await this.db.query(`SELECT * FROM products WHERE id = $1`, [productId], { tenantId })).rows[0];
    if (!cur) return null;
    const { custom: sent, ...rest } = data;
    const own = sent === undefined ? null : (await this.cf.clean(this.who(tenantId), 'product', sent, { existing: cur.custom, enforce: true })).custom;
    const update = buildUpdate({ ...rest, ...(own ? { custom: JSON.stringify(own) } : {}) }, [
      'name', 'description', 'sku', 'hsn_sac_code', 'gst_rate', 'price_in_paise', 'unit', 'kind', 'is_active', 'section_id', 'custom', ...(purchase ? ['purchase_price_in_paise'] : []),
    ]);
    const fields = update.fields;
    const values: unknown[] = [productId, ...update.values];

    // Judged by what really changes: the form sends every field, also the ones left as they were.
    const differs = (k: string) => {
      if (k === 'custom') return own !== null && !isDeepStrictEqual(own, cur.custom);
      const v = (data as Record<string, unknown>)[k];
      if (v === undefined) return false;
      if (k === 'gst_rate') return Number(v) !== Number(cur[k]);
      return (v === '' ? null : v) !== (cur[k] === '' ? null : cur[k]);
    };
    if (cur.is_active && data.is_active === false) await this.need(tenantId, 'catalog_delete');
    if (differs('price_in_paise')) await this.need(tenantId, 'catalog_price');
    if (['name', 'description', 'sku', 'hsn_sac_code', 'gst_rate', 'unit', 'kind', 'section_id', 'custom'].some(differs) || (!cur.is_active && data.is_active)) await this.need(tenantId, 'catalog_edit');
    // Nothing sent, or everything as it was: there is nothing to write.
    if (!Object.keys(data).some(differs)) return this.getProduct(tenantId, productId, purchase);

    const result = await this.db.query(
      `UPDATE products SET ${fields.join(', ')}, updated_at = now() WHERE id = $1
       RETURNING ${cols(purchase)}`,
      values,
      { tenantId }
    );

    if (result.rows.length === 0) return null;
    const product = result.rows[0];
    return {
      ...product,
      price_in_rupees: (parseInt(product.price_in_paise) / 100).toFixed(2),
    };
  }

  async deleteProduct(tenantId: string, productId: string) {
    await this.need(tenantId, 'catalog_delete');
    const result = await this.db.query(
      `UPDATE products SET is_active = false, updated_at = now() WHERE id = $1 RETURNING id`,
      [productId],
      { tenantId }
    );

    return result.rows.length > 0;
  }

  /** The catalogue as a file, Excel or CSV, which an import reads back. The purchase price only for people with that right. */
  async exportFile(tenantId: string, raw: Record<string, unknown>, purchase = false) {
    const format = cleanFormat(raw?.format);
    await this.need(tenantId, 'catalog_export');
    const sections = (await this.sectionList(tenantId)) as Section[];
    // The list's own search and section, so the file holds what the screen shows.
    const { rows, total } = await allPages(2000, async (skip) => {
      const r = await this.getProducts(tenantId, { skip, take: 2000, q: raw?.q as string, section: raw?.section as string }, purchase);
      return { rows: r.products, total: r.total };
    });
    const fields = (await this.cf.list(this.who(tenantId), 'product')).fields.filter((d) => d.type !== 'record');
    const people = fields.some((d) => d.type === 'person')
      ? new Map((await this.db.query(`SELECT id, COALESCE(full_name, email) AS name FROM tenant_members()`, [], { tenantId })).rows.map((r) => [r.id as string, r.name as string]))
      : new Map<string, string>();
    const header = ['Name', 'Type', 'SKU', 'HSN/SAC', 'Unit', 'Price', 'GST %', 'Description', 'Section', ...(purchase ? ['Purchase price'] : []), ...fields.map((d) => d.label)];
    const cells = (p: Record<string, any>): Cell[] => [p.name, p.kind === 'service' ? 'Service' : 'Goods', p.sku, p.hsn_sac_code, p.unit, { amount: p.price_in_paise }, Number(p.gst_rate), p.description, pathOf(sections, p.section_id), ...(purchase ? [{ amount: p.purchase_price_in_paise }] : []), ...fields.map((d) => customCell(d, p, people, new Map()))];
    return { ...(await exportFile(format, 'products', 'Products', header, rows.map(cells))), rows: rows.length, matching: total, truncated: total > EXPORT_CAP };
  }

  /**
   * Adds products from a sheet (CRM-09). Each row is checked like a product typed on the form; one that cannot go in is named with the
   * reason and the rest go in. A row whose SKU is already in the catalogue is left out, so the same file can be brought in twice.
   */
  async importRows(tenantId: string, body: { rows?: unknown }, purchase = false) {
    await this.need(tenantId, 'catalog_import');
    await this.need(tenantId, 'catalog_view');
    await this.need(tenantId, 'catalog_create');
    const rows = Array.isArray(body?.rows) ? (body.rows as Record<string, unknown>[]) : [];
    if (!rows.length) throw new BadRequestException('The file has no rows');
    const mayEdit = await hasRight(this.db, { tenantId }, 'catalog_edit');
    if (rows.length > MAX_IMPORT) throw new BadRequestException(`Import at most ${MAX_IMPORT.toLocaleString('en-IN')} rows at a time`);
    return this.db.transaction(async (client) => {
      await client.query(`SELECT pg_advisory_xact_lock(hashtext('product_sections:' || $1))`, [tenantId]);
      const skus = new Set((await client.query(`SELECT lower(sku) AS s FROM products WHERE is_active`)).rows.map((r) => r.s as string));
      const errors: { row: number; message: string }[] = [];
      const skipped: { row: number; name: string }[] = [];
      const good: Record<string, unknown>[] = [];
      const sections = await allSections(client);
      const byPath = new Map(sections.map((s) => [pathOf(sections, s.id).toLowerCase(), s.id]));
      /** "Sarees / Silk": the section with this path, made when it is new and the person may change sections. */
      const sectionFor = async (v: string): Promise<string | null> => {
        const names = v.split('/').map((x) => x.trim().replace(/\s+/g, ' ')).filter(Boolean);
        if (!names.length) return null;
        const whole = byPath.get(names.join(' / ').toLowerCase());
        if (whole) return whole;
        if (!mayEdit) throw new BadRequestException(`There is no section “${names.join(' / ')}”`);
        if (names.length > MAX_DEPTH) throw new BadRequestException(`Sections can be at most ${MAX_DEPTH} deep`);
        if (names.some((x) => x.length > 80)) throw new BadRequestException('Section names are at most 80 characters');
        let parent: string | null = null;
        for (let i = 1; i <= names.length; i++) {
          const key = names.slice(0, i).join(' / ').toLowerCase();
          let id = byPath.get(key);
          if (!id) {
            if (byPath.size >= MAX_SECTIONS) throw new BadRequestException(`A catalogue can have up to ${MAX_SECTIONS} sections`);
            id = (await client.query(`INSERT INTO product_sections (tenant_id, parent_id, name) VALUES ($1, $2, $3) RETURNING id`, [tenantId, parent, names[i - 1]])).rows[0].id as string;
            byPath.set(key, id);
          }
          parent = id;
        }
        return parent;
      };
      const stamp = Date.now().toString(36).toUpperCase();
      const who = this.who(tenantId);
      const defs = await this.cf.defs(tenantId, 'product', client);
      const q = cachedReads(client);
      for (const [i, r] of rows.entries()) {
        const row = i + 2;
        try {
          const cost = cell(r?.purchase_price);
          if (cost && !purchase) throw new BadRequestException('You do not have permission to set the purchase price. Leave that column out');
          const gst = cell(r?.gst).replace('%', '').trim();
          const p = {
            name: cell(r?.name).slice(0, 255), description: cell(r?.description) || null, sku: cell(r?.sku), unit: cell(r?.unit).slice(0, 20) || 'piece',
            hsn_sac_code: cell(r?.hsn) || null, gst_rate: gst === '' ? 0 : Number(gst), price_in_paise: rupeesCell(r?.price, 'Price'), purchase_price_in_paise: rupeesCell(cost, 'Purchase price'),
          };
          const type = cell(r?.kind).toLowerCase();
          if (type && !['goods', 'product', 'service'].includes(type)) throw new BadRequestException('Type is Goods or Service');
          if (p.price_in_paise === null) throw new BadRequestException('Price is empty');
          if (p.sku.length > 50) throw new BadRequestException('SKU can have at most 50 characters');
          checkProduct(p, false);
          if (p.sku && skus.has(p.sku.toLowerCase())) {
            skipped.push({ row, name: p.name });
            continue;
          }
          const { custom } = await this.cf.clean(who, 'product', (r?.custom ?? {}) as Record<string, unknown>, { lenient: true, enforce: true, q, defs });
          const section_id = await sectionFor(cell(r?.section));
          if (p.sku) skus.add(p.sku.toLowerCase());
          good.push({ ...p, kind: kindOf(type === 'product' ? 'goods' : type, p.hsn_sac_code), custom, section_id, sku: p.sku || `SKU-${stamp}-${row}` });
        } catch (err) {
          if (!(err instanceof BadRequestException)) throw err;
          errors.push({ row, message: err.message });
        }
      }
      if (good.length) {
        await client.query(
          `INSERT INTO products (tenant_id, name, description, sku, hsn_sac_code, gst_rate, price_in_paise, unit, purchase_price_in_paise, section_id, custom, kind)
           SELECT $1, x.name, x.description, x.sku, x.hsn_sac_code, x.gst_rate, x.price_in_paise, x.unit, x.purchase_price_in_paise, x.section_id, x.custom, x.kind
             FROM jsonb_to_recordset($2::jsonb) AS x(name text, description text, sku text, hsn_sac_code text, gst_rate numeric, price_in_paise bigint, unit text, purchase_price_in_paise bigint, section_id uuid, custom jsonb, kind text)`,
          [tenantId, JSON.stringify(good)]
        );
      }
      return { created: good.length, skipped, errors };
    }, { tenantId });
  }
}
