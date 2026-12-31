import { BadRequestException } from '@nestjs/common';
import { writtenDate } from '../custom-fields/custom-fields.service.js';

type Q = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> };

/** The most rows one import takes. */
export const MAX_ROWS = 5000;
/** What people write in a cell that has nothing in it. */
export const NOTHING = /^(-+|—|n\/?a|nil|none)$/i;

/** A cell of a sheet as text. The database refuses a zero character, which a damaged file can hold. */
export const cell = (v: unknown): string => (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? String(v).replaceAll('\0', '').trim() : '');
/** Text cut to the length of its column, not in the middle of a character. */
export const cut = (v: string, max: number): string => v.slice(0, max).replace(/[\uD800-\uDBFF]$/, '').trim();

export function sheetRows(body: { rows?: unknown } | undefined): Record<string, unknown>[] {
  const rows = Array.isArray(body?.rows) ? (body.rows as Record<string, unknown>[]) : [];
  if (!rows.length) throw new BadRequestException('The file has no rows');
  if (rows.length > MAX_ROWS) throw new BadRequestException(`Import at most ${MAX_ROWS.toLocaleString('en-IN')} rows at a time`);
  return rows;
}

/** An amount as people write it ("₹1,25,000", "Rs. 500") in the minor units of its currency, or null for an empty cell. */
export function amountCell(v: unknown, what: string, decimals = 2): number | null {
  const t = cell(v);
  if (!t || NOTHING.test(t)) return null;
  const n = t.replace(/^(₹|rs\.?|inr|\$|€|£|[a-z]{3}\b)\s*/i, '').replace(/\/-$/, '').replace(/[,\s]/g, '');
  if (!/^\d+(\.\d+)?$/.test(n)) throw new BadRequestException(`${what}: “${t.slice(0, 40)}” is not an amount`);
  const minor = Math.round(Number(n) * 10 ** decimals);
  if (!Number.isSafeInteger(minor)) throw new BadRequestException(`${what}: that amount is too big`);
  return minor;
}

/** A day as 2026-12-31, or as people in India write it, or null for an empty cell. */
export function dayCell(v: unknown, what: string): string | null {
  const t = cell(v);
  if (!t || NOTHING.test(t)) return null;
  const iso = /^(\d{4}-\d{2}-\d{2})(?:[T ].*)?$/.exec(t)?.[1];
  const day = iso && !Number.isNaN(Date.parse(iso)) && new Date(iso).toISOString().slice(0, 10) === iso ? iso : writtenDate(t)?.date;
  if (!day) throw new BadRequestException(`${what}: “${t.slice(0, 40)}” is not a date. Write it like 31-12-2026`);
  return day;
}

/** Several numbers or addresses in one cell, parted by a semicolon, a comma or a new line. */
export const listCell = (v: unknown): string[] => cell(v).split(/[;,\n]/).map((s) => s.trim()).filter((s) => s && !NOTHING.test(s));

/** Finds the colleague a sheet names, by email or by full name. */
export async function ownerFinder(q: Q): Promise<(text: string) => string> {
  const people = (await q.query(`SELECT id, COALESCE(full_name, '') AS name, email FROM tenant_members() WHERE status = 'active'`)).rows as { id: string; name: string; email: string }[];
  return (text) => {
    const t = text.toLowerCase();
    const by = people.filter((p) => p.email.toLowerCase() === t);
    const found = by.length ? by : people.filter((p) => p.name.trim().toLowerCase() === t);
    if (!found.length) throw new BadRequestException(`Owner: nobody active in your company is called “${text.slice(0, 60)}”`);
    if (found.length > 1) throw new BadRequestException(`Owner: ${found.length} people are called “${text.slice(0, 60)}”. Use their email`);
    return found[0].id;
  };
}

/** The same query with the same values is run once, not once for every row of a sheet. */
export function cachedReads(client: Q): Q {
  const seen = new Map<string, Promise<{ rows: any[] }>>();
  return {
    query: (sql, params) => {
      const key = JSON.stringify([sql, params]);
      if (!seen.has(key)) seen.set(key, client.query(sql, params));
      return seen.get(key)!;
    },
  };
}
