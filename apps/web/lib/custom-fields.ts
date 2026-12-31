'use client';

import { useEffect, useState } from 'react';
import { api } from './api';
import { formatDay, rupees } from './deals';
import { formatDateTime, type Person } from './tasks';

export type FieldType = 'text' | 'number' | 'money' | 'date' | 'datetime' | 'boolean' | 'list' | 'multilist' | 'person' | 'record' | 'address' | 'url';
/** A kind of record, or a company's own record type as 'type:<id>' (CRM-47). */
export type CustomEntity = 'lead' | 'deal' | 'contact' | 'company' | 'quote' | 'invoice' | 'product' | 'task' | `type:${string}`;

/** A company's custom field on one kind of record (ADM-13). Values are stored by `code`. */
export interface CustomField {
  id: string;
  entity: CustomEntity;
  code: string;
  label: string;
  type: FieldType;
  options: { code: string; label: string }[];
  config: { target?: 'contact' | 'company' | 'deal' | 'lead' };
  /** '*' means required on every save; otherwise the stage codes or ids it is required at. */
  required_stages: string[];
  visible_to: string[] | null;
  tooltip: string | null;
  position: number;
}

export const TYPE_LABEL: Record<FieldType, string> = {
  text: 'Text',
  number: 'Number',
  money: 'Money (₹)',
  date: 'Date',
  datetime: 'Date and time',
  boolean: 'Yes or no',
  list: 'List: choose one',
  multilist: 'List: choose several',
  person: 'Person',
  record: 'Link to a record',
  address: 'Address',
  url: 'Web address',
};
export const ENTITY_LABEL: Record<CustomEntity, string> = {
  lead: 'Leads',
  deal: 'Deals',
  contact: 'Contacts',
  company: 'Companies',
  quote: 'Quotes',
  invoice: 'Invoices',
  product: 'Products',
  task: 'Tasks',
};
export const TARGET_LABEL = { contact: 'Contact', company: 'Company', deal: 'Deal', lead: 'Lead' } as const;

// One request per kind of record, shared by every form on the page; refreshCustomFields() reloads after the settings change.
const cache = new Map<CustomEntity, CustomField[]>();
const inflight = new Map<CustomEntity, Promise<CustomField[]>>();
const listeners = new Set<() => void>();

function load(entity: CustomEntity): Promise<CustomField[]> {
  let p = inflight.get(entity);
  if (!p) {
    p = api<{ fields: CustomField[] }>(`/custom-fields?entity=${entity}`)
      .then((r) => {
        cache.set(entity, r.fields);
        listeners.forEach((l) => l());
        return r.fields;
      })
      .finally(() => inflight.delete(entity));
    inflight.set(entity, p);
  }
  return p;
}

export function refreshCustomFields(entity?: CustomEntity) {
  if (entity) return load(entity);
  cache.clear();
  listeners.forEach((l) => l());
  return Promise.resolve([]);
}

/** The custom fields this person can use on one kind of record, or null while loading. */
export function useCustomFields(entity: CustomEntity): CustomField[] | null {
  const [, tick] = useState(0);
  useEffect(() => {
    const l = () => tick((n) => n + 1);
    listeners.add(l);
    if (!cache.has(entity)) void load(entity).catch(() => {});
    return () => {
      listeners.delete(l);
    };
  }, [entity]);
  return cache.get(entity) ?? null;
}

/** Whether a field must be filled on this save (every save, or at this stage). */
export const isRequired = (f: CustomField, stageKey?: string | null) => f.required_stages.includes('*') || (!!stageKey && f.required_stages.includes(stageKey));

/** A value as it reads on screen. `names` gives the names of linked records; `people` the people in a person field. */
export function formatCustomValue(f: CustomField, v: unknown, ctx: { people?: Person[]; names?: Record<string, string> } = {}): string {
  if (v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0)) return '';
  switch (f.type) {
    case 'money':
      return rupees(Number(v));
    case 'number':
      return new Intl.NumberFormat('en-IN').format(Number(v));
    case 'date':
      return formatDay(String(v));
    case 'datetime':
      return formatDateTime(String(v));
    case 'boolean':
      return v ? 'Yes' : 'No';
    case 'list':
      return f.options.find((o) => o.code === v)?.label ?? '';
    case 'multilist':
      return (v as string[]).map((c) => f.options.find((o) => o.code === c)?.label).filter(Boolean).join(', ');
    case 'person':
      return ctx.people?.find((p) => p.id === v)?.name ?? '';
    case 'record':
      return ctx.names?.[String(v)] ?? '…';
    default:
      return String(v);
  }
}

/** The custom values to send when saving: only fields the form can show, as typed (the server checks and converts them). */
export function customPayload(fields: CustomField[], values: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of fields) if (f.code in values) out[f.code] = values[f.code] === '' ? null : values[f.code];
  return out;
}

/** Names of the records that link-to-record fields on these rows point at, by record id (loaded 50 at a time). */
export async function recordNamesFor(fields: CustomField[], rows: { custom?: Record<string, unknown> }[]): Promise<Record<string, string>> {
  const byTarget = new Map<string, Set<string>>();
  for (const f of fields) {
    if (f.type !== 'record') continue;
    for (const r of rows) {
      const v = r.custom?.[f.code];
      if (typeof v === 'string') byTarget.set(f.config.target ?? 'contact', (byTarget.get(f.config.target ?? 'contact') ?? new Set()).add(v));
    }
  }
  const out: Record<string, string> = {};
  for (const [target, ids] of byTarget) {
    const all = [...ids];
    for (let i = 0; i < all.length; i += 50) {
      try {
        Object.assign(out, await api<Record<string, string>>(`/custom-fields/record-names?target=${target}&ids=${all.slice(i, i + 50).join(',')}`));
      } catch {
        /* names stay blank */
      }
    }
  }
  return out;
}

/** Fields a list can be sorted by (the server sorts these). */
export const SORTABLE_TYPES: FieldType[] = ['text', 'number', 'money', 'date', 'datetime', 'boolean', 'address', 'url'];

/** The sheet columns for exporting custom fields: headings and one row of values. */
export function exportCustom(fields: CustomField[], custom: Record<string, unknown> | undefined, ctx: { people?: Person[]; names?: Record<string, string> }): string[] {
  return fields.map((f) => (f.type === 'record' ? (ctx.names?.[String(custom?.[f.code] ?? '')] ?? '') : formatCustomValue(f, custom?.[f.code], ctx)));
}
