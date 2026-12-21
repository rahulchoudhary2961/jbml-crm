import type { PoolClient } from 'pg';
import type { DocLine } from './model.js';

/**
 * The lines a document made from a deal prints. This is the ONE place that reads them.
 *
 * Today a deal holds no product lines, so this returns the deal itself as a single line (its name, quantity 1, its value, no GST).
 * Replace with the deal's product lines when they exist: map each to name, HSN/SAC, quantity, unit, rate, GST rate and amount (paise).
 */
export async function dealDocumentLines(client: Pick<PoolClient, 'query'>, dealId: string): Promise<DocLine[]> {
  const deal = (await client.query(`SELECT name, value FROM deals WHERE id = $1`, [dealId])).rows[0];
  if (!deal) return [];
  const value = Number(deal.value ?? 0);
  return [{ description: String(deal.name), hsn: null, quantity: 1, unit: null, rate: value, gstRate: 0, amount: value }];
}

/**
 * GST on lines for a deal, by the rule invoices use: the same state as the seller (or no state known) splits into CGST and SGST,
 * another state is IGST; rounding per line, the half of an odd paise goes to SGST.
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
