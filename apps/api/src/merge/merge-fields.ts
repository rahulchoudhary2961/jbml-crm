import type { DetailSet } from '../common/detail-sets.js';
import { mergePoints, phoneKey, type Point } from '../common/contact-points.js';

export const KINDS = ['contact', 'company', 'deal'] as const;
export type MergeKind = (typeof KINDS)[number];
export const TABLES = { contact: 'contacts', company: 'companies', deal: 'deals' } as const;
export const MAX_MERGE = 20;

type Row = Record<string, any>;
/** One thing a person chooses when the records differ. A field of several columns (a full name, an amount with its currency) goes as one. */
export type MergeField = { key: string; label: string; columns: string[] };

export const MERGE_FIELDS: Record<MergeKind, MergeField[]> = {
  contact: [
    { key: 'name', label: 'Name', columns: ['first_name', 'last_name'] },
    { key: 'salutation', label: 'Salutation', columns: ['salutation'] },
    { key: 'company_id', label: 'Company', columns: ['company_id'] },
    { key: 'title', label: 'Job title', columns: ['title'] },
    { key: 'department', label: 'Department', columns: ['department'] },
    { key: 'contact_type', label: 'Type', columns: ['contact_type'] },
    { key: 'source', label: 'Source', columns: ['source'] },
    { key: 'source_description', label: 'Source description', columns: ['source_description'] },
    { key: 'owner_id', label: 'Owner', columns: ['owner_id'] },
    { key: 'state_code', label: 'State', columns: ['state_code'] },
    { key: 'billing_address', label: 'Billing address', columns: ['billing_address'] },
    { key: 'shipping_address', label: 'Shipping address', columns: ['shipping_address'] },
    { key: 'details', label: 'Client details', columns: ['details', 'detail_template_id'] },
  ],
  company: [
    { key: 'name', label: 'Name', columns: ['name'] },
    { key: 'gstin', label: 'GSTIN', columns: ['gstin'] },
    { key: 'pan', label: 'PAN', columns: ['pan'] },
    { key: 'state_code', label: 'State', columns: ['state_code'] },
    { key: 'company_type', label: 'Type', columns: ['company_type'] },
    { key: 'industry', label: 'Industry', columns: ['industry'] },
    { key: 'company_size', label: 'Size', columns: ['company_size'] },
    { key: 'employee_count', label: 'Employees', columns: ['employee_count'] },
    { key: 'website', label: 'Website', columns: ['website'] },
    { key: 'owner_id', label: 'Owner', columns: ['owner_id'] },
    { key: 'billing_address', label: 'Billing address', columns: ['billing_address'] },
    { key: 'shipping_address', label: 'Shipping address', columns: ['shipping_address'] },
    { key: 'details', label: 'Client details', columns: ['details', 'detail_template_id'] },
  ],
  // The kept deal's pipeline, stage and status stay: a merge never moves a deal.
  deal: [
    { key: 'name', label: 'Name', columns: ['name'] },
    { key: 'value', label: 'Amount', columns: ['value', 'currency'] },
    { key: 'contact_id', label: 'Contact', columns: ['contact_id'] },
    { key: 'company_id', label: 'Company', columns: ['company_id'] },
    { key: 'owner_id', label: 'Owner', columns: ['owner_id'] },
    { key: 'expected_close_date', label: 'Expected close', columns: ['expected_close_date'] },
    { key: 'source', label: 'Source', columns: ['source'] },
    { key: 'deal_type', label: 'Type', columns: ['deal_type'] },
    { key: 'description', label: 'Description', columns: ['description'] },
  ],
};

const blank = (v: unknown) => v === null || v === undefined || v === '' || (typeof v === 'object' && !(v instanceof Date) && Object.keys(v).length === 0);
/** Whether two records both have phones, or both emails, and not the same ones: then they are not exactly the same person. */
export function pointsDiffer(rows: Row[]): boolean {
  return ([['phones', 'phone'], ['emails', 'email']] as const).some(([k, point]) => {
    const sets = rows.map((r) => [...new Set(((r[k] as Point[] | null) ?? []).map((p) => pointKey(p?.value, point)).filter(Boolean))].sort().join()).filter(Boolean);
    return new Set(sets).size > 1;
  });
}

/** The first column decides whether a field of several has a value. */
export const isBlank = (f: MergeField, r: Row) => blank(r[f.columns[0]]);
const valueKey = (f: MergeField, r: Row) => JSON.stringify(f.columns.map((c) => (r[c] instanceof Date ? (r[c] as Date).toISOString() : typeof r[c] === 'string' ? (r[c] as string).trim() : (r[c] ?? null))));

