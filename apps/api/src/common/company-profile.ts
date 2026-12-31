import { BadRequestException } from '@nestjs/common';
import { cleanPan, cleanStateCode, parseGstin } from './gst.js';

/** A UPI ID looks like name@bank. */
function cleanUpi(v: unknown): string | null {
  if (v === undefined || v === null || v === '') return null;
  const u = typeof v === 'string' ? v.trim() : '';
  if (!/^[a-zA-Z0-9._-]{2,256}@[a-zA-Z]{2,64}$/.test(u)) throw new BadRequestException('UPI ID should look like sharmatextiles@okhdfcbank');
  return u;
}

/** Checks what a company of ours prints (SET-01, CRM-11): the main one's profile, and each further one. The state and PAN are inside the GSTIN. */
export function cleanProfile(body: Record<string, unknown> | undefined) {
  const b = body ?? {};
  const { gstin, state: fromGstin } = parseGstin(b.gstin);
  const text = (k: string) => (typeof b[k] === 'string' ? (b[k] as string).trim() : '') || null;
  const email = text('email');
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new BadRequestException('Enter a valid email');
  const website = text('website');
  if (website && (website.length > 200 || !/^(https?:\/\/)?[^\s\/.]+(\.[^\s\/.]+)+(\/\S*)?$/i.test(website))) throw new BadRequestException('Enter a website like www.example.in');
  return {
    name: text('name'), gstin, state: fromGstin ?? cleanStateCode(b.state), address: text('address'), phone: text('phone'), email,
    pan: gstin ? gstin.slice(2, 12) : cleanPan(b.pan), bank_details: text('bank_details'), invoice_terms: text('invoice_terms'), upi_id: cleanUpi(b.upi_id), website,
  };
}
