'use client';

import { useEffect, useState } from 'react';
import { Button, Labeled, fieldClass } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { api } from '@/lib/api';
import { MAX_DETAIL_SETS, type DetailSet } from '@/lib/detail-templates';
import { ClientDetailsFields } from './ClientDetails';

const BLANK: DetailSet = { name: '', gstin: '', pan: '', state_code: '', address: '', detail_template_id: null, details: {}, is_default: false };

/** Further sets of a client's legal details (CRM-08): one for each GST registration, chosen when a quote or invoice is made. */
export function ClientDetailSets({ value, onChange }: { value: DetailSet[]; onChange: (v: DetailSet[]) => void }) {
  const [states, setStates] = useState<Record<string, string>>({});
  const any = value.length > 0;
  useEffect(() => {
    if (any) api<{ states: Record<string, string> }>('/company').then((d) => setStates(d.states)).catch(() => {});
  }, [any]);
  const patch = (i: number, part: Partial<DetailSet>) => onChange(value.map((s, n) => (n === i ? { ...s, ...part } : s)));

  return (
    <div role="group" aria-label="Other legal details" className="flex flex-col gap-3">
      {value.map((s, i) => (
        <fieldset key={s.id ?? `new-${i}`} className="flex flex-col gap-3 rounded-md border border-line p-3">
          <legend className="px-1 text-sm font-medium text-ink-700">{s.name.trim() || 'New set of details'}</legend>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <Labeled label="Name"><input required maxLength={60} className={fieldClass} value={s.name} placeholder="Karnataka branch" onChange={(e) => patch(i, { name: e.target.value })} /></Labeled>
            <Labeled label="GSTIN (fills the state and PAN)"><input maxLength={15} className={cn(fieldClass, 'uppercase')} value={s.gstin ?? ''} placeholder="29AAPFU0939F1ZR" onChange={(e) => patch(i, { gstin: e.target.value })} /></Labeled>
            <Labeled label="PAN"><input maxLength={10} className={cn(fieldClass, 'uppercase')} disabled={!!s.gstin} value={s.gstin ? s.gstin.slice(2, 12) : (s.pan ?? '')} onChange={(e) => patch(i, { pan: e.target.value })} /></Labeled>
            <Labeled label="State">
              <select className={fieldClass} disabled={!!s.gstin} value={(s.gstin ? s.gstin.slice(0, 2) : s.state_code) ?? ''} onChange={(e) => patch(i, { state_code: e.target.value })}>
                <option value="">Not set</option>
                {Object.entries(states).map(([k, v]) => <option key={k} value={k}>{k} · {v}</option>)}
              </select>
            </Labeled>
            <Labeled label="Billing address" className="md:col-span-2">
              <textarea maxLength={1000} className="min-h-16 rounded-md border border-line bg-surface px-3 py-2 text-base" value={s.address ?? ''} onChange={(e) => patch(i, { address: e.target.value })} />
            </Labeled>
          </div>
          {/* The GSTIN and PAN are above, so the kind of client asks only for the rest, as on a company. */}
          <ClientDetailsFields kind="company" isNew={false} value={{ detail_template_id: s.detail_template_id, details: s.details }} onChange={(v) => patch(i, v)} />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="flex items-center gap-2 text-base">
              <input type="checkbox" checked={s.is_default} onChange={(e) => onChange(value.map((x, n) => ({ ...x, is_default: n === i && e.target.checked })))} />
              Bill to these unless another is chosen
            </label>
            <Button type="button" size="sm" onClick={() => onChange(value.filter((_, n) => n !== i))}>Remove {s.name.trim() || 'set'}</Button>
          </div>
        </fieldset>
      ))}
      {value.length < MAX_DETAIL_SETS ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" onClick={() => onChange([...value, BLANK])}>Add another set of details</Button>
          <p className="text-xs text-ink-500">For a client registered in more than one state. You choose which one to bill on each quote and invoice.</p>
        </div>
      ) : (
        <p className="text-xs text-warning-strong">Limit reached: a client can have {MAX_DETAIL_SETS} further sets of details.</p>
      )}
    </div>
  );
}

/** The further sets on a client's panel. */
export function ClientDetailSetsList({ sets }: { sets: DetailSet[] }) {
  return sets.map((s) => (
    <div key={s.id}>
      <dt className="text-xs text-ink-500">{s.name}{s.is_default ? ' (billed by default)' : ''}</dt>
      <dd className="whitespace-pre-wrap break-words text-ink">{[s.gstin ? `GSTIN ${s.gstin}` : s.pan && `PAN ${s.pan}`, s.address].filter(Boolean).join('\n') || 'Nothing filled in'}</dd>
    </div>
  ));
}