export type Resolved = {
  /** What the kept record gets, by column. */
  set: Record<string, unknown>;
  /** The fields filled or replaced, for the timeline. */
  taken: string[];
  /** The fields whose values differ: an automatic merge leaves such records alone. */
  differ: string[];
  phones: Point[];
  emails: Point[];
  /** Numbers and addresses that did not fit. */
  left_out: string[];
  /** Which record the amount of a deal comes from. */
  value_from: string | null;
};

/**
 * What the kept record becomes. A field has the value of the record chosen for it; without a choice the kept one's, and when that is empty,
 * the first one that has it. Phones and emails of all are kept, the kept record's first.
 */
export function resolveMerge(kind: MergeKind, keep: Row, others: Row[], picks: Record<string, string> = {}, customLabel: (code: string) => string | null = (c) => c): Resolved {
  const all = [keep, ...others];
  const out: Resolved = { set: {}, taken: [], differ: [], phones: [], emails: [], left_out: [], value_from: null };
  for (const f of MERGE_FIELDS[kind]) {
    const having = all.filter((r) => !isBlank(f, r));
    if (new Set(having.map((r) => valueKey(f, r))).size > 1) out.differ.push(f.key);
    const from = having.find((r) => r.id === picks[f.key]) ?? having[0];
    if (!from) continue;
    if (f.key === 'value') out.value_from = from.id as string;
    if (from.id === keep.id || valueKey(f, from) === valueKey(f, keep)) continue;
    for (const c of f.columns) out.set[c] = from[c] ?? null;
    out.taken.push(f.label);
  }
  const custom: Record<string, unknown> = { ...((keep.custom as Row | null) ?? {}) };
  let changed = false;
  for (const code of new Set(all.flatMap((r) => Object.keys((r.custom as Row | null) ?? {})))) {
    const having = all.filter((r) => !blank(r.custom?.[code]));
    if (new Set(having.map((r) => JSON.stringify(r.custom[code]))).size > 1) out.differ.push(code);
    const from = having.find((r) => r.id === picks[code]) ?? having[0];
    if (!from || JSON.stringify(from.custom[code]) === JSON.stringify(custom[code])) continue;
    custom[code] = from.custom[code];
    changed = true;
    out.taken.push(customLabel(code) ?? 'a field you cannot see');
  }
  if (changed) out.set.custom = custom;
  if (kind !== 'deal') {
    for (const [k, point] of [['phones', 'phone'], ['emails', 'email']] as const) {
      const lists = all.map((r) => (r[k] as Point[] | null) ?? []);
      out[k] = mergePoints(lists, point);
      // mergePoints stops at the most a record can have; what is left over is named, so that nobody loses a number without knowing.
      const kept = new Set(out[k].map((p) => pointKey(p.value, point)));
      for (const p of lists.flat()) {
        const key = pointKey(p?.value, point);
        if (!key || kept.has(key)) continue;
        kept.add(key);
        out.left_out.push(p.value.trim());
      }
      if (JSON.stringify(out[k]) !== JSON.stringify(mergePoints([lists[0]], point))) out.set[k] = out[k];
    }
    // Every set of legal details is kept, for the quotes and invoices billed with it. One default at most, the kept record's first.
    const sets = all.flatMap((r) => (r.detail_sets as DetailSet[] | null) ?? []);
    if (sets.length > ((keep.detail_sets as DetailSet[] | null) ?? []).length) {
      const names = new Set<string>();
      out.set.detail_sets = sets.map((s) => {
        let name = s.name;
        for (let n = 2; names.has(name.toLowerCase()); n++) name = `${s.name.slice(0, 55)} ${n}`;
        names.add(name.toLowerCase());
        return { ...s, name, is_default: s.is_default && !!(keep.detail_sets as DetailSet[] | null)?.some((k) => k.id === s.id) };
      });
      out.taken.push('Other client details');
    }
    // Somebody who asked to be left out of exports stays out.
    if (keep.include_in_export !== false && others.some((r) => r.include_in_export === false)) out.set.include_in_export = false;
  }
  // The state and PAN are inside the GSTIN, whoever was chosen for them.
  const gstin = kind === 'company' ? ((out.set.gstin ?? keep.gstin) as string | null) : null;
  if (gstin) Object.assign(out.set, { state_code: gstin.slice(0, 2), pan: gstin.slice(2, 12) });
  return out;
}
const pointKey = (v: unknown, kind: 'phone' | 'email') => (typeof v === 'string' ? ((kind === 'phone' ? phoneKey(v) : null) ?? v.trim().toLowerCase()) : '');
