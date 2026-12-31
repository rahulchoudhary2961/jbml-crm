'use client';

import { useEffect, useState } from 'react';
import { Labeled, fieldClass } from '@/components/ui';
import { api } from '@/lib/api';

interface Choice { id: string | null; name: string; gstin: string | null; is_default: boolean }

/**
 * Which of the customer's sets of legal details a quote or invoice is billed to (CRM-08). Nothing shows for a customer with one set.
 * `value` undefined means nobody chose yet: the customer's default.
 */
export function BillChoice({ contactId, companyId, value, disabled, onChange }: { contactId?: string; companyId?: string; value: string | null | undefined; disabled?: boolean; onChange: (id: string | null) => void }) {
  const [found, setFound] = useState<{ for: string; sets: Choice[]; failed?: boolean } | null>(null);
  const q = contactId ? `contact_id=${contactId}` : companyId ? `company_id=${companyId}` : '';
  useEffect(() => {
    if (!q) return;
    let live = true;
    api<{ sets: Choice[] }>(`/invoices/bill-choices?${q}`)
      .then((d) => { if (live) setFound({ for: q, sets: d.sets }); })
      .catch(() => { if (live) setFound({ for: q, sets: [], failed: true }); });
    return () => { live = false; };
  }, [q]);

  if (!q || found?.for !== q) return null;
  if (found.failed) return <p role="alert" className="text-xs text-warning-strong">The customer’s other legal details could not load. Choose the customer again to pick one.</p>;
  if (!found.sets.length) return null;
  const chosen = value === undefined ? found.sets.find((s) => s.is_default) : found.sets.find((s) => s.id === value);
  return (
    <Labeled label="Bill to details">
      <select className={fieldClass} disabled={disabled} value={chosen ? (chosen.id ?? 'main') : 'gone'} onChange={(e) => onChange(e.target.value === 'main' ? null : e.target.value)}>
        {!chosen && <option value="gone" disabled>Details since removed</option>}
        {found.sets.map((s) => <option key={s.id ?? 'main'} value={s.id ?? 'main'}>{s.name}{s.gstin ? ` · ${s.gstin}` : ' · no GSTIN'}</option>)}
      </select>
    </Labeled>
  );
}
