import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  NotFoundException,
} from '@nestjs/common';

/**
 * Errors RAISEd by our own SQL functions carry a message meant for people.
 * Turn them into the matching HTTP error; anything else is rethrown unchanged.
 */
export function pgToHttp(err: unknown): unknown {
  const e = err as { code?: string; message?: string; where?: string };
  if (err instanceof HttpException || !e?.code || !e.where?.includes('PL/pgSQL')) return err;
  switch (e.code) {
    case '42501':
      return new ForbiddenException(e.message);
    case 'P0002':
      return new NotFoundException(e.message);
    case '53400':
      // Plan limit reached (seats, admins): PRD "limit reached" state.
      return new HttpException({ statusCode: 402, message: e.message, limit: true }, HttpStatus.PAYMENT_REQUIRED);
    case '22023':
      return new BadRequestException(e.message);
    default:
      return err;
  }
}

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

const LINKABLE = ['companies', 'contacts', 'deals', 'leads', 'invoices', 'pipelines', 'products'] as const;

/**
 * Foreign keys are checked by Postgres without row-level security, so a guessed
 * id from another company would be accepted. Call this before saving a link:
 * it only finds rows the current company can see.
 */
export async function assertLinked(
  db: { query: (sql: string, params: unknown[], ctx: { tenantId: string }) => Promise<{ rows: unknown[] }> },
  tenantId: string,
  table: (typeof LINKABLE)[number],
  id: string | null | undefined,
  what: string
) {
  if (!id) return;
  if (!LINKABLE.includes(table)) throw new Error(`Unknown table ${table}`);
  const r = await db.query(`SELECT 1 FROM ${table} WHERE id = $1`, [id], { tenantId });
  if (r.rows.length === 0) throw new BadRequestException(`That ${what} does not exist`);
}
