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
export interface DetailTemplates {
  templates: DetailTemplate[];
  /** The fields whose format is checked, and the usual ones. */
  known: { code: string; label: string }[];
  /** Fields a company already has of its own. */
  on_company: string[];
  max: number;
  max_fields: number;
}
/** A client's own part: the template it uses and what is filled in. */
export interface ClientDetails {
  detail_template_id: string | null;
  details: Record<string, string>;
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
