'use client';

import { useCallback, useEffect, useState } from 'react';
import { api } from './api';

/** One of our own companies, beside the main one of the company profile (CRM-11). */
export interface OwnCompany {
  id: string;
  name: string;
  /** What its quote and invoice numbers carry. */
  prefix: string;
  gstin: string | null;
  state: string | null;
  address: string | null;
  phone: string | null;
  email: string | null;
  pan: string | null;
  bank_details: string | null;
  invoice_terms: string | null;
  upi_id: string | null;
  website: string | null;
  is_active: boolean;
  /** How many quotes, invoices and documents it issued. */
  uses: number;
}
export interface OwnCompaniesReply {
  main: { id: null; name: string; gstin: string | null; state: string | null };
  companies: OwnCompany[];
  /** null: the main company. */
  default_seller_id: string | null;
  can_change: boolean;
  states: Record<string, string>;
  max: number;
}

export function useOwnCompanies() {
  const [data, setData] = useState<OwnCompaniesReply | null>(null);
  const [error, setError] = useState<unknown>(null);
  const load = useCallback(() => api<OwnCompaniesReply>('/own-companies').then((d) => { setData(d); setError(null); }).catch(setError), []);
  useEffect(() => { void load(); }, [load]);
  return { data, error, load };
}

export const sellerName = (data: OwnCompaniesReply | null, id: string | null | undefined) => (id ? (data?.companies.find((c) => c.id === id)?.name ?? '—') : (data?.main.name ?? '—'));
