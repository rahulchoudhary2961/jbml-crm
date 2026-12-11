import { BadRequestException, NotFoundException } from '@nestjs/common';

/**
 * Normalise an Indian phone number to E.164 (+91XXXXXXXXXX).
 * Accepts 10 digits, a leading 0 (trunk prefix) or a leading 91 / +91.
 * Returns null when the number is not a valid Indian mobile/landline length.
 */
export function normalizePhone(phone?: string | null): string | null {
  if (!phone) return null;
  let digits = phone.replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
  if (digits.length === 10) return `+91${digits}`;
  if (digits.length === 12 && digits.startsWith('91')) return `+${digits}`;
  return null;
}

export function normalizeLowercase(value?: string | null): string | null {
  return value ? value.trim().toLowerCase() : null;
}

/**
 * Build the SET clause of an UPDATE from a request body.
 * Only columns listed in `allowed` can be written; any other key is rejected,
 * so request bodies can never inject SQL through column names.
 * Placeholders start at `firstParam` (the caller usually binds the row id as $1).
 */
export function buildUpdate(
  data: Record<string, unknown> | null | undefined,
  allowed: readonly string[],
  firstParam = 2
): { fields: string[]; values: unknown[] } {
  const body = data ?? {};
  const unknown = Object.keys(body).filter((k) => !allowed.includes(k));
  if (unknown.length > 0) {
    throw new BadRequestException(`Unknown field(s): ${unknown.join(', ')}`);
  }

  const fields: string[] = [];
  const values: unknown[] = [];
  let n = firstParam;
  for (const key of allowed) {
    const value = body[key];
    if (value === undefined) continue;
    fields.push(`${key} = $${n++}`);
    values.push(value);
  }
  return { fields, values };
}

/** Throw a 404 when a lookup came back empty. */
export function found<T>(value: T | null | undefined, what = 'Record'): T {
  if (value === null || value === undefined) {
    throw new NotFoundException(`${what} not found`);
  }
  return value;
}
