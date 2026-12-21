import { BadRequestException, Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';
import { buildUpdate } from '../common/db-helpers.js';

const GST_SLABS = [0, 0.1, 0.25, 1, 1.5, 3, 5, 6, 7.5, 12, 18, 28, 40];

/** The catalogue columns; the purchase price only for people with the right (CRM-09). */
const cols = (purchase: boolean) => `id, name, description, sku, hsn_sac_code, gst_rate, price_in_paise, unit, is_active, created_at${purchase ? ', purchase_price_in_paise' : ''}`;

function cleanPurchase(v: unknown): number | null {
  if (v === undefined || v === null || v === '') return null;
  if (!Number.isInteger(v) || (v as number) < 0) throw new BadRequestException('Purchase price must be a whole number of paise, 0 or more');
  return v as number;
}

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
  if (data.hsn_sac_code !== undefined && data.hsn_sac_code !== null && data.hsn_sac_code !== '') {
    if (!/^[0-9]{4,8}$/.test(String(data.hsn_sac_code as string))) throw new BadRequestException('HSN/SAC code must be 4 to 8 digits');
  }
}

@Injectable()
export class ProductsService {
  constructor(private db: DatabaseService) {}

  async getProducts(tenantId: string, { skip = 0, take = 50 } = {}, purchase = false) {
    const result = await this.db.query(
      `SELECT ${cols(purchase)}
       FROM products WHERE tenant_id = $1 AND is_active = true
       ORDER BY name LIMIT $2 OFFSET $3`,
      [tenantId, take, skip],
      { tenantId }
    );

    const countResult = await this.db.query(
      `SELECT COUNT(*) as count FROM products WHERE tenant_id = $1 AND is_active = true`,
      [tenantId],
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
      purchase_price_in_paise?: number | null;
    },
    purchase = false
  ) {
    checkProduct(data as unknown as Record<string, unknown>, false);
    const cost = purchase ? cleanPurchase(data.purchase_price_in_paise) : null;
    const sku = data.sku?.trim() || `SKU-${Date.now().toString(36).toUpperCase()}`;
    const result = await this.db.query(
      `INSERT INTO products (tenant_id, name, description, sku, hsn_sac_code, gst_rate, price_in_paise, unit, purchase_price_in_paise)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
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
      is_active: boolean;
      purchase_price_in_paise: number | null;
    }>,
    purchase = false
  ) {
    checkProduct(data as Record<string, unknown>, true);
    if (!purchase) delete data.purchase_price_in_paise;
    else if (data.purchase_price_in_paise !== undefined) data.purchase_price_in_paise = cleanPurchase(data.purchase_price_in_paise) as number;
    const update = buildUpdate(data, [
      'name', 'description', 'sku', 'hsn_sac_code', 'gst_rate', 'price_in_paise', 'unit', 'is_active', ...(purchase ? ['purchase_price_in_paise'] : []),
    ]);
    const fields = update.fields;
    const values: unknown[] = [productId, ...update.values];

    if (fields.length === 0) {
      return this.getProduct(tenantId, productId, purchase);
    }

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
    const result = await this.db.query(
      `UPDATE products SET is_active = false, updated_at = now() WHERE id = $1 RETURNING id`,
      [productId],
      { tenantId }
    );

    return result.rows.length > 0;
  }
}
