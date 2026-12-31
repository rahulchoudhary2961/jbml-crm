'use client';

import { useEffect, useState } from 'react';
import { api } from './api';

/** A kind of record, or a company's own record type as 'type:<id>' (CRM-47). */
export type RecordKind = 'lead' | 'deal' | 'contact' | 'company' | 'quote' | 'invoice' | 'product' | `type:${string}`;
/** A form's fields ('deal'), or the boxes and tabs on the record's page ('boxes:deal'). */
export type FormEntity = RecordKind | `boxes:${string}`;
export interface LayoutSection {
  id: string;
  title: string;
  fields: string[];
}
/** Sections of fields, and the fields left off the form (ADM-13). Keys are standard field names or custom field codes. */
export interface Layout {
  sections: LayoutSection[];
  hidden: string[];
}
export interface LayoutAnswer {
  layout: Layout | null;
  source: 'personal' | 'named' | 'pipeline' | 'standard' | 'default';
  allow_personal: boolean;
  fields: { keys: string[]; locked: string[] };
  /** What this person can switch between ('standard', 'personal', or a named layout's id), and what they are on. */
  options?: { id: string; name: string }[];
  current?: string;
}

export const FORM_ENTITY_LABEL: Record<Exclude<RecordKind, `type:${string}`>, string> = { lead: 'Leads', deal: 'Deals', contact: 'Contacts', company: 'Companies', quote: 'Quotes', invoice: 'Invoices', product: 'Products' };

/** The standard fields of each form, in the built-in order, as they read in the layout editor. Must match the keys the API accepts. */
export const FIELD_LABELS: Record<Exclude<RecordKind, `type:${string}`>, Record<string, string>> = {
  lead: {
    salutation: 'Salutation', first_name: 'First name', last_name: 'Last name', status: 'Status', client: 'Client', phones: 'Phone numbers', emails: 'Emails',
    company_name: 'Company', title: 'Designation', address: 'Address', city: 'City', website: 'Website', source: 'Source', source_description: 'Source description',
    gstin: 'GSTIN', expected_value: 'Expected deal value', owner: 'Owner', notes: 'Notes', visible_to_all: 'Visible to everyone',
  },
  contact: {
    salutation: 'Salutation', contact_type: 'Contact type', first_name: 'First name', last_name: 'Last name', company_id: 'Company', title: 'Job title', phones: 'Phone numbers', emails: 'Emails',
    source: 'Source', source_description: 'Source description', billing_address: 'Billing address', shipping_address: 'Shipping address', visible_to_all: 'Visible to everyone',
  },
  company: {
    name: 'Company name', gstin: 'GSTIN', pan: 'PAN', company_type: 'Company type', industry: 'Industry', company_size: 'Company size', phones: 'Phone numbers', emails: 'Emails', website: 'Website',
    employee_count: 'Employees', billing_address: 'Billing address', shipping_address: 'Shipping address',
  },
  deal: {
    name: 'Deal name', value: 'Value', win_probability: 'Win probability', start_date: 'Start date', expected_close_date: 'Expected close date', contact_id: 'Contacts', company_id: 'Company',
    source: 'Source', deal_type: 'Deal type', owner: 'Owner', description: 'Description',
  },
  // The items and the totals are not part of the layout: they stay below these fields.
  quote: { contact_id: 'Customer', place_of_supply: 'Place of supply', invoice_date: 'Date', due_date: 'Valid until', notes: 'Notes for the customer', terms_conditions: 'Terms' },
  invoice: { contact_id: 'Customer', place_of_supply: 'Place of supply', invoice_date: 'Date', due_date: 'Due date', notes: 'Notes for the customer', terms_conditions: 'Terms' },
  product: { name: 'Name', kind: 'Type', description: 'Description', price: 'Price', gst_rate: 'GST rate', hsn_sac_code: 'HSN or SAC', unit: 'Unit', sku: 'SKU', section_id: 'Section', photo: 'Photo' },
};

/** The standard fields of an item of a company's own record type (CRM-47). */
export const ITEM_FIELD_LABELS: Record<string, string> = { title: 'Title', stage: 'Stage', owner: 'Owner', amount: 'Amount', visible_to_all: 'Visible to everyone' };
/** The standard fields of a form by key, for a kind of record or a record type. */
export const fieldLabels = (entity: FormEntity): Record<string, string> => (entity.startsWith('type:') ? ITEM_FIELD_LABELS : FIELD_LABELS[entity as keyof typeof FIELD_LABELS]);

