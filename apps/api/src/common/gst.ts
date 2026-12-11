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
