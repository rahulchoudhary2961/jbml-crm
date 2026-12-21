import { BadRequestException } from '@nestjs/common';

/** GST state codes (first two digits of a GSTIN). */
export const GST_STATES: Record<string, string> = {
  '01': 'Jammu and Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh',
  '05': 'Uttarakhand', '06': 'Haryana', '07': 'Delhi', '08': 'Rajasthan', '09': 'Uttar Pradesh',
  '10': 'Bihar', '11': 'Sikkim', '12': 'Arunachal Pradesh', '13': 'Nagaland', '14': 'Manipur',
  '15': 'Mizoram', '16': 'Tripura', '17': 'Meghalaya', '18': 'Assam', '19': 'West Bengal',
  '20': 'Jharkhand', '21': 'Odisha', '22': 'Chhattisgarh', '23': 'Madhya Pradesh', '24': 'Gujarat',
  '26': 'Dadra and Nagar Haveli and Daman and Diu', '27': 'Maharashtra', '29': 'Karnataka',
  '30': 'Goa', '31': 'Lakshadweep', '32': 'Kerala', '33': 'Tamil Nadu', '34': 'Puducherry',
  '35': 'Andaman and Nicobar Islands', '36': 'Telangana', '37': 'Andhra Pradesh', '38': 'Ladakh',
};

const GSTIN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const PAN = /^[A-Z]{5}[0-9]{4}[A-Z]$/;

/** Checks a GSTIN (15 characters, CRM-08) and returns it with its state code. */
export function parseGstin(value: unknown): { gstin: string | null; state: string | null } {
  if (value === undefined || value === null || value === '') return { gstin: null, state: null };
  if (typeof value !== 'string') throw new BadRequestException('GSTIN must be text');
  const g = value.trim().toUpperCase();
  if (!GSTIN.test(g)) throw new BadRequestException('GSTIN must be 15 characters, like 27AAPFU0939F1ZV');
  const state = g.slice(0, 2);
  if (!GST_STATES[state]) throw new BadRequestException(`GSTIN starts with ${state}, which is not a GST state code`);
  return { gstin: g, state };
}

export function cleanPan(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  const p = String(value as string).trim().toUpperCase();
  if (!PAN.test(p)) throw new BadRequestException('PAN must be 10 characters, like AAPFU0939F');
  return p;
}

export function cleanStateCode(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  const s = String(value as string).trim().padStart(2, '0');
  if (!GST_STATES[s]) throw new BadRequestException('Choose a valid state');
  return s;
}

/** The GST rates a line may have (CRM-09). */
export const GST_SLABS = [0, 0.1, 0.25, 1, 1.5, 3, 5, 6, 7.5, 12, 18, 28, 40];

/**
 * The GST on an amount, split the way an invoice shows it: same state (or unknown) is CGST plus SGST, another state is IGST.
 * One rule for quotes, invoices and the products on deals and leads, so their totals agree to the paisa.
 */
export function gstSplit(netInPaise: number, gstRate: number, placeOfSupply?: string | null, tenantState?: string | null) {
  const gstAmountInPaise = Math.round((netInPaise * gstRate) / 100);
  let cgst = 0,
    sgst = 0,
    igst = 0;
  if (!placeOfSupply || !tenantState || placeOfSupply === tenantState) {
    cgst = Math.round(gstAmountInPaise / 2);
    sgst = gstAmountInPaise - cgst;
  } else {
    igst = gstAmountInPaise;
  }
  return { cgst, sgst, igst };
}

/**
 * One line's amounts in paise. gross = round(quantity x price); the discount is a percent of the gross, rounded; net is what is left;
 * tax is the rate on the net, rounded. Tax is added, never included in the price.
 */
export function lineAmounts(line: { quantity: number; unit_price_in_paise: number; discount_percent?: number; tax_rate?: number }) {
  const gross = Math.round(Number(line.quantity) * Number(line.unit_price_in_paise));
  const discount = Math.round((gross * Number(line.discount_percent ?? 0)) / 100);
  const net = gross - discount;
  const tax = Math.round((net * Number(line.tax_rate ?? 0)) / 100);
  return { gross, discount, net, tax, total: net + tax };
}

/** A document's totals from its lines' (net, rate), with the tax split by place of supply. */
export function documentTotals(lines: { net: number; tax_rate: number }[], placeOfSupply?: string | null, tenantState?: string | null) {
  let subtotal = 0, cgst = 0, sgst = 0, igst = 0;
  for (const l of lines) {
    subtotal += l.net;
    const t = gstSplit(l.net, l.tax_rate, placeOfSupply, tenantState);
    cgst += t.cgst;
    sgst += t.sgst;
    igst += t.igst;
  }
  const tax = cgst + sgst + igst;
  return { subtotal, cgst, sgst, igst, tax, total: subtotal + tax };
}
