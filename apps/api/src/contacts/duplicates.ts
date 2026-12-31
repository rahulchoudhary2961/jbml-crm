import { withCompanyWide } from '../common/access.js';
import { phoneKey } from '../common/contact-points.js';
import { normalizeLowercase, normalizePhone } from '../common/db-helpers.js';
import type { DatabaseService } from '../database/database.service.js';

type Run = (sql: string, params: unknown[]) => Promise<{ rows: any[] }>;
/** Two ways to read: `all` sees every record of the company, `own` what the person's role lets them see. */
export type Reach = { all: Run; own: Run };

/** What a person is told about a match outside their role: that it exists and who has it. Never its name, number or anything else on it. */
export type HiddenMatch = { id: string; hidden: true; owner_id: string | null; owner_name: string | null };
export type Matches = { ids: string[]; hidden: HiddenMatch[] };

const SHOWN = 10;

/** For a service that runs plain queries. */
export const serviceReach = (db: DatabaseService, tenantId: string): Reach => ({
  all: (sql, params) => db.query(sql, params as any[], { tenantId, system: true }),
  own: (sql, params) => db.query(sql, params as any[], { tenantId }),
});
/** For work inside one transaction. */
export const clientReach = (client: { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> }): Reach => ({
  all: (sql, params) => withCompanyWide(client, () => client.query(sql, params)),
  own: (sql, params) => client.query(sql, params),
});

const unique = (list: (string | null)[]) => [...new Set(list.filter((v): v is string => !!v))];

/**
 * The whole company is checked, or a person who sees only their own records would make duplicates of everyone else's (as for leads, CRM-01).
 * Then the matches are split: those this person may see, and the rest, of which only the owner is told.
 */
async function split(reach: Reach, table: 'contacts' | 'companies', found: { id: string; owner_id: string | null }[]): Promise<Matches> {
  if (!found.length) return { ids: [], hidden: [] };
  const seen = new Set((await reach.own(`SELECT id FROM ${table} WHERE id = ANY($1::uuid[])`, [found.map((r) => r.id)])).rows.map((r) => r.id as string));
  const ids = found.filter((r) => seen.has(r.id)).map((r) => r.id);
  const rest = found.filter((r) => !seen.has(r.id)).slice(0, SHOWN);
  const owners = unique(rest.map((r) => r.owner_id));
  const names = new Map<string, string>(
    owners.length ? (await reach.own(`SELECT id, COALESCE(full_name, email) AS name FROM tenant_members() WHERE id = ANY($1::uuid[])`, [owners])).rows.map((r) => [r.id, r.name]) : []
  );
  return { ids: ids.slice(0, SHOWN), hidden: rest.map((r) => ({ id: r.id, hidden: true, owner_id: r.owner_id, owner_name: (r.owner_id && names.get(r.owner_id)) || null })) };
}

/** People with one of these numbers or emails: any of a person's own against any of another's (CRM-28). Newest first. */
export async function contactMatches(reach: Reach, q: { phones?: (string | null | undefined)[]; emails?: (string | null | undefined)[] }, excludeId?: string | null): Promise<Matches> {
  const phones = unique((q.phones ?? []).map((p) => normalizePhone(p)));
  const emails = unique((q.emails ?? []).map((e) => normalizeLowercase(e)));
  if (!phones.length && !emails.length) return { ids: [], hidden: [] };
  const found = (
    await reach.all(
      `SELECT id, owner_id FROM contacts
        WHERE id IN (SELECT contact_id FROM contact_point_keys WHERE kind = 'phone' AND key = ANY($1::text[])
                     UNION SELECT contact_id FROM contact_point_keys WHERE kind = 'email' AND key = ANY($2::text[]))
          AND ($3::uuid IS NULL OR id <> $3)
        ORDER BY created_at DESC, id LIMIT 200`,
      [phones, emails, excludeId ?? null]
    )
  ).rows;
  return split(reach, 'contacts', found);
}

/** Companies with the same GSTIN, then the same name (case ignored), then one of these numbers or emails (CRM-08, CRM-28). */
export async function companyMatches(
  reach: Reach,
  q: { name?: string | null; gstin?: string | null; phones?: (string | null | undefined)[]; emails?: (string | null | undefined)[] },
  excludeId?: string | null
): Promise<Matches> {
  const name = (q.name ?? '').trim();
  const gstin = (q.gstin ?? '').trim().toUpperCase() || null;
  const phones = unique((q.phones ?? []).map((p) => phoneKey(p)));
  const emails = unique((q.emails ?? []).map((e) => normalizeLowercase(e)));
  if (!name && !gstin && !phones.length && !emails.length) return { ids: [], hidden: [] };
  const found = (
    await reach.all(
      `SELECT id, owner_id FROM companies
        WHERE (($1::text IS NOT NULL AND (gstin = $1 OR (detail_sets <> '[]'::jsonb AND detail_sets @> jsonb_build_array(jsonb_build_object('gstin', $1::text))))) OR ($2::text <> '' AND lower(name) = lower($2))
               OR id IN (SELECT company_id FROM company_point_keys WHERE kind = 'phone' AND key = ANY($3::text[])
                         UNION SELECT company_id FROM company_point_keys WHERE kind = 'email' AND key = ANY($4::text[])))
          AND ($5::uuid IS NULL OR id <> $5)
        ORDER BY (gstin IS NOT DISTINCT FROM $1 AND $1 IS NOT NULL) DESC, (lower(name) = lower($2)) DESC, created_at DESC, id LIMIT 200`,
      [gstin, name, phones, emails, excludeId ?? null]
    )
  ).rows;
  return split(reach, 'companies', found);
}
