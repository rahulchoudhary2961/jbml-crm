'use client';

import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui';
import { hasRight, useAccess } from '@/lib/access';
import { api } from '@/lib/api';
import { refreshCustomFields } from '@/lib/custom-fields';

export interface CarrySource {
  from: 'quote' | 'deal';
  id: string;
  to: 'deal' | 'quote' | 'invoice';
}
export interface Carried {
  custom: Record<string, unknown>;
  /** Fields the new record has no field for. */
  unmatched: string[];
}

const PLURAL = { deal: 'deals', quote: 'quotes', invoice: 'invoices' };

export const loadCarried = ({ from, id, to }: CarrySource) => api<Carried>(`/custom-fields/carry?from=${from}&id=${id}&to=${to}`);

/** Makes the fields the new kind of record lacks, and gives the values with them. */
export async function createCarried(source: CarrySource): Promise<Carried> {
  const made = await api<Carried>('/custom-fields/carry', { method: 'POST', body: source });
  await refreshCustomFields(source.to);
  return made;
}

/**
 * Custom fields of the record something is made from (ADM-13): their values fill the new form, and when the new kind of record lacks some of
 * the fields, people who may add fields can have them made here. `onValues` gets the values to put in the form.
 */
export function CarriedFields({ source, onValues }: { source: CarrySource; onValues: (custom: Record<string, unknown>) => void }) {
  const access = useAccess();
  const [left, setLeft] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [asked, setAsked] = useState(false);
  const [error, setError] = useState('');
  const give = useRef(onValues);
  useEffect(() => {
    give.current = onValues;
  });
  const { from, id, to } = source;
  useEffect(() => {
    let live = true;
    loadCarried({ from, id, to })
      .then((r) => {
        if (!live) return;
        setLeft(r.unmatched);
        if (Object.keys(r.custom).length) give.current(r.custom);
      })
      .catch((err) => live && setError(err instanceof Error ? err.message : 'The custom fields could not be brought along'));
    return () => {
      live = false;
    };
  }, [from, id, to]);

  const make = async () => {
    setBusy(true);
    setError('');
    try {
      const r = await createCarried(source);
      setLeft(r.unmatched);
      setAsked(true);
      give.current(r.custom);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create the fields');
    } finally {
      setBusy(false);
    }
  };

  if (!left.length && !error) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md border border-line bg-surface-subtle p-3 text-sm">
      {left.length > 0 && (
        <p className="min-w-0 flex-1">
          {asked ? 'These fields already exist with another type or for other people, so their values stay on' : `The ${PLURAL[to]} have no field for these, so their values stay on`} the {from}: <strong>{left.join(', ')}</strong>.
          {!asked && !hasRight(access, 'fields') && ' An admin can create them.'}
        </p>
      )}
      {left.length > 0 && !asked && hasRight(access, 'fields') && <Button type="button" size="sm" loading={busy} onClick={() => void make()}>Create these fields</Button>}
      {error && <p role="alert" className="w-full text-danger-text">{error}</p>}
    </div>
  );
}
