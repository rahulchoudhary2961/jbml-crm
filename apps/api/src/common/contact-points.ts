import { BadRequestException } from '@nestjs/common';
import { normalizePhone } from './db-helpers.js';

/** The kinds of phone number and email a person can have, as on Bitrix24's lead and contact forms. */
export const POINT_TYPES = ['work', 'mobile', 'home', 'other'] as const;
export type PointType = (typeof POINT_TYPES)[number];
export type Point = { value: string; type: PointType };
export const MAX_POINTS = 10;

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Checks a list of phone numbers or emails sent by a form or the API (CRM-28) and returns it clean:
 * trimmed, typed, without blanks or repeats of the same number (formatting ignored). The first entry is
 * the primary one. `strict` also rejects numbers that are not 10-digit Indian numbers and emails without
 * a proper shape; leads stay lenient, as they always were, because enquiries arrive messy.
 */
export function cleanPoints(input: unknown, kind: 'phone' | 'email', strict: boolean): Point[] {
  if (input === null || input === undefined) return [];
  if (!Array.isArray(input)) throw new BadRequestException(`${kind === 'phone' ? 'Phone numbers' : 'Emails'} must be a list`);
  if (input.length > MAX_POINTS) throw new BadRequestException(`Add at most ${MAX_POINTS} ${kind === 'phone' ? 'phone numbers' : 'emails'}`);
  const out: Point[] = [];
  const seen = new Set<string>();
  for (const raw of input) {
    const item = typeof raw === 'string' ? { value: raw } : (raw as { value?: unknown; type?: unknown });
    const value = typeof item?.value === 'string' ? item.value.trim() : '';
    if (!value) continue;
    if (value.length > 100) throw new BadRequestException(`That ${kind === 'phone' ? 'phone number' : 'email'} is too long`);
    const type = (item as { type?: unknown }).type ?? 'work';
    if (!(POINT_TYPES as readonly string[]).includes(type as string)) throw new BadRequestException(`A ${kind} type must be one of: ${POINT_TYPES.join(', ')}`);
    if (kind === 'phone' && strict && !normalizePhone(value)) throw new BadRequestException('Enter a 10-digit Indian phone number');
    if (kind === 'email' && strict && !EMAIL.test(value)) throw new BadRequestException('Enter a valid email address');
    // The same number in another format is the same number.
    const key = kind === 'phone' ? (normalizePhone(value) ?? value.toLowerCase()) : value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ value, type: type as PointType });
  }
  return out;
}

/** Match forms of a list's entries, as the database keeps them in lead_point_keys and contact_point_keys. */
export const phoneNorms = (points: Point[]) => [...new Set(points.map((p) => normalizePhone(p.value)).filter((n): n is string => !!n))];
export const emailNorms = (points: Point[]) => [...new Set(points.map((p) => p.value.trim().toLowerCase()).filter(Boolean))];

/** Joins several people's lists into one when records merge: first list first, repeats dropped, at most MAX_POINTS kept. */
export function mergePoints(lists: Point[][], kind: 'phone' | 'email'): Point[] {
  const out: Point[] = [];
  const seen = new Set<string>();
  for (const p of lists.flat()) {
    const value = typeof p?.value === 'string' ? p.value.trim() : '';
    if (!value) continue;
    const key = kind === 'phone' ? (normalizePhone(value) ?? value.toLowerCase()) : value.toLowerCase();
    if (seen.has(key) || out.length >= MAX_POINTS) continue;
    seen.add(key);
    out.push({ value, type: (POINT_TYPES as readonly string[]).includes(p.type) ? p.type : 'work' });
  }
  return out;
}
