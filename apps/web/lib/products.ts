'use client';

import { useCallback, useEffect, useState } from 'react';
import { api } from './api';

/** A product or service of the catalogue (CRM-09). */
export interface Product {
  id: string;
  name: string;
  description: string | null;
  sku: string;
  hsn_sac_code: string | null;
  kind: 'goods' | 'service';
  gst_rate: string;
  price_in_paise: number;
  unit: string | null;
  section_id: string | null;
  has_photo: boolean;
  /** The company's own fields by code (ADM-13). */
  custom?: Record<string, unknown>;
}
export interface ProductSection {
  id: string;
  name: string;
  parent_id: string | null;
  products: number;
}

export interface SectionRow extends ProductSection {
  depth: number;
  /** "Sarees / Silk": the names from the top down. */
  path: string;
}
/** The sections as a tree written out line by line: each one followed by the ones inside it. */
export function sectionTree(sections: ProductSection[]): SectionRow[] {
  const out: SectionRow[] = [];
  const add = (parent: string | null, depth: number, above: string) => {
    for (const s of sections.filter((x) => x.parent_id === parent)) {
      const path = above ? `${above} / ${s.name}` : s.name;
      out.push({ ...s, depth, path });
      if (depth < 9) add(s.id, depth + 1, path);
    }
  };
  add(null, 0, '');
  return out;
}

export interface Sections {
  sections: ProductSection[];
  without_section: number;
  max: number;
}
/** The company's sections, or null while they load. `load` reads them again. */
export function useSections() {
  const [data, setData] = useState<Sections | null>(null);
  const [error, setError] = useState<unknown>(null);
  const load = useCallback(() => {
    api<Sections>('/products/sections').then((d) => { setData(d); setError(null); }).catch(setError);
  }, []);
  useEffect(() => load(), [load]);
  return { data, error, load };
}