// One request per kind of record and pipeline, shared by every form on the page; refreshFormLayout() reloads after a save.
const cache = new Map<string, LayoutAnswer>();
const inflight = new Map<string, Promise<LayoutAnswer>>();
const listeners = new Set<() => void>();
const keyOf = (entity: FormEntity, pipelineId?: string | null) => `${entity}:${pipelineId ?? ''}`;

function load(entity: FormEntity, pipelineId?: string | null) {
  const key = keyOf(entity, pipelineId);
  let p = inflight.get(key);
  if (!p) {
    p = api<LayoutAnswer>(`/form-layouts?entity=${entity}${pipelineId ? `&pipeline_id=${pipelineId}` : ''}`)
      .then((a) => {
        cache.set(key, a);
        listeners.forEach((l) => l());
        return a;
      })
      .finally(() => inflight.delete(key));
    inflight.set(key, p);
  }
  return p;
}

/** Switches this person's form to another layout they can use; every form of this kind on the page follows. */
export async function chooseLayout(entity: FormEntity, pipelineId: string | null | undefined, choice: string) {
  const a = await api<LayoutAnswer>('/form-layouts/choice', { method: 'PUT', body: { entity, pipeline_id: pipelineId ?? undefined, choice } });
  // A choice for one pipeline says nothing about the others, but one for every pipeline may: those are asked for again when next opened.
  if (!pipelineId) for (const k of [...cache.keys()]) if (k.startsWith(`${entity}:`)) cache.delete(k);
  cache.set(keyOf(entity, pipelineId), a);
  listeners.forEach((l) => l());
}

export function refreshFormLayouts() {
  cache.clear();
  listeners.forEach((l) => l());
}

/** The layout that applies to this person on a form: null while loading, and `layout: null` for the built-in arrangement. */
export function useFormLayout(entity: FormEntity, pipelineId?: string | null): LayoutAnswer | null {
  const [, tick] = useState(0);
  useEffect(() => {
    const l = () => tick((n) => n + 1);
    listeners.add(l);
    // A trailing colon means the record type is not known yet.
    if (!entity.endsWith(':') && !cache.has(keyOf(entity, pipelineId))) void load(entity, pipelineId).catch(() => {});
    return () => {
      listeners.delete(l);
    };
  }, [entity, pipelineId]);
  return cache.get(keyOf(entity, pipelineId)) ?? null;
}

/** The boxes and tabs of the record pages, as they read in the layout editor. Must match the keys the API accepts. */
export const BOX_LABELS: Record<string, string> = {
  activities: 'Activities', automation: 'Automation', workflows: 'Workflows', calls: 'Calls', history: 'History', products: 'Products',
  log: 'Log a note or call', timeline: 'Timeline', contact: 'Contact and company', documents: 'Documents', linked: 'Linked records',
  recurring: 'Repeating deal', people: 'People at the company', related: 'Deals, quotes, invoices and tasks', links: 'Links',
};

/** The keys to show, in the order the layout gives; one the layout does not mention (added since) keeps its built-in place at the end. */
export function orderBoxes<K extends string>(layout: Layout | null | undefined, keys: readonly K[]): K[] {
  const saved = layout?.sections.flatMap((s) => s.fields) ?? [];
  const hidden = new Set(layout?.hidden ?? []);
  const at = (k: K) => (saved.includes(k) ? saved.indexOf(k) : saved.length + keys.indexOf(k));
  return keys.filter((k) => !hidden.has(k)).sort((a, b) => at(a) - at(b));
}

/**
 * Turns a layout into the sections to draw. Fields the form does not have are skipped; fields no layout places (a custom field added
 * later) land in the last section, so a new field is never lost; hidden fields are left out unless they must show.
 */
export function arrange(
  layout: Layout | null,
  defaults: LayoutSection[],
  available: Set<string>,
  mustShow: Set<string>
): LayoutSection[] {
  const base = layout?.sections ?? defaults;
  const hidden = new Set((layout?.hidden ?? []).filter((k) => !mustShow.has(k)));
  const placed = new Set<string>();
  const sections = base
    .map((s) => ({ ...s, fields: s.fields.filter((k) => available.has(k) && !hidden.has(k) && !placed.has(k) && !!placed.add(k)) }));
  const loose = [...available].filter((k) => !placed.has(k) && !hidden.has(k));
  if (loose.length) {
    const last = sections[sections.length - 1];
    if (last) last.fields.push(...loose);
    else sections.push({ id: 'main', title: 'Details', fields: loose });
  }
  return sections.filter((s) => s.fields.length > 0);
}
