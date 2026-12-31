import type { PoolClient } from 'pg';
import type { DocLine } from './model.js';

/**
 * The lines a document made from a deal prints. This is the ONE place that reads them.
 *
 * A deal's product lines (record_products, CRM-09) print one by one, with their own GST rate and amount. A deal with no product lines
 * prints as a single line: its name, quantity 1, and its value with no GST, as before. `kind` keeps only goods or only services (CRM-40);
 * a deal with no such product line then has none.
 */
export async function dealDocumentLines(client: Pick<PoolClient, 'query'>, dealId: string, kind: 'all' | 'goods' | 'service' = 'all'): Promise<DocLine[]> {
  const lines = (
    await client.query(
      // Documents print in rupees; a deal in another currency (CRM-42) prints at today's rate (IST), as a quote made from it would.
      `SELECT p.name, p.hsn_sac_code, p.quantity, p.unit, p.tax_rate,
              crm_to_inr(p.unit_price_in_paise, d.currency, (now() AT TIME ZONE 'Asia/Kolkata')::date) AS unit_price_in_paise,
              crm_to_inr(p.line_total_in_paise, d.currency, (now() AT TIME ZONE 'Asia/Kolkata')::date) AS line_total_in_paise
         FROM record_products p JOIN deals d ON d.id = p.deal_id WHERE p.deal_id = $1 AND ($2 = 'all' OR crm_line_kind(p.product_id, p.hsn_sac_code) = $2) ORDER BY p.position, p.created_at`,
      [dealId, kind]
    )
  ).rows;
  if (lines.length > 0) {
    return lines.map((l) => ({
      description: String(l.name),
      hsn: l.hsn_sac_code ?? null,
      quantity: Number(l.quantity),
      unit: l.unit ?? null,
      rate: Number(l.unit_price_in_paise),
      gstRate: Number(l.tax_rate),
      amount: Number(l.line_total_in_paise),
    }));
  }
  if (kind !== 'all') return [];
  const deal = (await client.query(`SELECT name, crm_to_inr(value, currency, (now() AT TIME ZONE 'Asia/Kolkata')::date) AS value FROM deals WHERE id = $1`, [dealId])).rows[0];
  if (!deal) return [];
  const value = Number(deal.value ?? 0);
  return [{ description: String(deal.name), hsn: null, quantity: 1, unit: null, rate: value, gstRate: 0, amount: value }];
}

/**
 * GST on lines for a deal, by the rule invoices use: the same state as the seller (or no state known) splits into CGST and SGST,
 * another state is IGST; rounding per line, the half of an odd paise goes to SGST. Lines that already carry their tax (product lines
 * from the same maths as quotes) are not taxed a second time: the tax is then the stored line tax, split the same way.
 */
export function dealTotals(lines: DocLine[], placeState: string | null, sellerState: string | null) {
  let subtotal = 0, cgst = 0, sgst = 0, igst = 0;
  for (const l of lines) {
    subtotal += l.amount;
    const tax = Math.round((l.amount * l.gstRate) / 100);
    if (!placeState || !sellerState || placeState === sellerState) {
      const c = Math.round(tax / 2);
      cgst += c;
      sgst += tax - c;
    } else igst += tax;
  }
  const tax = cgst + sgst + igst;
  return { subtotal, cgst, sgst, igst, tax, total: subtotal + tax };
}
