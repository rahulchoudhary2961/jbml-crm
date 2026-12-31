'use client';

import { useCallback, useEffect, useState } from 'react';
import { api } from './api';

/** Which legal details a kind of client has (CRM-08): an individual, a sole proprietor, a company, or the company's own kinds. */
export interface DetailTemplate {
  id: string;
  name: string;
  fields: { code: string; label: string }[];
  is_active: boolean;
  sort: number;
  contact_default: boolean;
  company_default: boolean;
}
export interface SheetDetail { code: string; label: string; heading: string }
export interface DetailTemplates {
  templates: DetailTemplate[];
  /** The fields whose format is checked, and the usual ones. */
  known: { code: string; label: string }[];
  /** Fields a company already has of its own. */
  on_company: string[];
  /** The columns of an import file, headed as an export heads them. */
  sheet: { kind: string; contact: SheetDetail[]; company: SheetDetail[]; /** The columns of one further set of details. */ set: { code: string; label: string }[] };
  max: number;
  max_fields: number;
}
/** A client's own part: the template it uses and what is filled in. */
export interface ClientDetails {
  detail_template_id: string | null;
  details: Record<string, string>;
}

/** A further set of a client's legal details, for example its GST registration in another state (CRM-08). */
export interface DetailSet extends ClientDetails {
  /** Missing until it is saved. */
  id?: string;
  name: string;
  gstin: string | null;
  pan: string | null;
  state_code: string | null;
  address: string | null;
  is_default: boolean;
}
export const MAX_DETAIL_SETS = 20;

const bare = (h: string) => h.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, '');
/**
 * The columns of legal details in an import file (CRM-08): the kind of client, and one a detail. A detail is also known by its plain name
 * ("CIN") when no other column is called that.
 */
/** The most further sets one client can have; in a sheet they are numbered from 2, as the main details are the first. */
const MORE_SETS = 20;
export function detailSheetColumns(data: DetailTemplates | null, kind: 'contact' | 'company', taken: string[]): { key: string; names: string[] }[] {
  if (!data) return [];
  const used = new Set(taken.map(bare));
  return [
    { key: 'kind_of_client', names: [data.sheet.kind] },
    ...data.sheet[kind].map((d) => {
      const plain = !used.has(bare(d.label));
      used.add(bare(d.label));
      return { key: `detail:${d.code}`, names: plain ? [d.heading, d.label] : [d.heading] };
    }),
    ...Array.from({ length: MORE_SETS }, (_, i) => i + 2).flatMap((n) => data.sheet.set.map((c) => ({ key: `set:${n}:${c.code}`, names: [`Details ${n}: ${c.label}`] }))),
  ];
}

export function useDetailTemplates() {
  const [data, setData] = useState<DetailTemplates | null>(null);
  const [error, setError] = useState<unknown>(null);
  const load = useCallback(() => {
    api<DetailTemplates>('/detail-templates').then((d) => { setData(d); setError(null); }).catch(setError);
  }, []);
  useEffect(() => load(), [load]);
  return { data, error, load };
}
/** The fields a client of this kind is asked: a company's GSTIN and PAN are already on its form. */
export const askedOf = (data: DetailTemplates, t: DetailTemplate | undefined, kind: 'contact' | 'company') => (t?.fields ?? []).filter((f) => kind === 'contact' || !data.on_company.includes(f.code));
