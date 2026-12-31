import { BadRequestException } from '@nestjs/common';
import type { FieldDef } from '../custom-fields/custom-fields.service.js';
import { phonePattern } from '../common/contact-points.js';
import { CF_CODE, CF_SORTABLE, DATE, UUID, customOrder, customWhere, text } from '../common/list-sql.js';

/**
 * The contact and company lists' filters, worked out on the server (CRM-34), like the lead and deal lists. Each list is filtered, sorted and
 * paged by the database, so it stays correct with any number of records; an unknown sort or filter value is refused, not ignored.
 */
export type PeopleQuery = {
  search?: string;
  owner?: string;
  company_id?: string;
  source?: string;
  from?: string;
  to?: string;
  sort: string;
  dir: 'asc' | 'desc';
  custom: Record<string, string>;
};
export type CompanyQuery = {
  search?: string;
  owner?: string;
  industry?: string;
  company_type?: string;
  company_size?: string;
  state_code?: string;
  from?: string;
  to?: string;
  sort: string;
  dir: 'asc' | 'desc';
  custom: Record<string, string>;
};

export const PEOPLE_SORTS: Record<string, string> = {
  name: "lower(p.first_name || COALESCE(' ' || p.last_name, ''))",
  company: 'lower(c.name)',
  title: 'lower(p.title)',
  phone: 'p.phone_normalized',
  email: 'p.email_lower',
  source: 'lower(p.source)',
  owner: 'om.owner_sort',
  created: 'p.created_at',
};
export const COMPANY_SORTS: Record<string, string> = {
  name: 'lower(c.name)',
  industry: 'lower(c.industry)',
  type: 'lower(c.company_type)',
  size: 'lower(c.company_size)',
  state: 'c.state_code',
  // The way the numbers are compared, so 098111… and +91 98111… stand together.
  phone: 'COALESCE(c.phone_normalized, c.phone)',
  email: 'c.email_lower',
  owner: 'om.owner_sort',
  created: 'c.created_at',
  // How many people it has: the same count the list shows.
  people: '(SELECT count(*) FROM contacts x WHERE x.company_id = c.id)',
};

function common(q: Record<string, unknown> | undefined, sorts: Record<string, string>, defs: FieldDef[], desc: string[]) {
  const sort = text(q?.sort, 'sort') ?? 'name';
  const sortField = CF_CODE.test(sort) ? defs.find((d) => d.code === sort) : undefined;
  if (!sorts[sort] && !(sortField && CF_SORTABLE.includes(sortField.type))) throw new BadRequestException(`sort must be one of: ${Object.keys(sorts).join(', ')}`);
  const dir = text(q?.dir, 'dir') ?? (desc.includes(sort) ? 'desc' : 'asc');
  if (dir !== 'asc' && dir !== 'desc') throw new BadRequestException('dir must be asc or desc');
  const owner = text(q?.owner, 'owner');
  if (owner && owner !== 'any' && owner !== 'none' && !UUID.test(owner)) throw new BadRequestException('owner must be a person, none or any');
  const from = text(q?.from, 'from');
  const to = text(q?.to, 'to');
  if ((from && !DATE.test(from)) || (to && !DATE.test(to))) throw new BadRequestException('Dates must look like 2026-12-31');
  const custom: Record<string, string> = {};
  for (const [k, v] of Object.entries(q ?? {})) {
    if (!CF_CODE.test(k) || !defs.some((d) => d.code === k)) continue;
    const t = text(v, k);
    if (t) custom[k] = t;
  }
  return { sort, dir: dir as 'asc' | 'desc', owner, from, to, custom, search: text(q?.search, 'search', 100) };
}

export function cleanPeopleQuery(q: Record<string, unknown> | undefined, defs: FieldDef[] = []): PeopleQuery {
  const c = common(q, PEOPLE_SORTS, defs, ['created']);
  const company = text(q?.company_id, 'company_id');
  if (company && company !== 'any' && company !== 'none' && !UUID.test(company)) throw new BadRequestException('company_id must be a company, none or any');
  return { ...c, company_id: company, source: text(q?.source, 'source', 100) };
}
export function cleanCompanyQuery(q: Record<string, unknown> | undefined, defs: FieldDef[] = []): CompanyQuery {
  const c = common(q, COMPANY_SORTS, defs, ['created', 'people']);
  return { ...c, industry: text(q?.industry, 'industry', 100), company_type: text(q?.company_type, 'company_type', 100), company_size: text(q?.company_size, 'company_size', 100), state_code: text(q?.state_code, 'state_code', 2) };
}

function dateRange(alias: string, from: string | undefined, to: string | undefined, p: (v: unknown) => string, parts: string[]) {
  // Days are India days, as the list shows them.
  if (from) parts.push(`${alias}.created_at >= (${p(from)}::date)::timestamp AT TIME ZONE 'Asia/Kolkata'`);
  if (to) parts.push(`${alias}.created_at < ((${p(to)}::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')`);
}
const like = (s: string) => `%${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

export function peopleWhere(q: PeopleQuery, params: unknown[], defs: FieldDef[] = []): string {
  const p = (v: unknown) => `$${params.push(v)}`;
  const parts: string[] = [];
  if (q.search) {
    const s = p(like(q.search));
    // Any of a person's numbers, in any format, and any of their emails (CRM-28).
    const phone = phonePattern(q.search.replace(/\D/g, ''));
    parts.push(
      `(p.first_name ILIKE ${s} OR (p.first_name || COALESCE(' ' || p.last_name, '')) ILIKE ${s} OR p.phone ILIKE ${s} OR c.name ILIKE ${s} OR p.title ILIKE ${s}
        OR EXISTS (SELECT 1 FROM contact_point_keys k WHERE k.contact_id = p.id AND ((k.kind = 'email' AND k.key ILIKE ${s})${phone ? ` OR (k.kind = 'phone' AND k.key LIKE ${p(phone)})` : ''})))`
    );
  }
  if (q.owner === 'none') parts.push('p.owner_id IS NULL');
  else if (q.owner && q.owner !== 'any') parts.push(`p.owner_id = ${p(q.owner)}`);
  if (q.company_id === 'none') parts.push('p.company_id IS NULL');
  else if (q.company_id && q.company_id !== 'any') parts.push(`p.company_id = ${p(q.company_id)}`);
  if (q.source && q.source !== 'any') parts.push(`p.source = ${p(q.source)}`);
  dateRange('p', q.from, q.to, p, parts);
  for (const [code, raw] of Object.entries(q.custom)) {
    const def = defs.find((d) => d.code === code);
    if (def) parts.push(customWhere('p', def, raw, p));
  }
  return parts.length ? parts.join(' AND ') : 'true';
}
export function peopleOrder(q: PeopleQuery, defs: FieldDef[] = []): string {
  const dir = q.dir === 'asc' ? 'ASC' : 'DESC';
  const f = CF_CODE.test(q.sort) ? defs.find((d) => d.code === q.sort) : undefined;
  return `${f ? customOrder('p', f) : PEOPLE_SORTS[q.sort]} ${dir} NULLS LAST, p.id ${dir}`;
}

export function companyWhere(q: CompanyQuery, params: unknown[], defs: FieldDef[] = []): string {
  const p = (v: unknown) => `$${params.push(v)}`;
  const parts: string[] = [];
  if (q.search) {
    const s = p(like(q.search));
    // Any of its numbers, in any format, and any of its emails (CRM-28). A GSTIN has digits too, so only a text that is a number is one.
    const phone = phonePattern(q.search);
    parts.push(
      `(c.name ILIKE ${s} OR c.gstin ILIKE ${s} OR EXISTS (SELECT 1 FROM jsonb_array_elements(c.detail_sets) ds WHERE ds->>'gstin' ILIKE ${s}) OR c.industry ILIKE ${s} OR c.phone ILIKE ${s} OR c.website ILIKE ${s}
        OR EXISTS (SELECT 1 FROM company_point_keys k WHERE k.company_id = c.id AND ((k.kind = 'email' AND k.key ILIKE ${s})${phone ? ` OR (k.kind = 'phone' AND k.key LIKE ${p(phone)})` : ''})))`
    );
  }
  if (q.owner === 'none') parts.push('c.owner_id IS NULL');
  else if (q.owner && q.owner !== 'any') parts.push(`c.owner_id = ${p(q.owner)}`);
  for (const [col, v] of [['industry', q.industry], ['company_type', q.company_type], ['company_size', q.company_size], ['state_code', q.state_code]] as const) {
    if (v && v !== 'any') parts.push(`c.${col} = ${p(v)}`);
  }
  dateRange('c', q.from, q.to, p, parts);
  for (const [code, raw] of Object.entries(q.custom)) {
    const def = defs.find((d) => d.code === code);
    if (def) parts.push(customWhere('c', def, raw, p));
  }
  return parts.length ? parts.join(' AND ') : 'true';
}
export function companyOrder(q: CompanyQuery, defs: FieldDef[] = []): string {
  const dir = q.dir === 'asc' ? 'ASC' : 'DESC';
  const f = CF_CODE.test(q.sort) ? defs.find((d) => d.code === q.sort) : undefined;
  return `${f ? customOrder('c', f) : COMPANY_SORTS[q.sort]} ${dir} NULLS LAST, c.id ${dir}`;
}
